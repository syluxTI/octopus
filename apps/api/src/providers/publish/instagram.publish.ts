import type { InstagramOptions } from '@octopus/shared';
import {
  classifyInstagramContainerFailure,
  classifyMetaError,
  ensureMetaOk,
  INSTAGRAM_CONTAINER_NOT_FOUND_SUBCODE,
  INSTAGRAM_MEDIA_NOT_READY_SUBCODE,
  INSTAGRAM_RECREATE_CONTAINER_SUBCODES,
  isMetaError,
  metaSubcodeOf,
} from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { type JsonRecord, readArray, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  ProviderError,
  type PublishAdapter,
  type PublishInput,
  type PublishOutcome,
} from '../provider.types.js';
import {
  type AdapterState,
  assertTextAccepted,
  discardState,
  expiredResourceError,
  onResourceCheckError,
  ownState,
  parseUrl,
  pending,
  PUBLISH_REQUEST_GRACE_SECONDS,
  secondsSince,
  stateNumber,
  stateString,
  throwIfAborted,
  unknownResultError,
} from './publish-common.js';

/**
 * PUBLICAÇÃO NO INSTAGRAM (Reels) — docs/integracoes.md §1.2 a §1.5, fluxo "Instagram Login"
 * (host `graph.instagram.com`, decisão D12).
 *
 * PASSOS (campo `step` do estado)
 *   (sem estado)  POST /<IG_ID>/media com `media_type=REELS` e `video_url` → contêiner. O Instagram BUSCA o vídeo
 *                 pelo endereço: exige `media.getPublicUrl` (armazenamento S3). O upload retomável por bytes não é
 *                 usado: a doc não confirma que funcione com token do Instagram Login (§6, ponto 2).
 *   processing    contêiner criado; GET /<CONTÊINER>?fields=status_code,status até `FINISHED` (devolve `pending`).
 *   publishing    gravado ANTES de POST /<IG_ID>/media_publish. Se a resposta se perder, a chamada seguinte
 *                 confere o contêiner: `PUBLISHED` = o post existe (o id é localizado na lista de mídias do
 *                 perfil); `FINISHED` = não publicou, e o pedido é repetido para o MESMO contêiner (um contêiner
 *                 só vira um post).
 *   published     post criado (id gravado); falta só devolver o resultado com o link.
 *
 * CONTÊINER MORTO → grava `{}` e lança: `ERROR` (tipo conforme o subcódigo em `status`; sem subcódigo, CONTENT),
 * `EXPIRED` e os códigos de "recriar contêiner" (TRANSIENT: a próxima tentativa cria outro).
 *
 * LOCALIZAR O POST DEPOIS DE UMA RESPOSTA PERDIDA: o contêiner não informa o id da mídia publicada. O adaptador
 * lista `GET /<IG_ID>/media?fields=id,permalink,timestamp&since=<pedido>` e fica com a mídia mais antiga criada
 * a partir do pedido de publicação. `caption` e `media_product_type` não servem de critério: a referência os dá
 * como exclusivos do login via Facebook.
 */
export const INSTAGRAM_PUBLISH_ADAPTER = 'instagram-reels';

const NETWORK = 'INSTAGRAM' as const;
const DEFAULT_GRAPH_BASE_URL = 'https://graph.instagram.com';
/** Validade do endereço temporário entregue ao Instagram para baixar o vídeo. */
const VIDEO_URL_TTL_SECONDS = 60 * 60;
/** Primeira conferência do contêiner; depois, uma por minuto (recomendação oficial, §1.2). */
const FIRST_CHECK_SECONDS = 30;
const NEXT_CHECK_SECONDS = 60;
/** Vezes que "contêiner inexistente ou expirado" (2207008) é tolerado antes de criar outro (§1.5). */
const MAX_NOT_FOUND_RETRIES = 2;
/** Folga de relógio ao procurar o post criado por um pedido cuja resposta se perdeu. */
const LOOKUP_SKEW_SECONDS = 120;

export interface InstagramPublishOptions {
  /** Versão da Graph API, ex.: "v27.0" (`META_GRAPH_VERSION`). */
  graphVersion: string;
  http: ProviderHttpClient;
  /** Só para testes com servidor local. */
  graphBaseUrl?: string;
  now?: Clock;
}

export class InstagramPublishAdapter implements PublishAdapter {
  readonly network = NETWORK;
  readonly destinations = ['INSTAGRAM_REELS'] as const;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly base: string;

  constructor(options: InstagramPublishOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.base = `${options.graphBaseUrl ?? DEFAULT_GRAPH_BASE_URL}/${options.graphVersion}`;
  }

  async publish(input: PublishInput): Promise<PublishOutcome> {
    throwIfAborted(input.signal, NETWORK);
    const state = ownState(input.state, INSTAGRAM_PUBLISH_ADAPTER);
    const containerId = state ? stateString(state, 'containerId') : null;
    if (!state || !containerId) return this.createContainer(input);

    const mediaId = stateString(state, 'mediaId');
    if (state['step'] === 'published' && mediaId) return this.published(input, mediaId, null);
    return this.resume(input, state, containerId);
  }

