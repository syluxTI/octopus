import { type Destination, SHORTS_MAX_SECONDS, type YoutubeOptions } from '@octopus/shared';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import {
  classifyYouTubeError,
  classifyYouTubeUploadStatus,
  ensureYouTubeOk,
  isYouTubeError,
} from '../errors/youtube.errors.js';
import { type JsonRecord, readArray, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient, ProviderHttpResponse } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  ProviderError,
  type PublishAdapter,
  type PublishInput,
  type PublishMedia,
  type PublishOutcome,
} from '../provider.types.js';
import {
  type AdapterState,
  assertTextAccepted,
  discardState,
  expiredResourceError,
  formatSeconds,
  isHttpsOn,
  ownState,
  parseUrl,
  pending,
  readRange,
  secondsSince,
  stateString,
  throwIfAborted,
  unknownResultError,
  UPLOAD_CHUNK_TIMEOUT_MS,
} from './publish-common.js';

/**
 * PUBLICAÇÃO NO YOUTUBE (vídeo e Shorts) — docs/integracoes.md §4.2 a §4.5. Um adaptador para os dois destinos:
 * o envio é o mesmo (`videos.insert` com upload retomável) e NÃO existe parâmetro de API para "Short".
 *
 * VÍDEO × SHORTS (§4.3): quem classifica é o YouTube, por proporção e duração — vídeo quadrado ou vertical de até
 * 3 minutos vira Short. Por isso:
 *   YOUTUBE_SHORTS  recusa (CONTENT) vídeo mais largo que alto ou com mais de 3 minutos: ele seria publicado como
 *                   vídeo comum, que não é o que o usuário pediu.
 *   YOUTUBE_VIDEO   envia sempre; se o arquivo tiver formato de Short, o YouTube o mostra como Short (a tela avisa
 *                   antes).
 * DOIS ENVIOS POR CANAL (decisão P1, 22/12/2026, que substitui a D4): o mesmo canal pode receber o mesmo vídeo nos
 * DOIS destinos — uma entrega YOUTUBE_VIDEO e outra YOUTUBE_SHORTS, cada uma com o próprio estado e a própria
 * sessão de envio. O adaptador não deduplica por canal nem por vídeo: a única garantia é por ENTREGA (o estado
 * gravado impede que a mesma entrega crie dois vídeos).
 * `#Shorts` no texto não é acrescentado: a doc não confirma efeito (§6, ponto 16).
 *
 * PASSOS (campo `step` do estado)
 *   (sem estado)  POST /upload/youtube/v3/videos?uploadType=resumable com os metadados → URI da sessão (`Location`).
 *   uploading     PUT das partes (múltiplas de 256 KB) com `Content-Range`. O vídeo passa a existir quando a ÚLTIMA
 *                 parte chega: `finalChunkSentAt` é gravado antes dela. Toda retomada começa perguntando à sessão
 *                 (`Content-Range: bytes * /TOTAL`): 308 + `Range` = continua do byte seguinte; 200/201 = o envio
 *                 já tinha terminado e a resposta traz o vídeo (nada é enviado de novo).
 *   processing    vídeo criado (id gravado); GET /youtube/v3/videos?part=status,processingDetails até
 *                 `uploadStatus=processed` (devolve `pending`).
 *
 * SESSÃO MORTA → grava `{}` e lança: 404 na URI da sessão (TRANSIENT: a próxima tentativa abre outra — salvo se a
 * última parte já tinha saído em uma chamada anterior, quando não há como saber se o vídeo foi criado: erro
 * definitivo pedindo para conferir o canal) e os demais 4xx, que a doc dá como definitivos.
 * VÍDEO RECUSADO depois do envio (`failed`, `rejected`, `deleted`) → grava `{}` e lança CONTENT com o motivo.
 *
 * LINK: `https://www.youtube.com/watch?v=<id>` nos dois destinos (o formato `/shorts/<id>` não consta na
 * documentação oficial consultada).
 */
export const YOUTUBE_PUBLISH_ADAPTER = 'youtube-upload';

const NETWORK = 'YOUTUBE' as const;
const DEFAULT_API_BASE_URL = 'https://www.googleapis.com';
const UPLOAD_DOMAINS = ['googleapis.com'] as const;
/** As partes do upload retomável são múltiplas de 256 KB, exceto a última (§4.2). */
export const YOUTUBE_CHUNK_UNIT_BYTES = 256 * 1024;
export const YOUTUBE_CHUNK_BYTES = 32 * YOUTUBE_CHUNK_UNIT_BYTES;
const FIRST_CHECK_SECONDS = 15;
const NEXT_CHECK_SECONDS = 30;
/** Logo depois do envio a consulta pode ainda não achar o vídeo. */
const LIST_LAG_SECONDS = 120;
/** Passado este tempo em `uploaded`, o vídeo (que já está no canal) é dado como publicado. */
const PROCESSING_PATIENCE_SECONDS = 30 * 60;
/** Respostas seguidas sem avanço do envio antes de desistir da chamada. */
const MAX_STALLS = 2;

