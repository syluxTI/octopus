import { unexpectedResponseError } from '../errors/provider-errors.js';
import {
  classifyTikTokError,
  classifyTikTokFailReason,
  ensureTikTokOk,
  isTikTokError,
  readTikTokError,
} from '../errors/tiktok.errors.js';
import { readArray, readNumber, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient, ProviderHttpResponse } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  type DraftCheck,
  type ProfileCredentials,
  ProviderError,
  type PublishAdapter,
  type PublishInput,
  type PublishOutcome,
} from '../provider.types.js';
import type { DraftInspection, DraftPostCandidate, DraftTracker } from './draft-tracking.js';
import {
  type AdapterState,
  assertTextAccepted,
  discardState,
  expiredResourceError,
  onResourceCheckError,
  ownState,
  parseUrl,
  pending,
  readRange,
  stateNumber,
  stateString,
  throwIfAborted,
  UPLOAD_CHUNK_TIMEOUT_MS,
} from './publish-common.js';
import { scopeMissingError, TIKTOK_RECONNECT_FOR_DRAFTS_MESSAGE } from './publish-scopes.js';

/**
 * ENVIO AO TIKTOK COMO RASCUNHO (decisão D15; Content Posting API, envio para a caixa de entrada) —
 * docs/integracoes.md §3.2, §3.5 e §8.9. Escopo `video.upload`.
 *
 * O vídeo vai para a caixa de entrada da conta; a pessoa abre a notificação no aplicativo do TikTok e conclui o
 * post lá (legenda, privacidade e interações são escolhidas no aplicativo). Por isso não há `post_info`, consulta
 * de criador nem opções: o texto do destino é só a legenda sugerida, que a tela oferece para copiar.
 *
 * PASSOS (campo `step` do estado)
 *   (sem estado)  POST /v2/post/publish/inbox/video/init/ com `source_info` (`FILE_UPLOAD`) → `publish_id` e
 *                 `upload_url` (válida por 1 hora).
 *   uploading     PUT das partes em ordem, com `Content-Range`. Não existe um "enviar" separado: a última parte
 *                 dispara o processamento e a entrega na caixa de entrada. Por isso toda retomada começa em
 *                 POST /v2/post/publish/status/fetch/ e continua de `uploaded_bytes`; `finalChunkSentAt` é gravado
 *                 ANTES da última parte (sem isso, uma queda poderia gerar um rascunho duplicado).
 *   processing    arquivo completo; devolve `pending` até `SEND_TO_USER_INBOX` (ou `PUBLISH_COMPLETE`/`FAILED`).
 *
 * RESULTADO
 *   SEND_TO_USER_INBOX                       `draft_sent` com `externalId` = `publish_id` (entrega DRAFT_SENT)
 *   PUBLISH_COMPLETE com id público          `published` (a pessoa já concluiu o post), com o link
 *   PUBLISH_COMPLETE sem id público          `draft_sent`: o acompanhamento (`checkDraft`) continua procurando
 *   FAILED                                   erro conforme `fail_reason`, estado descartado
 *
 * PARTES (§3.2): de 5 MB a 64 MB; a última pode passar de `chunk_size` (até 128 MB) para levar a sobra;
 * `total_chunk_count = floor(video_size / chunk_size)`. O Octopus usa partes de 10 MB (arquivo com menos de 20 MB
 * vai inteiro), o que mantém uma parte de cada vez na memória.
 *
 * ENVIO MORTO → grava `{}` e lança: `FAILED` (tipo conforme `fail_reason`), `upload_url` vencida (403) ou tarefa
 * inexistente (404) com o arquivo incompleto (TRANSIENT: a próxima tentativa recomeça).
 *
 * PERMISSÃO: `scope_not_authorized` no início do envio = a conta não concedeu `video.upload` (conectada antes da
 * mudança para rascunho). Sai como AUTH `scope_missing` ("Reconecte a conta do TikTok…"), que leva a conexão a
 * pedir reconexão. Limite de rascunhos pendentes (`spam_risk_too_many_pending_share`): RATE_LIMIT de 24 h.
 *
 * ACOMPANHAMENTO (`checkDraft`/`inspectDraft`): a mesma consulta de status, chamada pela coleta de métricas
 * depois de DRAFT_SENT. IDENTIFICADOR DO POST: `publicaly_available_post_id` só existe para post PÚBLICO e depois
 * da moderação; é lido do TEXTO da resposta (inteiro de 64 bits; `JSON.parse` o arredondaria). NÃO VERIFICADO
 * (§8.9) se ele vem preenchido no fluxo de rascunho; a doc avisa que um rascunho pode virar mais de um post — vale
 * o primeiro id da lista.
 *
 * IDENTIFICAÇÃO DO POST (§8.11; ver draft-tracking.ts) — três caminhos, nesta ordem:
 *   a) `inspectDraft`: a consulta de status. `PUBLISH_COMPLETE` sem id sai como `draft` com `completed: true`;
 *   b) webhook `post.publish.publicly_available` (modules/webhooks), que traz o `post_id`;
 *   c) `listRecentPosts`: POST /v2/video/list/ (escopo `video.list`, já pedido no login) — só vídeos PÚBLICOS,
 *      dos mais novos para os mais antigos; o casamento com a entrega é decidido por quem chama.
 *
 * LINK: `share_url` do objeto de vídeo, por POST /v2/video/query/ (escopo `video.list`), em melhor esforço
 * (`fetchPostLink`).
 *
 * `PULL_FROM_URL` não é usado: exige domínio verificado no portal do TikTok; `FILE_UPLOAD` funciona com qualquer
 * armazenamento.
 */
