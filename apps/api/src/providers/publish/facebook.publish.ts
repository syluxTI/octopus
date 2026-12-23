import { FACEBOOK_REEL_MAX_SECONDS } from '@octopus/shared';
import {
  classifyFacebookVideoFailure,
  classifyMetaError,
  classifyMetaUploadError,
  ensureMetaOk,
  isMetaError,
} from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, readBoolean, readNumber, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  ProviderError,
  type PublishAdapter,
  type PublishInput,
  type PublishOutcome,
} from '../provider.types.js';
import { type FacebookVideoFormat, facebookFormatOf, fetchFacebookPermalink } from './facebook-permalink.js';
import {
  type AdapterState,
  assertTextAccepted,
  discardState,
  expiredResourceError,
  isHttpsOn,
  onResourceCheckError,
  openBodyStream,
  ownState,
  parseUrl,
  pending,
  PUBLISH_REQUEST_GRACE_SECONDS,
  readRange,
  secondsSince,
  stateNumber,
  stateString,
  streamTimeoutMs,
  throwIfAborted,
  UPLOAD_CHUNK_TIMEOUT_MS,
} from './publish-common.js';

/**
 * PUBLICAÇÃO NO FACEBOOK (Reels de Página) — docs/integracoes.md §2.2 a §2.5. Todas as chamadas usam o token da
 * PÁGINA (`credentials.accessToken`); `credentials.profileExternalId` é o id da Página.
 *
 * PASSOS (campo `step` do estado)
 *   (sem estado)  POST /{page-id}/video_reels com `upload_phase=start` → `video_id` e `upload_url`.
 *   uploading     envio do arquivo para `upload_url` (rupload.facebook.com) em UMA requisição em fluxo, com os
 *                 cabeçalhos `offset` e `file_size`. Interrompido? A chamada seguinte lê
 *                 `status.uploading_phase.bytes_transfered` e continua desse ponto.
 *   finishing     gravado ANTES de POST /{page-id}/video_reels com `upload_phase=finish` e
 *                 `video_state=PUBLISHED`. Se a resposta se perder, a chamada seguinte confere a fase de publicação
 *                 em `status`; só repete o pedido se ela não tiver começado (e o pedido vale para o mesmo
 *                 `video_id`: um vídeo só vira um Reel).
 *   processing    pedido aceito; devolve `pending` até a fase de publicação terminar.
 * O id do Reel é o `video_id`. Por ele qualquer chamada posterior chega ao mesmo resultado, sem estado extra.
 *
 * VÍDEO MORTO → grava `{}` e lança: `video_status=expired` e falha de envio (TRANSIENT: a próxima tentativa
 * recomeça), erro de processamento (CONTENT, com as exigências do formato).
 *
 * Os parâmetros vão no corpo JSON, como no exemplo oficial do passo `start` da mesma rota (o exemplo do passo
 * `finish` usa a query string): legenda longa não cabe em URL e o token fica fora dela.
 *
 * VÍDEO COMUM DA PÁGINA (decisão P8; docs/integracoes.md §8.10) — vídeo com mais de `FACEBOOK_REEL_MAX_SECONDS`
 * (90 s) não cabe em Reel e sai como vídeo comum, pelo envio em partes de `POST /{page-id}/videos`. O estado leva
 * `format: 'video'`; sem esse campo, o estado é de um Reel.
 *   (sem estado)  `upload_phase=start` com `file_size` → `video_id`, `upload_session_id`, `start_offset` e
 *                 `end_offset` (o intervalo da próxima parte, ditado pela rede).
 *   uploading     `upload_phase=transfer` (multipart: `upload_session_id`, `start_offset`, `video_file_chunk`) até
 *                 `start_offset == end_offset`. Os deslocamentos devolvidos são gravados a cada parte: uma queda
 *                 retoma da última parte confirmada (a doc manda repetir a parte que falhou).
 *   finishing     gravado ANTES de `upload_phase=finish` (com `description`). Resposta perdida? A chamada
 *                 seguinte confere o vídeo em `status`; só repete o pedido se o vídeo não saiu do envio (o pedido
 *                 vale para a mesma sessão e o mesmo `video_id`: um envio só vira um vídeo).
 *   processing    devolve `pending` até `video_status = ready`.
 *
 * LINK (decisão de 22/12/2026): logo depois de publicado, `GET /{video-id}?fields=permalink_url`; se a rede não
 * devolver, o endereço canônico montado com os ids (facebook-permalink.ts). A entrega nunca sai sem link.
 *
 * FORA: `title` (o Octopus não tem título para o destino do Facebook).
 */
