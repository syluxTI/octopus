import {
  adaptTextRequestSchema,
  createPublicationsRequestSchema,
  createUploadRequestSchema,
  CSRF_HEADER,
  DESTINATION_RULES,
  NETWORKS,
  WORKSPACE_HEADER,
  type AdaptTextRequest,
  type AppConfigResponse,
  type Block,
  type CreatePublicationsRequest,
  type CreateUploadRequest,
  type MediaAsset,
  type PublicationDetail,
  type Role,
} from '@octopus/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, vi } from 'vitest';
import { blockListFixture } from '@/features/connections/fixtures';
import { CLIENT_ID, configFixture, workspacesFixture, WS_HOME } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { getDraftStore, resetDraftStores, type PublishDraftStore } from './draft-store';
import { BATCH_ID, mediaFixture, mediaId, publishBlocksFixture } from './fixtures';
import { uploadSettings } from './upload-manager';
import { videoProbe } from './video-probe';

/** Apoio dos testes da aba Publicar: API de mentira (msw) com estado, abertura da tela e atalhos de busca. */

export interface UploadRecord {
  id: string;
  request: CreateUploadRequest;
  partSize: number;
  partCount: number;
  /** Bytes recebidos por parte (a última entrega de cada uma). */
  parts: Map<number, Uint8Array>;
  completeCalls: number;
  cancelled: boolean;
  /** Área de trabalho (cabeçalho) com que o cancelamento chegou; null = sem cabeçalho. */
  cancelWorkspace?: string | null;
}

export interface PartCall {
  uploadId: string;
  partNumber: number;
  bytes: Uint8Array;
  contentType: string | null;
  csrf: string | null;
  /** 1 na primeira entrega desta parte, 2 na repetição... */
  attempt: number;
}

export interface PublishApiState {
  /** Mude entre as chamadas para conferir que a tela relê a lista. */
  blocks: Block[];
  /** Vídeos devolvidos por GET /media (os já enviados antes). */
  library: MediaAsset[];
  /** Vídeos conhecidos por GET /media/:id. */
  assets: Map<string, MediaAsset>;
  uploads: UploadRecord[];
  partCalls: PartCall[];
  /** Maior número de partes em envio ao mesmo tempo. */
  maxParallelParts: number;
  adaptCalls: AdaptTextRequest[];
  /** Corpos de POST /publications que PASSARAM em `createPublicationsRequestSchema`. */
  publishCalls: CreatePublicationsRequest[];
  /** Todos os corpos de POST /publications, como chegaram. */
  rawPublishCalls: unknown[];
}

type Reply = Response | undefined | Promise<Response | undefined>;