export const TIKTOK_PUBLISH_ADAPTER = 'tiktok-video';

const NETWORK = 'TIKTOK' as const;
const DEFAULT_API_BASE_URL = 'https://open.tiktokapis.com';
const JSON_HEADERS = { 'content-type': 'application/json; charset=UTF-8' };
const MB = 1000 * 1000;
/** Tamanho de parte do Octopus: dentro de 5–64 MB em qualquer leitura de "MB" (decimal ou binária). */
export const TIKTOK_CHUNK_BYTES = 10 * MB;
const UPLOAD_MIME_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const FIRST_CHECK_SECONDS = 10;
const NEXT_CHECK_SECONDS = 30;
/** Vezes que o envio se realinha com o ponto informado pela rede (416) dentro de uma chamada. */
const MAX_RESYNCS = 3;

export interface TikTokPublishOptions {
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  apiBaseUrl?: string;
  /** Só para testes: tamanho de parte menor. */
  chunkBytes?: number;
  /** Só para testes com servidor local: aceita `upload_url` sem https. */
  isTrustedUploadUrl?: (url: URL) => boolean;
  now?: Clock;
}

export interface TikTokChunkPlan {
  chunkSize: number;
  totalChunks: number;
}

/**
 * Divisão do arquivo em partes (§3.2). Com menos de duas partes cheias o arquivo vai inteiro
 * (`chunk_size = video_size`); senão, `floor(video_size / chunk_size)` partes, a última com a sobra.
 */
export function planTikTokChunks(
  videoSize: number,
  chunkBytes: number = TIKTOK_CHUNK_BYTES,
): TikTokChunkPlan {
  if (videoSize < 2 * chunkBytes) return { chunkSize: videoSize, totalChunks: 1 };
  return { chunkSize: chunkBytes, totalChunks: Math.floor(videoSize / chunkBytes) };
}

/** Intervalo de bytes (`end` inclusivo) da parte `index` de um plano. */
export function tikTokChunkRange(
  plan: TikTokChunkPlan,
  videoSize: number,
  index: number,
): { start: number; end: number } {
  const start = index * plan.chunkSize;
  const end = index === plan.totalChunks - 1 ? videoSize - 1 : start + plan.chunkSize - 1;
  return { start, end };
}

interface PostStatus {
  status: string | null;
  failReason: string | null;
  uploadedBytes: number | null;
  postId: string | null;
}

