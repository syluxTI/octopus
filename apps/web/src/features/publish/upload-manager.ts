import {
  mediaAssetSchema,
  uploadPartResponseSchema,
  uploadSessionSchema,
  type CreateUploadRequest,
  type MediaAsset,
  type UploadPartResponse,
  type UploadSession,
} from '@octopus/shared';
import { z } from 'zod';
import { ApiError, apiFetch, apiUpload, isApiError } from '@/lib/api';
import { getSelectedWorkspaceId } from '@/lib/workspace';

/**
 * ENVIO EM PARTES (contracts/media.ts): abre o envio, corta o arquivo em pedaços de `partSize`, manda cada parte
 * (direto ao armazenamento quando vem `uploadUrl`, senão pela API), e conclui. Partes vão em paralelo, com limite,
 * e cada uma é tentada de novo sozinha quando a falha é passageira. Quem aprova ou recusa o vídeo é o servidor,
 * na conclusão.
 */

/** Ajustes do envio. Os testes reduzem as esperas; a tela não altera. */
export const uploadSettings = {
  /** Partes do mesmo arquivo enviadas ao mesmo tempo. */
  partConcurrency: 3,
  /**
   * Partes enviadas PELA API ao mesmo tempo, somando todos os vídeos. Em HTTP/1.1 o navegador abre só 6 conexões
   * por origem: com este teto sobram conexões para o resto do sistema (tempo real, textos, perfis, troca de aba)
   * enquanto vários vídeos sobem. Partes que vão direto ao armazenamento (outra origem) não entram na conta.
   */
  apiPartConcurrency: 3,
  /** Tentativas por parte (a primeira + as novas). */
  partAttempts: 3,
  /** Espera antes da 2ª tentativa; dobra a cada nova tentativa. */
  retryDelayMs: 800,
  /** Tentativas de concluir quando a falha é passageira. */
  completeAttempts: 3,
  /** Intervalo entre consultas enquanto o servidor ainda está conferindo o vídeo. */
  settlePollMs: 1500,
  /** Quantas consultas fazer antes de desistir de esperar a conferência. */
  settlePolls: 40,
};

export type UploadMimeType = CreateUploadRequest['mimeType'];

export interface UploadHandlers {
  /** O envio foi aberto: o id do vídeo já existe (serve para cancelar no servidor). */
  onSession?: (session: UploadSession) => void;
  /** Bytes já entregues (soma das partes concluídas). */
  onProgress?: (uploadedBytes: number) => void;
  /** Todas as partes chegaram: o servidor está montando e conferindo o vídeo. */
  onFinishing?: () => void;
}