export interface YouTubePublishOptions {
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  apiBaseUrl?: string;
  /** Só para testes: partes menores (sempre múltiplas de 256 KB). */
  chunkBytes?: number;
  /** Só para testes com servidor local: aceita URI de sessão fora de googleapis.com. */
  isTrustedUploadUrl?: (url: URL) => boolean;
  now?: Clock;
}

/** O YouTube classificaria este arquivo como Short? (quadrado ou vertical, até 3 minutos — §4.3) */
export function isYouTubeShortFormat(media: Pick<PublishMedia, 'width' | 'height' | 'durationMs'>): boolean {
  return media.height >= media.width && media.durationMs / 1000 <= SHORTS_MAX_SECONDS;
}

/** YOUTUBE_SHORTS só aceita arquivo que o YouTube vai mesmo classificar como Short. Lança CONTENT com o motivo. */
export function assertYouTubeDestinationFits(
  destination: Destination,
  media: Pick<PublishMedia, 'width' | 'height' | 'durationMs'>,
): void {
  if (destination !== 'YOUTUBE_SHORTS' || isYouTubeShortFormat(media)) return;
  const seconds = media.durationMs / 1000;
  const reason =
    seconds > SHORTS_MAX_SECONDS
      ? `este tem ${formatSeconds(seconds)}`
      : `este é horizontal (${media.width}x${media.height})`;
  throw new ProviderError(
    'CONTENT',
    `O YouTube só classifica como Short vídeo quadrado ou vertical de até 3 minutos; ${reason} e seria publicado ` +
      `como vídeo comum. Publique em "YouTube" ou troque o vídeo.`,
    { code: 'not_a_short' },
  );
}

/** Link público de um vídeo do YouTube. */
export function youTubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

type UploadProgress = { videoId: string } | { offset: number };

export class YouTubePublishAdapter implements PublishAdapter {
  readonly network = NETWORK;
  readonly destinations = ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'] as const;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly api: string;
  private readonly chunkBytes: number;
  private readonly isTrustedUploadUrl: (url: URL) => boolean;

  constructor(options: YouTubePublishOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.api = options.apiBaseUrl ?? DEFAULT_API_BASE_URL;
    this.chunkBytes = options.chunkBytes ?? YOUTUBE_CHUNK_BYTES;
    if (this.chunkBytes <= 0 || this.chunkBytes % YOUTUBE_CHUNK_UNIT_BYTES !== 0) {
      throw new Error('As partes do envio ao YouTube precisam ser múltiplas de 256 KB.');
    }
    this.isTrustedUploadUrl = options.isTrustedUploadUrl ?? ((url) => isHttpsOn(url, UPLOAD_DOMAINS));
  }

  async publish(input: PublishInput): Promise<PublishOutcome> {
    throwIfAborted(input.signal, NETWORK);
    const state = ownState(input.state, YOUTUBE_PUBLISH_ADAPTER);
    if (!state) return this.start(input);

    const videoId = stateString(state, 'videoId');
    if (state['step'] === 'processing' && videoId) return this.checkProcessing(input, state, videoId);
    if (stateString(state, 'sessionUri')) return this.resumeUpload(input, state);
    return this.start(input);
  }