/** Vídeos pedidos à lista da conta (o teto da rota é 20). */
const RECENT_POSTS_MAX = 20;

export class TikTokPublishAdapter implements PublishAdapter, DraftTracker {
  readonly network = NETWORK;
  readonly destinations = ['TIKTOK_VIDEO'] as const;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly api: string;
  private readonly chunkBytes: number;
  private readonly isTrustedUploadUrl: (url: URL) => boolean;

  constructor(options: TikTokPublishOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.api = `${options.apiBaseUrl ?? DEFAULT_API_BASE_URL}/v2`;
    this.chunkBytes = options.chunkBytes ?? TIKTOK_CHUNK_BYTES;
    this.isTrustedUploadUrl = options.isTrustedUploadUrl ?? ((url) => url.protocol === 'https:');
  }

  async publish(input: PublishInput): Promise<PublishOutcome> {
    throwIfAborted(input.signal, NETWORK);
    const state = ownState(input.state, TIKTOK_PUBLISH_ADAPTER);
    const publishId = state ? stateString(state, 'publishId') : null;
    if (!state || !publishId) return this.start(input);
    return this.resume(input, state, publishId);
  }

  /** Confere um rascunho entregue: virou post público? (`externalId` = `publish_id`) */
  async checkDraft(input: {
    credentials: ProfileCredentials;
    externalId: string;
    signal?: AbortSignal;
  }): Promise<DraftCheck> {
    const inspection = await this.inspectDraft(input);
    return inspection.status === 'draft' ? { status: 'draft' } : inspection;
  }

  /** Caminho (a): a consulta de status, dizendo também se o post foi concluído sem id público. */
  async inspectDraft(input: {
    credentials: ProfileCredentials;
    externalId: string;
    signal?: AbortSignal;
  }): Promise<DraftInspection> {
    const status = await this.fetchStatus(input.credentials, input.externalId, input.signal);
    if (status.status === 'FAILED') {
      const reason = status.failReason ?? 'failed';
      return { status: 'failed', code: reason, message: classifyTikTokFailReason(reason).message };
    }
    if (status.status === 'PUBLISH_COMPLETE' && status.postId) {
      return {
        status: 'published',
        externalId: status.postId,
        permalink: await this.fetchShareUrl(input.credentials, status.postId, input.signal),
      };
    }
    return { status: 'draft', completed: status.status === 'PUBLISH_COMPLETE' };
  }

