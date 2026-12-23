import { Readable } from 'node:stream';
import { type Destination, NETWORK_LABELS, type Network, validateDestinationText } from '@octopus/shared';
import {
  ProviderError,
  type PublishInput,
  type PublishMedia,
  type PublishOutcome,
} from '../provider.types.js';

/**
 * Peças comuns dos adaptadores de publicação (Onda 3).
 *
 * ESTADO: cada adaptador grava um objeto com o campo `adapter` (quem gravou) e `step` (em que passo está). Estado
 * vazio, malformado ou gravado por OUTRO adaptador (ex.: a simulação foi ligada ou desligada entre as chamadas)
 * é tratado como "sem estado": o envio recomeça do zero.
 *
 * RECURSO MORTO: `discardState` grava `{}` e lança o erro, como manda `PublishInput.saveState`.
 *   - a rede RECUSOU o vídeo (erro de processamento, vídeo rejeitado)  → CONTENT (ou o tipo que o classificador da
 *     rede der ao motivo: há recusas que a própria doc manda repetir);
 *   - o recurso apenas VENCEU ou sumiu (contêiner expirado, sessão de envio inexistente) → TRANSIENT com código
 *     `*_expired`: nada virou post, e a próxima tentativa automática recomeça do zero sem o usuário reenviar.
 */
export type AdapterState = Record<string, unknown>;

/** Tempo limite de uma chamada que carrega bytes de vídeo (uma parte de até ~20 MB). */
export const UPLOAD_CHUNK_TIMEOUT_MS = 10 * 60 * 1000;

/** Espera antes de repetir um pedido de publicação cujo resultado ficou desconhecido (pode ainda estar em curso). */
export const PUBLISH_REQUEST_GRACE_SECONDS = 60;

/** O estado gravado por `adapter`, ou null quando não há (ou é de outro adaptador). */
export function ownState(state: AdapterState | null, adapter: string): AdapterState | null {
  return state !== null && state['adapter'] === adapter && typeof state['step'] === 'string' ? state : null;
}

export function pending(state: AdapterState, checkAfterSeconds: number): PublishOutcome {
  return { status: 'pending', state, checkAfterSeconds };
}

/** Grava `{}` (o recurso guardado morreu) e lança o erro: a próxima chamada recomeça do zero. */
export async function discardState(input: PublishInput, error: ProviderError): Promise<never> {
  await input.saveState({});
  throw error;
}

/** Recurso que venceu ou sumiu sem virar post: TRANSIENT, para a próxima tentativa recomeçar sozinha. */
export function expiredResourceError(network: Network, code: string, httpStatus?: number): ProviderError {
  return new ProviderError(
    'TRANSIENT',
    `O envio ao ${NETWORK_LABELS[network]} expirou antes de terminar. O Octopus vai enviar o vídeo de novo.`,
    { code, httpStatus },
  );
}

/**
 * O pedido que cria o post foi enviado, a resposta se perdeu e a rede não permite mais conferir o que aconteceu.
 * Erro definitivo com o aviso: o usuário confere no perfil antes de reenviar (o reenvio recomeça do zero).
 */
export function unknownResultError(network: Network, code: string, httpStatus?: number): ProviderError {
  const label = NETWORK_LABELS[network];
  return new ProviderError(
    'UNKNOWN',
    `O envio ao ${label} terminou sem confirmação e não é mais possível conferir o resultado. ` +
      `Veja no perfil se o vídeo foi publicado antes de reenviar.`,
    { code, httpStatus },
  );
}

export function cancelledError(network: Network): ProviderError {
  return new ProviderError(
    'TRANSIENT',
    `A chamada ao ${NETWORK_LABELS[network]} foi cancelada antes de terminar.`,
    { code: 'request_aborted' },
  );
}

export function throwIfAborted(signal: AbortSignal, network: Network): void {
  if (signal.aborted) throw cancelledError(network);
}

/** Os limites de texto já chegam validados; aqui é a última conferência, na unidade que a rede conta. */
export function assertTextAccepted(
  destination: Destination,
  text: { title: string | null; body: string },
): void {
  const [issue] = validateDestinationText(destination, text);
  if (issue) throw new ProviderError('CONTENT', `${issue.message}.`, { code: issue.code });
}