export const FACEBOOK_PUBLISH_ADAPTER = 'facebook-reels';

const NETWORK = 'FACEBOOK' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.facebook.com';
const UPLOAD_DOMAINS = ['facebook.com'] as const;
const FIRST_CHECK_SECONDS = 15;
const NEXT_CHECK_SECONDS = 30;
/** Teto de uma parte do vídeo comum mantida na memória (a rede costuma pedir partes de até ~50 MiB). */
const MAX_VIDEO_CHUNK_BYTES = 64 * 1024 * 1024;
/** Respostas seguidas da rede sem avanço do envio antes de desistir desta chamada. */
const MAX_STALLED_TRANSFERS = 3;

/** O vídeo passa do teto de Reel e sai como vídeo comum da Página? */
export function isFacebookRegularVideo(durationMs: number): boolean {
  return durationMs > FACEBOOK_REEL_MAX_SECONDS * 1000;
}

export interface FacebookPublishOptions {
  /** Versão da Graph API, ex.: "v27.0" (`META_GRAPH_VERSION`). */
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  /** Só para testes com servidor local: aceita `upload_url` fora de facebook.com. */
  isTrustedUploadUrl?: (url: URL) => boolean;
  /** Só para testes: teto menor para as partes do vídeo comum. */
  maxVideoChunkBytes?: number;
  now?: Clock;
}

interface VideoStatus {
  videoStatus: string | null;
  uploading: string | null;
  bytesTransferred: number | null;
  processing: string | null;
  publishing: string | null;
  publishStatus: string | null;
  /** Primeiro erro informado em uma das fases. */
  phaseError: unknown;
}

const done = (status: string | null): boolean => status === 'complete' || status === 'completed';

export class FacebookPublishAdapter implements PublishAdapter {
  readonly network = NETWORK;
  readonly destinations = ['FACEBOOK_REELS'] as const;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;
  private readonly isTrustedUploadUrl: (url: URL) => boolean;
  private readonly maxVideoChunkBytes: number;

  constructor(options: FacebookPublishOptions) {
    this.maxVideoChunkBytes = Math.max(1, options.maxVideoChunkBytes ?? MAX_VIDEO_CHUNK_BYTES);
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.base = `${options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${options.graphVersion}`;
    this.isTrustedUploadUrl = options.isTrustedUploadUrl ?? ((url) => isHttpsOn(url, UPLOAD_DOMAINS));
  }

  async publish(input: PublishInput): Promise<PublishOutcome> {
    throwIfAborted(input.signal, NETWORK);
    const state = ownState(input.state, FACEBOOK_PUBLISH_ADAPTER);
    const videoId = state ? stateString(state, 'videoId') : null;
    if (!state || !videoId) {
      return isFacebookRegularVideo(input.media.durationMs) ? this.startVideo(input) : this.start(input);
    }
    return this.resume(input, state, videoId);
  }