export interface PublishApiOptions {
  blocks?: Block[];
  config?: Partial<AppConfigResponse>;
  library?: MediaAsset[];
  /** Tamanho da parte devolvido por POST /media/uploads (padrão: 4 bytes). */
  partSize?: number;
  /** Quanto a abertura do envio demora a responder (o envio já existe no servidor enquanto isso). */
  openDelayMs?: number;
  /** Quanto cada parte demora no servidor (para medir o paralelismo). */
  partDelayMs?: number;
  /** Resposta própria para uma parte; undefined = aceita. */
  onPart?: (call: PartCall) => Reply;
  /** Resposta própria para a conclusão; undefined = confere as partes e aprova. */
  onComplete?: (upload: UploadRecord) => Reply;
  /** Campos do vídeo aprovado na conclusão. */
  uploaded?: Partial<MediaAsset>;
  /** Resposta própria de POST /texts/adapt; undefined = a IA devolve um texto por destino. */
  onAdapt?: (request: AdaptTextRequest) => Reply;
  /** Resposta própria de POST /publications (o corpo já passou no schema do contrato); undefined = 201. */
  onPublish?: (request: CreatePublicationsRequest) => Reply;
  /** Publicações devolvidas por GET /publications/:id. */
  publications?: PublicationDetail[];
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function mockPublishApi(options: PublishApiOptions = {}): PublishApiState {
  const state: PublishApiState = {
    blocks: options.blocks ?? publishBlocksFixture(),
    library: options.library ?? [],
    assets: new Map((options.library ?? []).map((asset) => [asset.id, asset])),
    uploads: [],
    partCalls: [],
    maxParallelParts: 0,
    adaptCalls: [],
    publishCalls: [],
    rawPublishCalls: [],
  };
  let inFlight = 0;
  const partSize = options.partSize ?? 4;
  const uploadOf = (id: unknown) => state.uploads.find((upload) => upload.id === id);

  server.use(
    http.get(`*${API}/config`, () => HttpResponse.json(configFixture({ networksConfigured: [...NETWORKS], ...options.config }))),
    http.get(`*${API}/blocks`, () => HttpResponse.json(blockListFixture(state.blocks))),

    // ── Mídia ──
    http.get(`*${API}/media`, ({ request }) => {
      const url = new URL(request.url);
      const search = (url.searchParams.get('search') ?? '').toLocaleLowerCase('pt-BR');
      const status = url.searchParams.get('status');
      const items = state.library.filter(
        (asset) => (!status || asset.status === status) && asset.originalName.toLocaleLowerCase('pt-BR').includes(search),
      );
      return HttpResponse.json({ items, page: 1, pageSize: 12, total: items.length, totalPages: 1 });
    }),
    http.get(`*${API}/media/:id`, ({ params }) => {
      const asset = state.assets.get(String(params.id));
      return asset ? HttpResponse.json(asset) : apiError(404, 'NOT_FOUND', 'Vídeo não encontrado.');
    }),
    http.post(`*${API}/media/uploads`, async ({ request }) => {
      const parsed = createUploadRequestSchema.safeParse(await request.json());
      if (!parsed.success) return apiError(422, 'VALIDATION_ERROR', 'Dados inválidos.');
      const partCount = Math.ceil(parsed.data.sizeBytes / partSize);
      const upload: UploadRecord = {
        id: mediaId(100 + state.uploads.length),
        request: parsed.data,
        partSize,
        partCount,
        parts: new Map(),
        completeCalls: 0,
        cancelled: false,
      };
      state.uploads.push(upload);
      if (options.openDelayMs) await delay(options.openDelayMs);
      return HttpResponse.json(
        {
          id: upload.id,
          partSize,
          partCount,
          parts: Array.from({ length: partCount }, (_, index) => ({ partNumber: index + 1, uploadUrl: null })),
          expiresAt: '2026-12-03T15:00:00.000Z',
        },
        { status: 201 },
      );
    }),
    http.put(`*${API}/media/uploads/:id/parts/:partNumber`, async ({ request, params }) => {
      const upload = uploadOf(params.id);
      if (!upload) return apiError(404, 'NOT_FOUND', 'Envio não encontrado.');
      const partNumber = Number(params.partNumber);
      inFlight += 1;
      state.maxParallelParts = Math.max(state.maxParallelParts, inFlight);
      try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        const call: PartCall = {
          uploadId: upload.id,
          partNumber,
          bytes,
          contentType: request.headers.get('content-type'),
          csrf: request.headers.get(CSRF_HEADER),
          attempt: state.partCalls.filter((item) => item.uploadId === upload.id && item.partNumber === partNumber).length + 1,
        };
        state.partCalls.push(call);
        if (options.partDelayMs) await delay(options.partDelayMs);
        const custom = await options.onPart?.(call);
        if (custom) return custom;
        upload.parts.set(partNumber, bytes);
        return HttpResponse.json({ partNumber, received: bytes.byteLength });
      } finally {
        inFlight -= 1;
      }
    }),
    http.post(`*${API}/media/uploads/:id/complete`, async ({ params }) => {
      const upload = uploadOf(params.id);
      if (!upload) return apiError(404, 'NOT_FOUND', 'Envio não encontrado.');
      upload.completeCalls += 1;
      const custom = await options.onComplete?.(upload);
      if (custom) return custom;
      const missingParts = Array.from({ length: upload.partCount }, (_, index) => index + 1).filter((part) => !upload.parts.has(part));
      if (missingParts.length > 0) {
        return apiError(409, 'UPLOAD_INVALID_STATE', 'Há partes do vídeo que não chegaram.', {
          meta: { missingParts, invalidParts: [] },
        });
      }
      const asset = mediaFixture({
        id: upload.id,
        originalName: upload.request.fileName,
        sizeBytes: upload.request.sizeBytes,
        mimeType: upload.request.mimeType,
        ...options.uploaded,
      });
      state.assets.set(asset.id, asset);
      return HttpResponse.json(asset);
    }),
    http.delete(`*${API}/media/uploads/:id`, ({ params, request }) => {
      const upload = uploadOf(params.id);
      if (upload) {
        upload.cancelled = true;
        upload.cancelWorkspace = request.headers.get(WORKSPACE_HEADER);
      }
      return new HttpResponse(null, { status: 204 });
    }),

    // ── Texto ──
    http.post(`*${API}/texts/adapt`, async ({ request }) => {
      const parsed = adaptTextRequestSchema.safeParse(await request.json());
      if (!parsed.success) return apiError(422, 'VALIDATION_ERROR', 'Dados inválidos.');
      state.adaptCalls.push(parsed.data);
      const custom = await options.onAdapt?.(parsed.data);
      if (custom) return custom;
      return HttpResponse.json({
        texts: parsed.data.destinations.map((destination) => ({
          destination,
          title: DESTINATION_RULES[destination].titleMax !== null ? 'Título da IA' : null,
          body: `IA ${destination}: ${parsed.data.baseText}`,
          aiGenerated: true,
        })),
        aiGenerated: true,
        model: 'modelo-de-teste',
      });
    }),

    // ── Publicações ──
    http.post(`*${API}/publications`, async ({ request }) => {
      const body: unknown = await request.json();
      state.rawPublishCalls.push(body);
      const parsed = createPublicationsRequestSchema.safeParse(body);
      if (!parsed.success) {
        return apiError(422, 'VALIDATION_ERROR', 'O corpo não segue o contrato.', {
          details: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        });
      }
      state.publishCalls.push(parsed.data);
      const custom = await options.onPublish?.(parsed.data);
      if (custom) return custom;
      return HttpResponse.json({ batchId: BATCH_ID, publications: [] }, { status: 201 });
    }),
    http.get(`*${API}/publications/batches/:batchId`, ({ params }) =>
      HttpResponse.json({ batchId: String(params.batchId), publications: [] }),
    ),
    http.get(`*${API}/publications/:id`, ({ params }) => {
      const publication = (options.publications ?? []).find((item) => item.id === params.id);
      return publication ? HttpResponse.json(publication) : apiError(404, 'NOT_FOUND', 'Publicação não encontrada.');
    }),
  );
  return state;
}