  // ── Passo 1: abrir a sessão ───────────────────────────────────────────────
  private async start(input: PublishInput): Promise<PublishOutcome> {
    assertTextAccepted(input.destination, input.text);
    assertYouTubeDestinationFits(input.destination, input.media);
    const options = input.options as Partial<YoutubeOptions>;
    const size = input.media.sizeBytes;

    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.api}/upload/youtube/v3/videos`,
      query: {
        uploadType: 'resumable',
        part: 'snippet,status,paidProductPlacementDetails',
        notifySubscribers: options.notifySubscribers ?? true,
      },
      headers: {
        'x-upload-content-length': String(size),
        'x-upload-content-type': contentTypeOf(input.media),
      },
      bearerToken: input.credentials.accessToken,
      json: {
        snippet: {
          title: (input.text.title ?? '').trim(),
          description: input.text.body,
          categoryId: options.categoryId ?? '22',
        },
        status: {
          privacyStatus: options.privacyStatus ?? 'public',
          selfDeclaredMadeForKids: options.madeForKids ?? false,
          containsSyntheticMedia: options.containsSyntheticMedia ?? false,
        },
        // Desde 16/11/2026 o YouTube não assume "false": a declaração vai sempre explícita (§4.2).
        paidProductPlacementDetails: { hasPaidProductPlacement: options.paidProductPlacement ?? false },
      },
      signal: input.signal,
    });
    if (isYouTubeError(response)) throw classifyYouTubeError(response, this.now());

    const sessionUri = parseUrl(response.headers.get('location'));
    if (!sessionUri || !this.isTrustedUploadUrl(sessionUri)) {
      throw unexpectedResponseError(NETWORK, response.status);
    }
    const state: AdapterState = {
      adapter: YOUTUBE_PUBLISH_ADAPTER,
      step: 'uploading',
      sessionUri: sessionUri.toString(),
      size,
      startedAt: this.now().toISOString(),
    };
    await input.saveState(state);
    return this.upload(input, state, 0);
  }

  // ── Retomada do envio: pergunta à sessão o que ela já tem ─────────────────
  private async resumeUpload(input: PublishInput, state: AdapterState): Promise<PublishOutcome> {
    const size = input.media.sizeBytes;
    const response = await this.http.request({
      network: NETWORK,
      method: 'PUT',
      url: this.sessionUriOf(state),
      headers: { 'content-range': `bytes */${size}` },
      bearerToken: input.credentials.accessToken,
      signal: input.signal,
    });
    const progress = await this.readProgress(input, state, response, false);
    if ('videoId' in progress) return this.uploaded(input, progress.videoId);

    // A sessão respondeu que o arquivo está incompleto: o vídeo não foi criado, e a marca da última parte de uma
    // chamada anterior deixa de valer.
    const incomplete: AdapterState = { ...state };
    delete incomplete['finalChunkSentAt'];
    return this.upload(input, incomplete, progress.offset);
  }

  // ── Passo 2: enviar as partes ─────────────────────────────────────────────
  private async upload(
    input: PublishInput,
    state: AdapterState,
    firstOffset: number,
  ): Promise<PublishOutcome> {
    const sessionUri = this.sessionUriOf(state);
    const size = input.media.sizeBytes;
    const contentType = contentTypeOf(input.media);

    let current = state;
    let offset = Math.max(0, firstOffset);
    let stalls = 0;
    while (offset < size) {
      const end = Math.min(offset + this.chunkBytes, size) - 1;
      if (end === size - 1 && stateString(current, 'finalChunkSentAt') === null) {
        // Gravado ANTES da última parte: é ela que cria o vídeo, e a resposta pode se perder.
        current = { ...current, finalChunkSentAt: this.now().toISOString() };
        await input.saveState(current);
      }
      const bytes = await readRange(input.media, offset, end, input.signal, NETWORK);
      const response = await this.http.request({
        network: NETWORK,
        method: 'PUT',
        url: sessionUri,
        headers: { 'content-type': contentType, 'content-range': `bytes ${offset}-${end}/${size}` },
        bearerToken: input.credentials.accessToken,
        body: bytes,
        timeoutMs: UPLOAD_CHUNK_TIMEOUT_MS,
        signal: input.signal,
      });
      const progress = await this.readProgress(input, current, response, true);
      if ('videoId' in progress) return this.uploaded(input, progress.videoId);

      // Continua do ponto que a REDE informa, não do que foi enviado.
      if (progress.offset <= offset) {
        stalls += 1;
        if (stalls > MAX_STALLS) break;
      }
      offset = progress.offset;
    }
    // O estado fica: a próxima chamada pergunta à sessão o que aconteceu.
    throw new ProviderError(
      'TRANSIENT',
      'O YouTube não confirmou o recebimento do vídeo. O Octopus vai conferir e continuar o envio.',
      { code: 'upload_unconfirmed' },
    );
  }

  /**
   * Interpreta a resposta da sessão (a uma parte ou à pergunta de status).
   * `answersThisCall`: a resposta é a uma parte enviada AGORA (não há dúvida sobre o que ela recusou).
   */
  private async readProgress(
    input: PublishInput,
    state: AdapterState,
    response: ProviderHttpResponse,
    answersThisCall: boolean,
  ): Promise<UploadProgress> {
    if (response.status === 308) {
      // Sem `Range`, a sessão ainda não recebeu nada.
      const end = /bytes=\d+-(\d+)/.exec(response.headers.get('range') ?? '')?.[1];
      return { offset: end === undefined ? 0 : Number(end) + 1 };
    }
    if (response.status === 200 || response.status === 201) {
      const videoId = readString(response.body, 'id');
      if (!videoId) throw unexpectedResponseError(NETWORK, response.status);
      return { videoId };
    }
    if (response.status === 404) {
      // Sessão expirada. Se a última parte saiu em uma chamada ANTERIOR, o vídeo pode ter sido criado.
      const mayExist = !answersThisCall && stateString(state, 'finalChunkSentAt') !== null;
      return discardState(
        input,
        mayExist
          ? unknownResultError(NETWORK, 'upload_result_unknown', 404)
          : expiredResourceError(NETWORK, 'upload_session_expired', 404),
      );
    }
    const error = classifyYouTubeError(response, this.now());
    // Falha passageira, token, cota e permissão não encerram a sessão: o estado fica para retomar.
    if (response.status >= 500 || [401, 403, 429].includes(response.status)) throw error;
    // Demais 4xx: definitivos (§4.2). A sessão terminou; a próxima chamada começa outra.
    return discardState(input, error);
  }

  private async uploaded(input: PublishInput, videoId: string): Promise<PublishOutcome> {
    // A URI da sessão não é mais necessária (e dá acesso ao envio): sai do estado.
    const processing: AdapterState = {
      adapter: YOUTUBE_PUBLISH_ADAPTER,
      step: 'processing',
      videoId,
      uploadedAt: this.now().toISOString(),
    };
    await input.saveState(processing);
    return pending(processing, FIRST_CHECK_SECONDS);
  }

  // ── Passo 3: acompanhar o processamento ───────────────────────────────────
  private async checkProcessing(
    input: PublishInput,
    state: AdapterState,
    videoId: string,
  ): Promise<PublishOutcome> {
    const publishedOutcome: PublishOutcome = {
      status: 'published',
      externalId: videoId,
      permalink: youTubeWatchUrl(videoId),
    };
    let body: JsonRecord;
    try {
      body = ensureYouTubeOk(
        await this.http.request({
          network: NETWORK,
          url: `${this.api}/youtube/v3/videos`,
          query: { part: 'status,processingDetails', id: videoId },
          bearerToken: input.credentials.accessToken,
          signal: input.signal,
        }),
        this.now(),
      );
    } catch (error) {
      // O vídeo JÁ existe no canal (o envio devolveu o id). Se a consulta é recusada de forma definitiva, não há
      // como acompanhar o processamento: o resultado é o vídeo enviado. Os demais erros seguem, com o estado.
      const definitive =
        error instanceof ProviderError &&
        (error.kind === 'CONTENT' || error.kind === 'UNKNOWN') &&
        error.code !== 'unexpected_response';
      if (definitive) return publishedOutcome;
      throw error;
    }

    const elapsed = secondsSince(state['uploadedAt'], this.now());
    const [video] = readArray(body, 'items');
    if (video === undefined) {
      if (elapsed !== null && elapsed < LIST_LAG_SECONDS) return pending(state, FIRST_CHECK_SECONDS);
      return discardState(input, classifyYouTubeUploadStatus('deleted', null));
    }
    const status = readRecord(video, 'status');
    switch (readString(status, 'uploadStatus')) {
      case 'processed':
        return publishedOutcome;
      case 'uploaded':
        if (elapsed !== null && elapsed > PROCESSING_PATIENCE_SECONDS) return publishedOutcome;
        return pending(state, NEXT_CHECK_SECONDS);
      case 'failed':
        return discardState(
          input,
          classifyYouTubeUploadStatus('failed', readString(status, 'failureReason')),
        );
      case 'rejected':
        return discardState(
          input,
          classifyYouTubeUploadStatus('rejected', readString(status, 'rejectionReason')),
        );
      case 'deleted':
        return discardState(input, classifyYouTubeUploadStatus('deleted', null));
      default:
        throw unexpectedResponseError(NETWORK);
    }
  }

  private sessionUriOf(state: AdapterState): string {
    const sessionUri = parseUrl(stateString(state, 'sessionUri'));
    if (!sessionUri || !this.isTrustedUploadUrl(sessionUri)) throw unexpectedResponseError(NETWORK);
    return sessionUri.toString();
  }
}

/** A API aceita `video/*` e `application/octet-stream` (§4.3). */
function contentTypeOf(media: Pick<PublishMedia, 'mimeType'>): string {
  return media.mimeType.startsWith('video/') ? media.mimeType : 'application/octet-stream';
}