/** Segundos desde um instante ISO gravado no estado; null quando o valor não é uma data. */
export function secondsSince(iso: unknown, now: Date): number | null {
  if (typeof iso !== 'string') return null;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : (now.getTime() - time) / 1000;
}

export function stateString(state: AdapterState, key: string): string | null {
  const value = state[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

export function stateNumber(state: AdapterState, key: string): number | null {
  const value = state[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** "45 segundos", "3 minutos", "2 min 30 s". */
export function formatSeconds(totalSeconds: number): string {
  const seconds = Math.round(totalSeconds);
  if (seconds < 60) return `${seconds} segundos`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}` : `${minutes} min ${rest} s`;
}

/**
 * Lê um intervalo do arquivo (`end` inclusivo) para a memória — só o tamanho de UMA parte, nunca o vídeo inteiro.
 * Se o armazenamento entregar menos bytes que o pedido, lança erro comum (defeito interno, não erro da rede).
 */
export async function readRange(
  media: PublishMedia,
  start: number,
  end: number,
  signal: AbortSignal,
  network: Network,
): Promise<Buffer> {
  throwIfAborted(signal, network);
  const expected = end - start + 1;
  const stream = await media.openStream({ start, end });
  const onAbort = (): void => {
    stream.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream as AsyncIterable<Buffer | string>) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buffer.length;
      if (total > expected) throw new Error('O armazenamento entregou mais bytes do que o intervalo pedido.');
      chunks.push(buffer);
    }
    throwIfAborted(signal, network);
    if (total !== expected)
      throw new Error('O armazenamento entregou menos bytes do que o intervalo pedido.');
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (signal.aborted) throw cancelledError(network);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    stream.destroy();
  }
}

/**
 * Abre o arquivo a partir de `start` como corpo em fluxo para o `fetch` (redes que recebem o arquivo em UMA
 * requisição). Chame `close()` ao terminar, com sucesso ou erro, para soltar o arquivo.
 */
export async function openBodyStream(
  media: PublishMedia,
  start: number,
): Promise<{ body: ReadableStream<Uint8Array>; close: () => void }> {
  const stream = await media.openStream(start > 0 ? { start } : undefined);
  // Sem ouvinte, um erro de leitura depois do fim da requisição derrubaria o processo.
  stream.on('error', () => undefined);
  return {
    body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
    close: () => {
      stream.destroy();
    },
  };
}

/** Tempo limite de um envio em fluxo: 10 minutos mais 1 minuto a cada 10 MB, até 50 minutos. */
export function streamTimeoutMs(bytes: number): number {
  const minutes = 10 + Math.ceil(bytes / 10_000_000);
  return Math.min(50, minutes) * 60 * 1000;
}

/** O endereço é `https` e de um dos domínios esperados (ou de um subdomínio deles)? */
export function isHttpsOn(url: URL, domains: readonly string[]): boolean {
  if (url.protocol !== 'https:') return false;
  return domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
}

/** `new URL` que devolve null em vez de lançar. */
export function parseUrl(value: string | null): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Erro ao CONFERIR na rede o recurso guardado no estado. Token, limite, permissão e falha passageira não dizem
 * nada sobre o recurso: o estado fica e o erro segue. Recusa definitiva (a rede não reconhece mais o recurso)
 * mata o estado — sem isso todo reenvio bateria no mesmo erro:
 *   - `publishRequested = false` (nada foi mandado publicar): recomeça sozinho (`expiredResourceError`);
 *   - `publishRequested = true`: o post pode existir e não há mais como conferir (`unknownResultError`).
 */
export async function onResourceCheckError(
  input: PublishInput,
  error: unknown,
  network: Network,
  publishRequested: boolean,
  code: string,
): Promise<never> {
  if (!(error instanceof ProviderError)) throw error;
  const gone = (error.kind === 'CONTENT' || error.kind === 'UNKNOWN') && error.code !== 'unexpected_response';
  if (!gone) throw error;
  return discardState(
    input,
    publishRequested
      ? unknownResultError(network, code, error.httpStatus)
      : expiredResourceError(network, code, error.httpStatus),
  );
}