/** Falha ao mandar uma parte direto ao armazenamento (endereço pré-assinado). */
class DirectUploadError extends Error {
  constructor(readonly status: number) {
    super(
      status === 403
        ? 'O endereço de envio deste vídeo expirou ou foi recusado pelo armazenamento. Envie o vídeo de novo.'
        : `O armazenamento respondeu ${status} ao receber uma parte do vídeo.`,
    );
    this.name = 'DirectUploadError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function abortError(): DOMException {
  return new DOMException('Envio cancelado', 'AbortError');
}

/** Falhas que valem nova tentativa: rede, erro do servidor, tempo esgotado e limite de requisições. */
function isTransient(error: unknown): boolean {
  if (isAbortError(error)) return false;
  const status = error instanceof DirectUploadError ? error.status : isApiError(error) ? error.status : 0;
  if (isApiError(error) && error.isNetwork) return true;
  // Sem resposta (TypeError do fetch direto) também é falha de rede.
  if (!(error instanceof DirectUploadError) && !isApiError(error)) return true;
  return status >= 500 || status === 408 || status === 429;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// ── Vagas das partes que sobem pela API (uma fila só, para todos os vídeos) ────
const apiSlots = { active: 0, waiting: [] as (() => void)[] };

/** Espera uma vaga para mandar uma parte pela API. Quem cancela enquanto espera sai da fila. */
function acquireApiSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  if (apiSlots.active < uploadSettings.apiPartConcurrency) {
    apiSlots.active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const granted = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      apiSlots.waiting = apiSlots.waiting.filter((item) => item !== granted);
      reject(abortError());
    };
    apiSlots.waiting.push(granted);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Devolve a vaga: ela passa direto para o próximo da fila, se houver. */
function releaseApiSlot(): void {
  const next = apiSlots.waiting.shift();
  if (next) next();
  else apiSlots.active -= 1;
}

/**
 * Pedaço da parte `partNumber` (de 1 a partCount): o último pode ser menor. `contentType` é o tipo do pedaço: pela
 * API vai como application/octet-stream (o contrato exige); direto ao armazenamento vai SEM tipo (''), para o
 * navegador não acrescentar o cabeçalho Content-Type.
 */
export function slicePart(
  file: Blob,
  partSize: number,
  partNumber: number,
  contentType = 'application/octet-stream',
): Blob {
  const start = (partNumber - 1) * partSize;
  return file.slice(start, Math.min(file.size, start + partSize), contentType);
}

/**
 * PUT de uma parte direto no endereço pré-assinado do armazenamento (S3), como o contrato de mídia pede:
 *  - só o pedaço no corpo, sem cabeçalho extra: nada de CSRF, área de trabalho ou Content-Type (o pedaço vai sem
 *    tipo; um cabeçalho fora da assinatura ou fora do CORS do bucket faria o armazenamento recusar);
 *  - sem credenciais (`credentials: 'omit'`): o cookie de sessão nunca vai para outra origem;
 *  - sem endereço de origem na requisição (`referrerPolicy: 'no-referrer'`);
 *  - o resultado é só o código da resposta: o ETag não é lido (o bucket nem precisa expô-lo no CORS), porque quem
 *    confere as partes é a API, na conclusão.
 */
async function putPartDirect(uploadUrl: string, chunk: Blob, signal: AbortSignal): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    body: chunk,
    signal,
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new DirectUploadError(response.status);
}

async function putPart(file: Blob, session: UploadSession, partNumber: number, signal: AbortSignal): Promise<number> {
  const target = session.parts.find((part) => part.partNumber === partNumber);
  if (target?.uploadUrl) {
    const chunk = slicePart(file, session.partSize, partNumber, '');
    await putPartDirect(target.uploadUrl, chunk, signal);
    return chunk.size;
  }
  const chunk = slicePart(file, session.partSize, partNumber);
  // Pela API: corpo binário (application/octet-stream, o tipo do próprio pedaço). `apiUpload` cuida de sessão,
  // CSRF, área de trabalho e erros. Cada tentativa ocupa uma das vagas comuns a todos os vídeos.
  await acquireApiSlot(signal);
  try {
    await apiUpload<UploadPartResponse>(`/media/uploads/${session.id}/parts/${partNumber}`, chunk, {
      method: 'PUT',
      schema: uploadPartResponseSchema,
      signal,
    });
  } finally {
    releaseApiSlot();
  }
  return chunk.size;
}

async function putPartWithRetry(
  file: Blob,
  session: UploadSession,
  partNumber: number,
  signal: AbortSignal,
): Promise<number> {
  for (let attempt = 1; ; attempt += 1) {
    if (signal.aborted) throw abortError();
    try {
      return await putPart(file, session, partNumber, signal);
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (attempt >= uploadSettings.partAttempts || !isTransient(error)) throw error;
      await wait(uploadSettings.retryDelayMs * 2 ** (attempt - 1), signal);
    }
  }
}

/** Envia as partes pedidas, até `partConcurrency` ao mesmo tempo. A primeira falha definitiva interrompe as demais. */
async function sendParts(
  file: Blob,
  session: UploadSession,
  partNumbers: readonly number[],
  signal: AbortSignal,
  onPartDone: (bytes: number) => void,
): Promise<void> {
  const queue = [...partNumbers];
  const inner = new AbortController();
  const stop = () => inner.abort();
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  let failure: unknown;

  const worker = async (): Promise<void> => {
    for (;;) {
      const partNumber = queue.shift();
      if (partNumber === undefined || inner.signal.aborted) return;
      try {
        onPartDone(await putPartWithRetry(file, session, partNumber, inner.signal));
      } catch (error) {
        // Guarda só a causa: os cancelamentos que ela provoca nas outras partes não a substituem.
        if (failure === undefined || (isAbortError(failure) && !isAbortError(error))) failure = error;
        inner.abort();
        return;
      }
    }
  };

  try {
    const workers = Math.max(1, Math.min(uploadSettings.partConcurrency, queue.length));
    await Promise.all(Array.from({ length: workers }, () => worker()));
  } finally {
    signal.removeEventListener('abort', stop);
  }
  if (signal.aborted) throw abortError();
  if (failure !== undefined) throw failure instanceof Error ? failure : new Error('Falha ao enviar o vídeo.');
}

const pendingPartsSchema = z.object({
  missingParts: z.array(z.number().int().min(1)).default([]),
  invalidParts: z.array(z.number().int().min(1)).default([]),
});

/** Partes que o servidor disse faltar (ou estar incompletas) ao concluir. */
function pendingParts(error: unknown): number[] {
  if (!isApiError(error) || error.code !== 'UPLOAD_INVALID_STATE') return [];
  const parsed = pendingPartsSchema.safeParse(error.meta ?? {});
  if (!parsed.success) return [];
  return [...new Set([...parsed.data.missingParts, ...parsed.data.invalidParts])];
}

/** A conferência já terminou no servidor sem aprovar o vídeo: repetir a conclusão não muda o resultado. */
class SettledError extends ApiError {}

/**
 * A conclusão não respondeu (ou respondeu que já está em andamento): pergunta ao servidor em que pé o vídeo está.
 * Devolve o vídeo pronto, lança o desfecho (`SettledError`), ou `null` quando o envio voltou a aceitar a conclusão.
 * REJECTED é a recusa de fato (o vídeo está fora da regra, com o motivo em `rejectionReason`); FAILED é erro
 * técnico do servidor ao processar: o arquivo pode estar certo, e a pessoa pode tentar de novo.
 */
async function settle(mediaId: string, signal: AbortSignal): Promise<MediaAsset | null> {
  for (let poll = 0; poll < uploadSettings.settlePolls; poll += 1) {
    const asset = await apiFetch<MediaAsset>(`/media/${mediaId}`, { schema: mediaAssetSchema, signal });
    if (asset.status === 'READY') return asset;
    if (asset.status === 'REJECTED') {
      throw new SettledError({
        status: 422,
        code: 'MEDIA_INVALID',
        message: asset.rejectionReason ?? 'O vídeo foi recusado pelo servidor.',
      });
    }
    if (asset.status === 'FAILED') {
      throw new SettledError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'O servidor não conseguiu conferir este vídeo. Tente enviar de novo.',
      });
    }
    if (asset.status === 'UPLOADING') return null;
    await wait(uploadSettings.settlePollMs, signal);
  }
  return null;
}