/**
 * Prepara cada teste: o navegador de mentira "lê" um vídeo vertical (o jsdom não decodifica vídeo), as esperas do
 * envio ficam curtas e nenhum rascunho passa de um teste para o outro.
 */
export function setupPublishTests(): void {
  const original = { ...uploadSettings };
  beforeEach(() => {
    vi.spyOn(videoProbe, 'read').mockResolvedValue({ width: 1080, height: 1920 });
    Object.assign(uploadSettings, { retryDelayMs: 1, settlePollMs: 1 });
  });
  afterEach(() => {
    resetDraftStores();
    Object.assign(uploadSettings, original);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
}

/** Rascunho do usuário CLIENT dos testes (o mesmo que a tela abre): serve para começar o teste já com vídeos. */
export function draftStore(): PublishDraftStore {
  return getDraftStore(`${CLIENT_ID}:${WS_HOME.id}`);
}

/** Abre /publicar (ou a rota dada) como CLIENT (ou com o perfil dado) e espera a grade de perfis carregar. */
export async function openPublish(
  options: PublishApiOptions & { route?: string; session?: Role } = {},
): Promise<{ app: RenderedApp; state: PublishApiState }> {
  const state = mockPublishApi(options);
  const session = options.session ?? 'CLIENT';
  // A casca do ADMIN lista as áreas de trabalho (seletor de área).
  if (session === 'ADMIN') server.use(http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)));
  const app = renderApp({ route: options.route ?? '/publicar', session });
  // A rota é carregada sob demanda: com a máquina ocupada, o primeiro teste do arquivo pode passar de 1 s.
  await screen.findByRole('heading', { level: 1, name: 'Publicar' }, { timeout: 4000 });
  const first = state.blocks.find((block) => block.connections.some((connection) => connection.profiles.some((profile) => profile.connected)));
  if (first) await screen.findByRole('region', { name: `Bloco ${first.name}` });
  else await screen.findByRole('heading', { name: 'Nenhum perfil conectado' });
  return { app, state };
}

export type StepName = 'Vídeos' | 'Texto' | 'Perfis' | 'Quando';
/** Cartão de um passo. */
export const step = (name: StepName): HTMLElement => screen.getByRole('region', { name: new RegExp(`^Passo \\d: ${name}$`) });
/** Cartão do resumo, com o botão de publicar. */
export const publishBar = (): HTMLElement => screen.getByRole('region', { name: 'Resumo e publicação' });
/** O botão único (o rótulo muda com o modo). */
export const publishButton = (): HTMLElement =>
  within(publishBar()).getByRole('button', { name: /^(Publicar agora|Agendar publicação)$/ });
/** Lista do que falta para publicar (vazia quando não falta nada). */
export const missingItems = (): string[] => {
  const list = within(publishBar()).queryByRole('list', { name: 'O que falta para publicar' });
  return list ? within(list).getAllByRole('listitem').map((item) => item.textContent) : [];
};
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Caixa de um perfil na grade: `profileBox('Instagram', 'Clínica Aurora')`; no canal do YouTube, informe o formato
 * (`profileBox('YouTube', 'Canal Aurora', 'Shorts')`). O nome lido é "Rede: Perfil" ou "Rede: Perfil, Formato".
 */
export const profileBox = (network: string, name: string, format?: string): HTMLElement =>
  within(step('Perfis')).getByRole('checkbox', {
    name: new RegExp(`^${escapeRegExp(network)}:\\s*${escapeRegExp(name)}${format ? `,\\s*${escapeRegExp(format)}` : '$'}`),
  });
/** Atalho de seleção (pílula de rede, "Todos", "Limpar"). */
export const shortcut = (name: string): HTMLElement =>
  within(within(step('Perfis')).getByRole('group', { name: 'Atalhos de seleção' })).getByRole('button', { name });
/** Campo de arquivos do passo 1. */
export const fileInput = (): HTMLInputElement =>
  within(step('Vídeos')).getByLabelText(/: escolher vídeos$/, { selector: 'input' });
/** Item de um vídeo do lote. */
export const videoTile = (name: string): HTMLElement => {
  const list = within(step('Vídeos')).getByRole('list', { name: 'Vídeos do lote' });
  const item = within(list)
    .getAllByRole('listitem')
    .find((element) => within(element).queryByText(name) !== null);
  if (!item) throw new Error(`Vídeo "${name}" não está no lote`);
  return item;
};