  // ── Passo 1: iniciar ──────────────────────────────────────────────────────
  private async start(input: PublishInput): Promise<PublishOutcome> {
    assertTextAccepted('FACEBOOK_REELS', input.text);
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: this.reelsUrl(input),
        json: { upload_phase: 'start', access_token: input.credentials.accessToken },
        signal: input.signal,
      }),
      this.now(),
    );
    const videoId = readString(body, 'video_id');
    const uploadUrl = parseUrl(readString(body, 'upload_url'));
    // O token da Página só é enviado para um endereço da própria Meta.
    if (!videoId || !uploadUrl || !this.isTrustedUploadUrl(uploadUrl)) throw unexpectedResponseError(NETWORK);

    const state: AdapterState = {
      adapter: FACEBOOK_PUBLISH_ADAPTER,
      step: 'uploading',
      videoId,
      uploadUrl: uploadUrl.toString(),
      startedAt: this.now().toISOString(),
    };
    await input.saveState(state);
    await this.upload(input, state, 0);
    return this.finish(input, state, videoId);
  }

  // ── Retomada: sempre começa conferindo o vídeo na rede ────────────────────
  private async resume(input: PublishInput, state: AdapterState, videoId: string): Promise<PublishOutcome> {
    const format = facebookFormatOf(state);
    const publishRequested = state['step'] !== 'uploading';
    let status: VideoStatus;
    try {
      status = await this.fetchStatus(input, videoId);
    } catch (error) {
      return onResourceCheckError(input, error, NETWORK, publishRequested, 'video_unavailable');
    }

    if (status.videoStatus === 'expired') {
      return discardState(input, expiredResourceError(NETWORK, 'video_expired'));
    }
    if (status.videoStatus === 'upload_failed' || status.uploading === 'error') {
      return discardState(
        input,
        new ProviderError(
          'TRANSIENT',
          'O envio do vídeo ao Facebook falhou no meio do caminho. O Octopus vai enviar de novo.',
          { code: 'upload_failed' },
        ),
      );
    }
    if (
      status.videoStatus === 'error' ||
      status.processing === 'error' ||
      status.publishing === 'error' ||
      status.publishStatus === 'error' ||
      status.phaseError !== null
    ) {
      return discardState(input, classifyFacebookVideoFailure(status.phaseError, status.videoStatus, format));
    }
    if (
      done(status.publishing) ||
      (status.videoStatus === 'ready' && status.publishStatus === 'published') ||
      // Vídeo comum: a publicação foi pedida junto com o fim do envio; pronto = publicado.
      (format === 'video' && publishRequested && status.videoStatus === 'ready')
    ) {
      return this.published(input, videoId, format);
    }

    const publishingStarted =
      (status.publishing !== null && status.publishing !== 'not_started') ||
      status.publishStatus !== null ||
      // Vídeo comum: saiu do envio para o processamento = o pedido de conclusão chegou.
      (format === 'video' && (status.videoStatus === 'processing' || done(status.uploading)));

    switch (state['step']) {
      case 'processing':
        return pending(state, NEXT_CHECK_SECONDS);
      case 'finishing': {
        if (publishingStarted) {
          const processing: AdapterState = { ...state, step: 'processing' };
          await input.saveState(processing);
          return pending(processing, NEXT_CHECK_SECONDS);
        }
        // Pedido anterior sem resposta e sem sinal de publicação: dá um tempo antes de repetir.
        const elapsed = secondsSince(state['finishRequestedAt'], this.now());
        if (elapsed !== null && elapsed >= 0 && elapsed < PUBLISH_REQUEST_GRACE_SECONDS) {
          return pending(state, Math.ceil(PUBLISH_REQUEST_GRACE_SECONDS - elapsed));
        }
        return format === 'video' ? this.finishVideo(input, state) : this.finish(input, state, videoId);
      }
      default: {
        if (format === 'video') return this.finishVideo(input, await this.transferVideo(input, state));
        const uploaded = done(status.uploading) || status.videoStatus === 'upload_complete';
        const offset = Math.max(0, status.bytesTransferred ?? 0);
        if (!uploaded && offset < input.media.sizeBytes) await this.upload(input, state, offset);
        return this.finish(input, state, videoId);
      }
    }
  }

  private async fetchStatus(input: PublishInput, videoId: string): Promise<VideoStatus> {
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/${videoId}`,
        query: { fields: 'status', access_token: input.credentials.accessToken },
        signal: input.signal,
      }),
      this.now(),
    );
    const status = readRecord(body, 'status');
    if (!status) throw unexpectedResponseError(NETWORK);
    const uploading = readRecord(status, 'uploading_phase');
    const processing = readRecord(status, 'processing_phase');
    const publishing = readRecord(status, 'publishing_phase');
    return {
      videoStatus: readString(status, 'video_status'),
      uploading: readString(uploading, 'status'),
      // A grafia da API é `bytes_transfered`; a correta é aceita por precaução.
      bytesTransferred:
        readNumber(uploading, 'bytes_transfered') ?? readNumber(uploading, 'bytes_transferred'),
      processing: readString(processing, 'status'),
      publishing: readString(publishing, 'status'),
      publishStatus: readString(publishing, 'publish_status'),
      phaseError:
        asRecord(processing?.['error']) ?? asRecord(publishing?.['error']) ?? asRecord(uploading?.['error']),
    };
  }

  // ── Passo 2: enviar o arquivo ─────────────────────────────────────────────
  private async upload(input: PublishInput, state: AdapterState, offset: number): Promise<void> {
    const uploadUrl = parseUrl(stateString(state, 'uploadUrl'));
    if (!uploadUrl || !this.isTrustedUploadUrl(uploadUrl)) throw unexpectedResponseError(NETWORK);
    const size = input.media.sizeBytes;
    throwIfAborted(input.signal, NETWORK);

    const { body, close } = await openBodyStream(input.media, offset);
    try {
      const response = await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: uploadUrl.toString(),
        headers: {
          authorization: `OAuth ${input.credentials.accessToken}`,
          offset: String(offset),
          file_size: String(size),
          'content-type': 'application/octet-stream',
          'content-length': String(size - offset),
        },
        body,
        timeoutMs: streamTimeoutMs(size - offset),
        signal: input.signal,
      });
      if (response.ok && readBoolean(response.body, 'success') === true) return;
      const error = classifyMetaUploadError(NETWORK, response, this.now());
      // Vídeo recusado no envio: não adianta retomar este `video_id`.
      if (error.kind === 'CONTENT') await discardState(input, error);
      throw error;
    } finally {
      close();
    }
  }

  // ── Passo 3: publicar ─────────────────────────────────────────────────────
  private async finish(input: PublishInput, state: AdapterState, videoId: string): Promise<PublishOutcome> {
    // Gravado ANTES do pedido: se a resposta se perder, a próxima chamada confere o vídeo em vez de repetir.
    const finishing: AdapterState = {
      ...state,
      step: 'finishing',
      finishRequestedAt: this.now().toISOString(),
    };
    await input.saveState(finishing);

    const description = input.text.body.trim();
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: this.reelsUrl(input),
      json: {
        access_token: input.credentials.accessToken,
        video_id: videoId,
        upload_phase: 'finish',
        video_state: 'PUBLISHED',
        ...(description === '' ? {} : { description }),
      },
      signal: input.signal,
    });

    if (isMetaError(response)) {
      const error = classifyMetaError(NETWORK, response, this.now());
      // 5xx: não dá para saber se o pedido entrou. O estado "finishing" fica e a próxima chamada confere.
      if (response.status >= 500) throw error;
      // A rede RECUSOU o pedido. Conteúdo recusado mata o vídeo; o resto volta a "arquivo enviado, falta publicar".
      if (error.kind === 'CONTENT') return discardState(input, error);
      await input.saveState({ ...state, step: 'uploading' });
      throw error;
    }
    if (readBoolean(response.body, 'success') !== true)
      throw unexpectedResponseError(NETWORK, response.status);

    const processing: AdapterState = { ...state, step: 'processing' };
    await input.saveState(processing);
    return pending(processing, FIRST_CHECK_SECONDS);
  }

  private reelsUrl(input: PublishInput): string {
    return `${this.base}/${input.credentials.profileExternalId}/video_reels`;
  }

  // ── Publicado: link pela API, com o endereço canônico de reserva ──────────
  private async published(
    input: PublishInput,
    videoId: string,
    format: FacebookVideoFormat,
  ): Promise<PublishOutcome> {
    const permalink = await fetchFacebookPermalink({
      http: this.http,
      base: this.base,
      accessToken: input.credentials.accessToken,
      pageId: input.credentials.profileExternalId,
      videoId,
      format,
      signal: input.signal,
    });
    return { status: 'published', externalId: videoId, permalink };
  }

  // ── Vídeo comum da Página (acima de 90 s) ─────────────────────────────────
  private videosUrl(input: PublishInput): string {
    return `${this.base}/${input.credentials.profileExternalId}/videos`;
  }

  private async startVideo(input: PublishInput): Promise<PublishOutcome> {
    assertTextAccepted('FACEBOOK_REELS', input.text);
    const size = input.media.sizeBytes;
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: this.videosUrl(input),
        form: { upload_phase: 'start', file_size: size, access_token: input.credentials.accessToken },
        signal: input.signal,
      }),
      this.now(),
    );
    const videoId = readString(body, 'video_id');
    const sessionId = readString(body, 'upload_session_id');
    const startOffset = readNumber(body, 'start_offset');
    const endOffset = readNumber(body, 'end_offset');
    if (!videoId || !sessionId || startOffset === null || endOffset === null) {
      throw unexpectedResponseError(NETWORK);
    }

    const state: AdapterState = {
      adapter: FACEBOOK_PUBLISH_ADAPTER,
      step: 'uploading',
      format: 'video',
      videoId,
      sessionId,
      startOffset,
      endOffset,
      startedAt: this.now().toISOString(),
    };
    await input.saveState(state);
    return this.finishVideo(input, await this.transferVideo(input, state));
  }

  /**
   * Envia as partes pedidas pela rede até `start_offset == end_offset`, gravando o ponto a cada resposta.
   * Devolve o estado com o último ponto gravado.
   */
  private async transferVideo(input: PublishInput, state: AdapterState): Promise<AdapterState> {
    const sessionId = stateString(state, 'sessionId');
    if (!sessionId) throw unexpectedResponseError(NETWORK);
    const size = input.media.sizeBytes;
    let current = state;
    let start = stateNumber(current, 'startOffset') ?? 0;
    let end = stateNumber(current, 'endOffset') ?? size;
    let stalled = 0;

    while (start < end && start < size) {
      throwIfAborted(input.signal, NETWORK);
      const last = Math.min(end, size, start + this.maxVideoChunkBytes) - 1;
      const bytes = await readRange(input.media, start, last, input.signal, NETWORK);
      const form = new FormData();
      form.set('access_token', input.credentials.accessToken);
      form.set('upload_phase', 'transfer');
      form.set('upload_session_id', sessionId);
      form.set('start_offset', String(start));
      form.set('video_file_chunk', new Blob([new Uint8Array(bytes)]), input.media.fileName);
      const response = await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: this.videosUrl(input),
        body: form,
        timeoutMs: UPLOAD_CHUNK_TIMEOUT_MS,
        signal: input.signal,
      });
      if (isMetaError(response)) {
        const error = classifyMetaError(NETWORK, response, this.now());
        // Falha passageira, token, limite e permissão: o ponto gravado fica e a parte é repetida depois.
        // Recusa definitiva: a sessão de envio não serve mais; nada foi publicado, recomeça do zero.
        if (response.status < 500 && (error.kind === 'CONTENT' || error.kind === 'UNKNOWN')) {
          await discardState(input, error);
        }
        throw error;
      }
      const nextStart = readNumber(response.body, 'start_offset');
      const nextEnd = readNumber(response.body, 'end_offset');
      if (nextStart === null || nextEnd === null) throw unexpectedResponseError(NETWORK, response.status);
      stalled = nextStart <= start ? stalled + 1 : 0;
      if (stalled >= MAX_STALLED_TRANSFERS) {
        throw new ProviderError(
          'TRANSIENT',
          'O Facebook não confirmou o avanço do envio do vídeo. O Octopus vai tentar de novo.',
          { code: 'upload_stalled', httpStatus: response.status },
        );
      }
      start = nextStart;
      end = nextEnd;
      current = { ...current, startOffset: start, endOffset: end };
      await input.saveState(current);
    }
    return current;
  }

  private async finishVideo(input: PublishInput, state: AdapterState): Promise<PublishOutcome> {
    const sessionId = stateString(state, 'sessionId');
    if (!sessionId) throw unexpectedResponseError(NETWORK);
    // Gravado ANTES do pedido: se a resposta se perder, a próxima chamada confere o vídeo em vez de repetir.
    const finishing: AdapterState = {
      ...state,
      step: 'finishing',
      finishRequestedAt: this.now().toISOString(),
    };
    await input.saveState(finishing);

    const description = input.text.body.trim();
    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: this.videosUrl(input),
      form: {
        access_token: input.credentials.accessToken,
        upload_phase: 'finish',
        upload_session_id: sessionId,
        ...(description === '' ? {} : { description }),
      },
      signal: input.signal,
    });

    if (isMetaError(response)) {
      const error = classifyMetaError(NETWORK, response, this.now());
      // 5xx: não dá para saber se o pedido entrou. O estado "finishing" fica e a próxima chamada confere.
      if (response.status >= 500) throw error;
      // Conteúdo recusado mata o envio; o resto volta a "arquivo enviado, falta concluir".
      if (error.kind === 'CONTENT') return discardState(input, error);
      await input.saveState({ ...state, step: 'uploading' });
      throw error;
    }
    if (readBoolean(response.body, 'success') !== true)
      throw unexpectedResponseError(NETWORK, response.status);

    const processing: AdapterState = { ...state, step: 'processing' };
    await input.saveState(processing);
    return pending(processing, FIRST_CHECK_SECONDS);
  }
}