async function complete(session: UploadSession, signal: AbortSignal): Promise<MediaAsset> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await apiFetch<MediaAsset>(`/media/uploads/${session.id}/complete`, {
        method: 'POST',
        schema: mediaAssetSchema,
        signal,
      });
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw abortError();
      const inProgress =
        isApiError(error) && error.code === 'UPLOAD_INVALID_STATE' && pendingParts(error).length === 0;
      if (!inProgress && !isTransient(error)) throw error;
      // A resposta pode ter se perdido com a conclusão feita: antes de repetir, confere a situação do vídeo.
      const settled = await settle(session.id, signal).catch((settleError: unknown) => {
        if (isAbortError(settleError) || settleError instanceof SettledError) throw settleError;
        return null;
      });
      if (settled) return settled;
      if (attempt >= uploadSettings.completeAttempts) throw error;
      await wait(uploadSettings.retryDelayMs * 2 ** (attempt - 1), signal);
    }
  }
}

/**
 * Envia um vídeo inteiro e devolve o MediaAsset aprovado (READY). Recusa do servidor chega como ApiError
 * (422 MEDIA_NOT_VERTICAL ou MEDIA_INVALID, com o motivo em `message`). Cancelar = abortar o `signal`
 * (lança AbortError); quem cancela chama `discardUpload` para o servidor apagar as partes. Cancelado antes de
 * `onSession` (durante a abertura), o próprio envio se apaga no servidor.
 */
export async function uploadVideo(
  file: File,
  mimeType: UploadMimeType,
  signal: AbortSignal,
  handlers: UploadHandlers = {},
): Promise<MediaAsset> {
  if (signal.aborted) throw abortError();
  const body: CreateUploadRequest = { fileName: file.name, sizeBytes: file.size, mimeType };
  const workspace = getSelectedWorkspaceId();
  // A abertura não é interrompida pelo cancelamento: sem a resposta não haveria como saber o id do envio que o
  // servidor criou, e ele ficaria aberto lá até expirar.
  const session = await apiFetch<UploadSession>('/media/uploads', { method: 'POST', body, schema: uploadSessionSchema });
  if (signal.aborted) {
    void discardUpload(session.id, workspace);
    throw abortError();
  }
  handlers.onSession?.(session);

  let uploaded = 0;
  const onPartDone = (bytes: number) => {
    uploaded = Math.min(file.size, uploaded + bytes);
    handlers.onProgress?.(uploaded);
  };
  const all = Array.from({ length: session.partCount }, (_item, index) => index + 1);
  await sendParts(file, session, all, signal, onPartDone);

  handlers.onFinishing?.();
  try {
    return await complete(session, signal);
  } catch (error) {
    // O servidor apontou partes faltando ou incompletas: reenvia só elas e conclui de novo, uma vez.
    const pending = pendingParts(error).filter((partNumber) => partNumber <= session.partCount);
    if (pending.length === 0) throw error;
    await sendParts(file, session, pending, signal, () => undefined);
    return complete(session, signal);
  }
}

/**
 * DELETE /media/uploads/:id — cancela no servidor um envio aberto. É melhor esforço: a falha aqui não interessa a
 * quem cancelou, nem derruba a sessão. `workspace` é a área em que o envio foi aberto (null = a da própria
 * pessoa); sem informar, vale a área escolhida agora.
 */
export async function discardUpload(mediaId: string, workspace?: string | null): Promise<void> {
  try {
    await apiFetch(`/media/uploads/${mediaId}`, {
      method: 'DELETE',
      onUnauthorized: 'throw',
      ...(workspace === undefined ? {} : { workspace: workspace ?? false }),
    });
  } catch {
    // O envio incompleto expira sozinho no servidor (`expiresAt`).
  }
}