  /**
   * Caminho (c): vídeos públicos mais recentes da conta (POST /v2/video/list/, escopo `video.list`). Os ids são
   * lidos como texto. Erros seguem a classificação de sempre (sem o escopo: PERMISSION).
   */
  async listRecentPosts(input: {
    credentials: ProfileCredentials;
    draftExternalId: string;
    signal?: AbortSignal;
  }): Promise<DraftPostCandidate[]> {
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/video/list/`,
      query: { fields: 'id,create_time,share_url,duration' },
      headers: JSON_HEADERS,
      bearerToken: input.credentials.accessToken,
      json: { max_count: RECENT_POSTS_MAX },
      signal: input.signal,
    });
    const data = readRecord(ensureTikTokOk(response, this.now()), 'data');
    const posts: DraftPostCandidate[] = [];
    for (const video of readArray(data, 'videos')) {
      const id = readString(video, 'id');
      const createTime = readNumber(video, 'create_time');
      if (!id || !/^\d+$/.test(id) || createTime === null || createTime <= 0) continue;
      posts.push({
        id,
        // `create_time`: UTC em SEGUNDOS (objeto de vídeo).
        createdAt: new Date(createTime * 1000),
        permalink: httpsLink(readString(video, 'share_url')),
        durationSeconds: readNumber(video, 'duration'),
      });
    }
    return posts;
  }

  /** Link do post (caminho b: o webhook traz só o id). Melhor esforço; nunca lança. */
  fetchPostLink(input: {
    credentials: ProfileCredentials;
    postId: string;
    signal?: AbortSignal;
  }): Promise<string | null> {
    return this.fetchShareUrl(input.credentials, input.postId, input.signal);
  }

  // ── Passo 1: início do envio para a caixa de entrada ──────────────────────
  private async start(input: PublishInput): Promise<PublishOutcome> {
    // O texto não vai ao TikTok (é a legenda sugerida), mas continua valendo a conferência de limites.
    assertTextAccepted('TIKTOK_VIDEO', input.text);
    const videoSize = input.media.sizeBytes;
    const plan = planTikTokChunks(videoSize, this.chunkBytes);
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/post/publish/inbox/video/init/`,
      headers: JSON_HEADERS,
      bearerToken: input.credentials.accessToken,
      json: {
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: videoSize,
          chunk_size: plan.chunkSize,
          total_chunk_count: plan.totalChunks,
        },
      },
      signal: input.signal,
    });
    if (readTikTokError(response.body)?.code === 'scope_not_authorized') {
      throw scopeMissingError(TIKTOK_RECONNECT_FOR_DRAFTS_MESSAGE, response.status);
    }
    const body = ensureTikTokOk(response, this.now());
    const data = readRecord(body, 'data');
    const publishId = readString(data, 'publish_id');
    const uploadUrl = parseUrl(readString(data, 'upload_url'));
    if (!publishId || !uploadUrl || !this.isTrustedUploadUrl(uploadUrl))
      throw unexpectedResponseError(NETWORK);

    const state: AdapterState = {
      adapter: TIKTOK_PUBLISH_ADAPTER,
      step: 'uploading',
      publishId,
      uploadUrl: uploadUrl.toString(),
      videoSize,
      chunkSize: plan.chunkSize,
      totalChunks: plan.totalChunks,
      startedAt: this.now().toISOString(),
    };
    await input.saveState(state);
    return this.upload(input, state, publishId, 0);
  }

  // ── Retomada: sempre começa conferindo o post na rede ─────────────────────
  private async resume(input: PublishInput, state: AdapterState, publishId: string): Promise<PublishOutcome> {
    const uploadFinished = state['step'] !== 'uploading';
    let status: PostStatus;
    try {
      status = await this.fetchStatus(input.credentials, publishId, input.signal);
    } catch (error) {
      // Arquivo completo (ou última parte já enviada): o post pode existir e não há mais como conferir.
      const mayExist = uploadFinished || stateString(state, 'finalChunkSentAt') !== null;
      return onResourceCheckError(input, error, NETWORK, mayExist, 'publish_unavailable');
    }

    if (status.status === 'FAILED') {
      return discardState(input, classifyTikTokFailReason(status.failReason ?? 'failed'));
    }
    if (status.status === 'PUBLISH_COMPLETE' || status.status === 'SEND_TO_USER_INBOX') {
      return this.delivered(input, publishId, status.postId);
    }
    if (uploadFinished) return pending(state, NEXT_CHECK_SECONDS);

    const plan = this.planOf(state, input);
    const videoSize = input.media.sizeBytes;
    const uploaded = status.uploadedBytes ?? 0;
    if (uploaded >= videoSize) return this.uploadComplete(input, state);
    // A rede informou que o arquivo está incompleto: a publicação não foi disparada, e a marca da última parte de
    // uma chamada anterior deixa de valer. (Sem `uploaded_bytes` a dúvida continua e a marca fica.)
    const working: AdapterState = { ...state };
    if (status.uploadedBytes !== null) delete working['finalChunkSentAt'];
    const firstChunk = Math.min(plan.totalChunks - 1, Math.floor(uploaded / plan.chunkSize));
    return this.upload(input, working, publishId, firstChunk);
  }

  private async fetchStatus(
    credentials: ProfileCredentials,
    publishId: string,
    signal?: AbortSignal,
  ): Promise<PostStatus> {
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/post/publish/status/fetch/`,
      headers: JSON_HEADERS,
      bearerToken: credentials.accessToken,
      json: { publish_id: publishId },
      signal,
    });
    const data = readRecord(ensureTikTokOk(response, this.now()), 'data');
    const status = readString(data, 'status');
    if (!status) throw unexpectedResponseError(NETWORK, response.status);
    return {
      status,
      failReason: readString(data, 'fail_reason'),
      uploadedBytes: readNumber(data, 'uploaded_bytes'),
      // Inteiro de 64 bits: lido do texto para não perder dígitos.
      postId: /"publicaly_available_post_id"\s*:\s*\[\s*"?(\d+)/.exec(response.text)?.[1] ?? null,
    };
  }

  // ── Passo 3: enviar as partes ─────────────────────────────────────────────
  private async upload(
    input: PublishInput,
    state: AdapterState,
    publishId: string,
    firstChunk: number,
  ): Promise<PublishOutcome> {
    const uploadUrl = parseUrl(stateString(state, 'uploadUrl'));
    if (!uploadUrl || !this.isTrustedUploadUrl(uploadUrl)) throw unexpectedResponseError(NETWORK);
    const plan = this.planOf(state, input);
    const videoSize = input.media.sizeBytes;
    const mimeType = UPLOAD_MIME_TYPES.has(input.media.mimeType) ? input.media.mimeType : 'video/mp4';

    const finalSentBefore = stateString(state, 'finalChunkSentAt') !== null;
    let current = state;
    let index = firstChunk;
    let resyncs = 0;
    while (index < plan.totalChunks) {
      const { start, end } = tikTokChunkRange(plan, videoSize, index);
      const isLast = index === plan.totalChunks - 1;
      if (isLast && stateString(current, 'finalChunkSentAt') === null) {
        // Gravado ANTES da última parte: ela dispara a publicação e a resposta pode se perder.
        current = { ...current, finalChunkSentAt: this.now().toISOString() };
        await input.saveState(current);
      }
      const bytes = await readRange(input.media, start, end, input.signal, NETWORK);
      const response = await this.http.request({
        network: NETWORK,
        method: 'PUT',
        url: uploadUrl.toString(),
        headers: { 'content-type': mimeType, 'content-range': `bytes ${start}-${end}/${videoSize}` },
        body: bytes,
        timeoutMs: UPLOAD_CHUNK_TIMEOUT_MS,
        signal: input.signal,
      });

      if (response.status === 201) return this.uploadComplete(input, current);
      if (response.status === 206 && !isLast) {
        index += 1;
        continue;
      }
      if (response.status === 206 || response.status === 416) {
        // O ponto do envio não bate com o da rede: realinha pelo que ela informa (`Content-Range` da resposta).
        resyncs += 1;
        const uploaded = uploadedBytesOf(response);
        if (uploaded === null || resyncs > MAX_RESYNCS) {
          throw new ProviderError(
            'TRANSIENT',
            'O TikTok não confirmou o ponto do envio do vídeo. O Octopus vai tentar de novo.',
            { code: 'upload_out_of_sync', httpStatus: response.status },
          );
        }
        if (uploaded >= videoSize) return this.uploadComplete(input, current);
        index = Math.min(plan.totalChunks - 1, Math.floor(uploaded / plan.chunkSize));
        continue;
      }
      if (response.status === 403 || response.status === 404) {
        return this.onUploadUrlGone(input, current, publishId, response.status, !finalSentBefore);
      }
      if (response.status >= 500) throw classifyTikTokError(response, this.now());
      throw new ProviderError('UNKNOWN', 'O TikTok recusou uma parte do vídeo enviada pelo Octopus.', {
        code: 'upload_rejected',
        httpStatus: response.status,
      });
    }
    return this.uploadComplete(input, current);
  }

  /** `upload_url` vencida (403) ou tarefa de envio inexistente (404): confere o post antes de dar o envio por morto. */
  private async onUploadUrlGone(
    input: PublishInput,
    state: AdapterState,
    publishId: string,
    httpStatus: number,
    /** A última parte foi marcada como enviada NESTA chamada (e acabou de ser recusada): não há dúvida. */
    sentNow: boolean,
  ): Promise<PublishOutcome> {
    const status = await this.fetchStatus(input.credentials, publishId, input.signal);
    if (status.status === 'FAILED') {
      return discardState(input, classifyTikTokFailReason(status.failReason ?? 'failed'));
    }
    if (status.status === 'PUBLISH_COMPLETE' || status.status === 'SEND_TO_USER_INBOX') {
      return this.delivered(input, publishId, status.postId);
    }
    if (status.uploadedBytes !== null && status.uploadedBytes >= input.media.sizeBytes) {
      return this.uploadComplete(input, state);
    }
    // A última parte saiu em uma chamada anterior e a rede não diz quanto recebeu: o post pode estar a caminho.
    // Fica aguardando o status em vez de recomeçar (recomeçar aqui poderia duplicar o post).
    if (status.uploadedBytes === null && stateString(state, 'finalChunkSentAt') !== null && !sentNow) {
      return this.uploadComplete(input, state);
    }
    return discardState(input, expiredResourceError(NETWORK, 'upload_url_expired', httpStatus));
  }

  private async uploadComplete(input: PublishInput, state: AdapterState): Promise<PublishOutcome> {
    const processing: AdapterState = {
      ...state,
      step: 'processing',
      uploadedAt: stateString(state, 'uploadedAt') ?? this.now().toISOString(),
    };
    await input.saveState(processing);
    return pending(processing, FIRST_CHECK_SECONDS);
  }

  // ── Resultado ─────────────────────────────────────────────────────────────
  private async delivered(
    input: PublishInput,
    publishId: string,
    postId: string | null,
  ): Promise<PublishOutcome> {
    if (postId) {
      return {
        status: 'published',
        externalId: postId,
        permalink: await this.fetchShareUrl(input.credentials, postId, input.signal),
      };
    }
    // Rascunho na caixa de entrada (ou post concluído ainda sem id público): o acompanhamento segue depois.
    return { status: 'draft_sent', externalId: publishId };
  }

  /** Link do post, em melhor esforço: o post já existe, e a falta do link não é erro. */
  private async fetchShareUrl(
    credentials: ProfileCredentials,
    postId: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      const response = await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: `${this.api}/video/query/`,
        query: { fields: 'id,share_url' },
        headers: JSON_HEADERS,
        bearerToken: credentials.accessToken,
        json: { filters: { video_ids: [postId] } },
        signal,
      });
      if (isTikTokError(response)) return null;
      const [video] = readArray(readRecord(response.body, 'data'), 'videos');
      return httpsLink(readString(video, 'share_url'));
    } catch {
      return null;
    }
  }

  /** O plano de partes gravado no início (o mesmo informado ao TikTok); sem ele, o plano padrão. */
  private planOf(state: AdapterState, input: PublishInput): TikTokChunkPlan {
    const chunkSize = stateNumber(state, 'chunkSize');
    const totalChunks = stateNumber(state, 'totalChunks');
    if (chunkSize !== null && chunkSize > 0 && totalChunks !== null && totalChunks > 0) {
      return { chunkSize, totalChunks };
    }
    return planTikTokChunks(input.media.sizeBytes, this.chunkBytes);
  }
}

/** Link público vindo da rede: só `https` (qualquer outro esquema é descartado). */
function httpsLink(value: string | null): string | null {
  const url = parseUrl(value);
  return url && url.protocol === 'https:' ? url.toString() : null;
}

/**
 * Bytes já recebidos, do cabeçalho `Content-Range: bytes 0-{UPLOADED_BYTES}/{TOTAL}` da resposta do envio. A doc
 * não diz se o número é a quantidade ou a posição do último byte; somar 1 serve às duas leituras, porque as
 * partes são enviadas inteiras (o resultado só é usado dividido pelo tamanho da parte ou comparado com o total).
 */
function uploadedBytesOf(response: ProviderHttpResponse): number | null {
  const match = /bytes\s+\d+-(\d+)\//.exec(response.headers.get('content-range') ?? '');
  return match ? Number(match[1]) + 1 : null;
}