  // ── Passo 1: contêiner ────────────────────────────────────────────────────
  private async createContainer(input: PublishInput): Promise<PublishOutcome> {
    assertTextAccepted('INSTAGRAM_REELS', input.text);
    const options = input.options as Partial<InstagramOptions>;

    const videoUrl = await input.media.getPublicUrl(VIDEO_URL_TTL_SECONDS);
    if (!videoUrl) {
      throw new ProviderError(
        'UNKNOWN',
        'Publicar no Instagram exige o armazenamento S3: o Instagram busca o vídeo por um endereço público, e o ' +
          'armazenamento local deste servidor não oferece um. Peça ao administrador para configurar o S3.',
        { code: 'STORAGE_PUBLIC_URL_REQUIRED' },
      );
    }

    const caption = input.text.body.trim();
    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        method: 'POST',
        url: `${this.base}/${input.credentials.profileExternalId}/media`,
        bearerToken: input.credentials.accessToken,
        json: {
          media_type: 'REELS',
          video_url: videoUrl,
          ...(caption === '' ? {} : { caption }),
          share_to_feed: options.shareToFeed ?? true,
        },
        signal: input.signal,
      }),
      this.now(),
    );
    const containerId = readString(body, 'id');
    if (!containerId) throw unexpectedResponseError(NETWORK);

    const state: AdapterState = {
      adapter: INSTAGRAM_PUBLISH_ADAPTER,
      step: 'processing',
      containerId,
      createdAt: this.now().toISOString(),
    };
    await input.saveState(state);
    return pending(state, FIRST_CHECK_SECONDS);
  }

  // ── Passo 2: conferir o contêiner ─────────────────────────────────────────
  private async resume(
    input: PublishInput,
    state: AdapterState,
    containerId: string,
  ): Promise<PublishOutcome> {
    const response = await this.http.request({
      network: NETWORK,
      url: `${this.base}/${containerId}`,
      query: { fields: 'status_code,status' },
      bearerToken: input.credentials.accessToken,
      signal: input.signal,
    });
    if (isMetaError(response)) {
      return this.onContainerError(input, state, classifyMetaError(NETWORK, response, this.now()));
    }
    const statusCode = readString(response.body, 'status_code');

    switch (statusCode) {
      case 'IN_PROGRESS':
        return pending(state, NEXT_CHECK_SECONDS);
      case 'FINISHED': {
        if (state['step'] === 'publishing') {
          // Pedido anterior sem resposta: pode ainda estar em curso no Instagram. Dá um tempo antes de repetir.
          const elapsed = secondsSince(state['publishRequestedAt'], this.now());
          if (elapsed !== null && elapsed >= 0 && elapsed < PUBLISH_REQUEST_GRACE_SECONDS) {
            return pending(state, Math.ceil(PUBLISH_REQUEST_GRACE_SECONDS - elapsed));
          }
        }
        return this.requestPublish(input, state, containerId);
      }
      case 'PUBLISHED':
        return this.recoverPublished(input, state, containerId);
      case 'ERROR':
        return discardState(input, classifyInstagramContainerFailure(readString(response.body, 'status')));
      case 'EXPIRED':
        return discardState(input, expiredResourceError(NETWORK, 'container_expired'));
      default:
        throw unexpectedResponseError(NETWORK, response.status);
    }
  }

  /**
   * Erro ao consultar ou publicar o contêiner: decide se ele ainda serve. Contêiner que a rede não reconhece mais
   * morre; se o pedido de publicação já tinha saído (`publishing`), o post pode existir e o erro avisa disso.
   */
  private async onContainerError(
    input: PublishInput,
    state: AdapterState,
    error: ProviderError,
  ): Promise<never> {
    const subcode = metaSubcodeOf(error);
    const publishRequested = state['step'] === 'publishing';
    const notFound = subcode === INSTAGRAM_CONTAINER_NOT_FOUND_SUBCODE;
    if (notFound) {
      const misses = (stateNumber(state, 'notFound') ?? 0) + 1;
      if (misses <= MAX_NOT_FOUND_RETRIES) {
        await input.saveState({ ...state, notFound: misses });
        throw error;
      }
    }
    if (notFound || (subcode !== null && INSTAGRAM_RECREATE_CONTAINER_SUBCODES.has(subcode))) {
      return discardState(
        input,
        publishRequested
          ? unknownResultError(NETWORK, error.code ?? 'container_gone', error.httpStatus)
          : error,
      );
    }
    return onResourceCheckError(input, error, NETWORK, publishRequested, 'container_unavailable');
  }

  // ── Passo 3: publicar ─────────────────────────────────────────────────────
  private async requestPublish(
    input: PublishInput,
    state: AdapterState,
    containerId: string,
  ): Promise<PublishOutcome> {
    // Gravado ANTES do pedido: se a resposta se perder, a próxima chamada confere o contêiner em vez de repetir.
    const publishing: AdapterState = {
      ...state,
      step: 'publishing',
      publishRequestedAt: this.now().toISOString(),
    };
    await input.saveState(publishing);

    const response = await this.http.request({
      network: NETWORK,
      method: 'POST',
      url: `${this.base}/${input.credentials.profileExternalId}/media_publish`,
      bearerToken: input.credentials.accessToken,
      json: { creation_id: containerId },
      signal: input.signal,
    });

    if (isMetaError(response)) {
      const error = classifyMetaError(NETWORK, response, this.now());
      // 5xx: não dá para saber se publicou. O estado "publishing" fica e a próxima chamada confere.
      if (response.status >= 500) throw error;

      // Daqui em diante a rede RECUSOU o pedido: não há publicação em curso.
      const waiting: AdapterState = { ...state, step: 'processing' };
      const subcode = metaSubcodeOf(error);
      if (subcode === INSTAGRAM_MEDIA_NOT_READY_SUBCODE) {
        await input.saveState(waiting);
        return pending(waiting, FIRST_CHECK_SECONDS);
      }
      // Conteúdo recusado: este contêiner não serve mais.
      if (error.kind === 'CONTENT') return discardState(input, error);
      if (
        subcode === INSTAGRAM_CONTAINER_NOT_FOUND_SUBCODE ||
        (subcode !== null && INSTAGRAM_RECREATE_CONTAINER_SUBCODES.has(subcode))
      ) {
        return this.onContainerError(input, waiting, error);
      }
      await input.saveState(waiting);
      throw error;
    }

    const mediaId = readString(response.body, 'id');
    if (!mediaId) throw unexpectedResponseError(NETWORK, response.status);
    return this.published(input, mediaId, null, state);
  }

  /** O contêiner consta como publicado, mas a resposta com o id do post se perdeu: procura o post no perfil. */
  private async recoverPublished(
    input: PublishInput,
    state: AdapterState,
    containerId: string,
  ): Promise<PublishOutcome> {
    const requestedAt = Date.parse(
      stateString(state, 'publishRequestedAt') ?? stateString(state, 'createdAt') ?? '',
    );
    const threshold = Number.isNaN(requestedAt) ? null : requestedAt - LOOKUP_SKEW_SECONDS * 1000;

    const body = ensureMetaOk(
      NETWORK,
      await this.http.request({
        network: NETWORK,
        url: `${this.base}/${input.credentials.profileExternalId}/media`,
        query: {
          fields: 'id,permalink,timestamp',
          since: threshold === null ? undefined : Math.floor(threshold / 1000),
        },
        bearerToken: input.credentials.accessToken,
        signal: input.signal,
      }),
      this.now(),
    );

    let found: { id: string; time: number; permalink: string | null } | null = null;
    for (const item of readArray(body, 'data')) {
      const id = readString(item, 'id');
      const time = parseGraphTime(readString(item, 'timestamp'));
      if (!id || time === null || (threshold !== null && time < threshold)) continue;
      if (!found || time < found.time) found = { id, time, permalink: readString(item, 'permalink') };
    }
    if (!found) {
      // O estado fica: a próxima tentativa procura de novo, sem publicar outra vez.
      throw new ProviderError(
        'TRANSIENT',
        'O Instagram confirmou a publicação, mas o post ainda não apareceu na lista do perfil. O Octopus vai conferir de novo.',
        { code: 'published_media_not_found' },
      );
    }
    return this.published(input, found.id, found.permalink, { ...state, containerId });
  }

  // ── Resultado ─────────────────────────────────────────────────────────────
  private async published(
    input: PublishInput,
    mediaId: string,
    knownPermalink: string | null,
    state?: AdapterState,
  ): Promise<PublishOutcome> {
    if (state) {
      await input.saveState({
        adapter: INSTAGRAM_PUBLISH_ADAPTER,
        step: 'published',
        containerId: state['containerId'],
        mediaId,
      });
    }
    const permalink = knownPermalink ?? (await this.fetchPermalink(input, mediaId));
    return { status: 'published', externalId: mediaId, permalink: parseUrl(permalink)?.toString() ?? null };
  }

  /** Link do post, em melhor esforço (duas tentativas): o post já existe, e a falta do link não é erro. */
  private async fetchPermalink(input: PublishInput, mediaId: string): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const body: JsonRecord = ensureMetaOk(
          NETWORK,
          await this.http.request({
            network: NETWORK,
            url: `${this.base}/${mediaId}`,
            query: { fields: 'permalink' },
            bearerToken: input.credentials.accessToken,
            signal: input.signal,
          }),
          this.now(),
        );
        return readString(body, 'permalink');
      } catch (error) {
        if (!(error instanceof ProviderError) || error.kind !== 'TRANSIENT' || input.signal.aborted)
          return null;
      }
    }
    return null;
  }
}

/** Data da Graph API ("2019-09-26T22:36:43+0000") em milissegundos; null se não for data. */
function parseGraphTime(value: string | null): number | null {
  if (!value) return null;
  const time = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(time) ? null : time;
}
