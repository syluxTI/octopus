import { randomBytes } from 'node:crypto';
import { type Destination, DESTINATION_NETWORK, NETWORK_LABELS, type Network } from '@octopus/shared';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  type DraftCheck,
  type ProfileCredentials,
  ProviderError,
  type PublishAdapter,
  type PublishInput,
  type PublishOutcome,
} from '../provider.types.js';
import { parseSimulationToken, throwSimulatedFailure } from '../simulation/simulation.codec.js';
import type { DraftInspection, DraftPostCandidate } from './draft-tracking.js';
import {
  type AdapterState,
  assertTextAccepted,
  ownState,
  pending,
  stateNumber,
  stateString,
  throwIfAborted,
} from './publish-common.js';
import { assertYouTubeDestinationFits } from './youtube.publish.js';

/**
 * SIMULAÇÃO DA PUBLICAÇÃO — imita as cinco saídas quando `PROVIDERS_SIMULATION=true` (recusada em produção).
 * Junto com a simulação do login, é o único lugar do Octopus que finge uma rede. Nada sai para a internet.
 *
 * COMPORTAMENTO (igual ao das redes, em poucos segundos)
 *   1ª chamada   confere o texto e o vídeo como a rede faria (limites de texto; em YouTube Shorts, o formato de
 *                Short), "recebe" o vídeo e devolve `pending`.
 *   seguintes    `pending` mais uma vez (em metade dos posts) e depois `published`, com identificador
 *                `sim-<rede>-<hex>` e link em `simulacao.octopus.invalid` (domínio reservado, nunca resolve).
 *
 * TIKTOK (decisão D15): termina como RASCUNHO (`draft_sent`), com `externalId` = identificador do envio
 * (`sim-tt-rascunho-<hex>-<instante do envio em base 36>`). `checkDraft` faz o rascunho "virar post" de forma
 * determinística: a partir de `SIMULATION_DRAFT_TO_POST_SECONDS` (10 min) depois do envio — o tempo da primeira
 * consulta do acompanhamento — devolve `published` com o id `sim-tt-<hex>` e o link. Antes disso, `draft`.
 * Com `#simular-rascunho-parado` no texto, o rascunho nunca vira post (a entrega fica em "Rascunho no TikTok").
 * IDENTIFICAÇÃO DO POST (docs/integracoes.md §8.11) — o marcador no texto escolhe o caminho exercitado:
 *   (sem marcador)             (a) a consulta de situação devolve o id do post depois dos 10 min;
 *   #simular-rascunho-webhook  (b) a consulta só diz "concluído, sem id" e a lista de vídeos vem vazia: o post só
 *                              é identificado quando chega o aviso em POST /api/v1/webhooks/tiktok;
 *   #simular-rascunho-lista    (c) a consulta diz "concluído, sem id" e `listRecentPosts` devolve o vídeo
 *                              `sim-tt-<hex>`, criado 10 min depois do envio.
 * O caminho fica gravado no próprio identificador do envio (`sim-tt-rascunho-lista-…`), sem estado global.
 * SEM ESTADO GLOBAL e idempotente: tudo fica no `state` da entrega. O identificador do post nasce na 1ª chamada e
 * é gravado na hora; qualquer chamada posterior com esse estado devolve o MESMO post.
 *
 * PROVOCAR FALHAS — MARCADORES NO TEXTO DO POST (título ou legenda), para demonstrar sem rede real:
 *   #simular-erro       CONTENT, sempre (a rede recusou o conteúdo: erro definitivo)
 *   #simular-instavel   TRANSIENT nas 2 primeiras chamadas; depois publica normalmente
 *   #simular-limite     RATE_LIMIT na 1ª chamada, com espera de 30 s; depois publica normalmente
 *   #simular-expirado   AUTH, sempre (a conexão é marcada como expirada; reconectar não resolve enquanto o
 *                       marcador estiver no texto)
 * Os marcadores só agem ANTES de o post começar: uma entrega já "recebida" pela rede segue até publicar.
 *
 * PROVOCAR FALHAS — MARCADOR NA CONTA, mesma convenção do login (`simulation.codec.ts`): o identificador da conta
 * ou do perfil contendo `falha-publicar-<tipo>` faz TODA publicação daquele perfil falhar com o tipo pedido
 * (auth, transitoria, limite, permissao, conteudo, desconhecida). Monte com
 * `simulationFailureMarker('publicar', 'RATE_LIMIT')`.
 *
 * TOKENS: token da simulação (`sim-...`) de outra rede ou vencido é recusado com AUTH, como no login simulado.
 * Token que não é da simulação é aceito: a simulação não tem como julgá-lo, e recusá-lo marcaria como expirada uma
 * conexão real só porque o servidor foi ligado em modo de simulação.
 */
export const SIMULATION_PUBLISH_ADAPTER = 'simulation';

export const SIMULATION_TEXT_MARKERS = {
  content: '#simular-erro',
  transient: '#simular-instavel',
  rateLimit: '#simular-limite',
  auth: '#simular-expirado',
  /** Só TikTok: o rascunho entregue nunca vira post. */
  draftStays: '#simular-rascunho-parado',
  /** Só TikTok: o post só é identificado pela lista de vídeos da conta. */
  draftByList: '#simular-rascunho-lista',
  /** Só TikTok: o post só é identificado pelo webhook. */
  draftByWebhook: '#simular-rascunho-webhook',
} as const;

/** TikTok: o rascunho simulado vira post a partir deste tempo depois do envio. */
export const SIMULATION_DRAFT_TO_POST_SECONDS = 10 * 60;
const DRAFT_ID = /^sim-tt-rascunho(-parado|-lista|-webhook)?-([0-9a-f]+)-([0-9a-z]+)$/;

type DraftInput = { credentials: ProfileCredentials; externalId: string; signal?: AbortSignal };

export const SIMULATION_FAILURE_OPERATION = 'publicar';
export const SIMULATION_TRANSIENT_FAILURES = 2;
export const SIMULATION_RATE_LIMIT_SECONDS = 30;
export const SIMULATION_CHECK_SECONDS = 3;

const POST_PATH: Record<Destination, string> = {
  INSTAGRAM_REELS: 'reel',
  FACEBOOK_REELS: 'reel',
  TIKTOK_VIDEO: 'video',
  YOUTUBE_VIDEO: 'video',
  YOUTUBE_SHORTS: 'shorts',
};

const NETWORK_SLUG: Record<Network, string> = {
  FACEBOOK: 'fb',
  INSTAGRAM: 'ig',
  TIKTOK: 'tt',
  YOUTUBE: 'yt',
};

export class SimulationPublishAdapter implements PublishAdapter {
  /** Só TikTok (definido no construtor: nas outras redes o método não existe, como nos adaptadores reais). */
  checkDraft?: (input: DraftInput) => Promise<DraftCheck>;
  /** Só TikTok: as capacidades de `DraftTracker` (draft-tracking.ts). */
  inspectDraft?: (input: DraftInput) => Promise<DraftInspection>;
  listRecentPosts?: (input: {
    credentials: ProfileCredentials;
    draftExternalId: string;
    signal?: AbortSignal;
  }) => Promise<DraftPostCandidate[]>;
  fetchPostLink?: (input: {
    credentials: ProfileCredentials;
    postId: string;
    signal?: AbortSignal;
  }) => Promise<string | null>;

  private readonly label: string;

  constructor(
    readonly network: Network,
    readonly destinations: readonly Destination[],
    private readonly now: Clock = systemClock,
  ) {
    this.label = NETWORK_LABELS[network];
    for (const destination of destinations) {
      if (DESTINATION_NETWORK[destination] !== network) {
        throw new Error(`O destino ${destination} não é da rede ${network}.`);
      }
    }
    if (network === 'TIKTOK') {
      /** Confere as credenciais como a rede faria e só então responde. */
      const guarded = <T>(
        input: { credentials: ProfileCredentials; signal?: AbortSignal },
        answer: () => T,
      ): Promise<T> => {
        try {
          if (input.signal) throwIfAborted(input.signal, network);
          this.assertCredentials(input.credentials);
          return Promise.resolve(answer());
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      this.inspectDraft = (input) => guarded(input, () => this.draftOf(input.externalId));
      this.checkDraft = (input) =>
        guarded(input, (): DraftCheck => {
          const inspection = this.draftOf(input.externalId);
          return inspection.status === 'draft' ? { status: 'draft' } : inspection;
        });
      this.listRecentPosts = (input) => guarded(input, () => this.recentPostsOf(input.draftExternalId));
      this.fetchPostLink = (input) =>
        guarded(input, (): string | null => this.permalinkOf('TIKTOK_VIDEO', input.postId)).catch(() => null);
    }
  }

  async publish(input: PublishInput): Promise<PublishOutcome> {
    throwIfAborted(input.signal, this.network);
    this.assertCredentials(input.credentials);

    const state = ownState(input.state, SIMULATION_PUBLISH_ADAPTER);
    const postId = state ? stateString(state, 'postId') : null;
    if (state && postId) return this.advance(input, state, postId);

    // A "rede" ainda não recebeu nada: é aqui que as falhas pedidas no texto acontecem.
    const failing = await this.failByTextMarker(input, state);
    return this.receive(input, failing);
  }

  // ── Falhas pedidas no texto ───────────────────────────────────────────────
  /** Lança a falha do marcador presente no texto, se ainda for a vez dela; devolve o estado das falhas já dadas. */
  private async failByTextMarker(input: PublishInput, state: AdapterState | null): Promise<AdapterState> {
    const text = `${input.text.title ?? ''}\n${input.text.body}`.toLowerCase();
    let current: AdapterState = state ?? { adapter: SIMULATION_PUBLISH_ADAPTER, step: 'failing' };

    if (text.includes(SIMULATION_TEXT_MARKERS.content)) {
      throw new ProviderError('CONTENT', `O ${this.label} recusou o conteúdo enviado (falha simulada).`, {
        code: 'simulated_content',
      });
    }
    if (text.includes(SIMULATION_TEXT_MARKERS.auth)) {
      throw new ProviderError(
        'AUTH',
        `A conexão com o ${this.label} expirou ou foi revogada (falha simulada). Conecte a conta novamente.`,
        { code: 'simulated_auth' },
      );
    }
    if (text.includes(SIMULATION_TEXT_MARKERS.transient)) {
      const failures = stateNumber(current, 'transientFailures') ?? 0;
      if (failures < SIMULATION_TRANSIENT_FAILURES) {
        await input.saveState({ ...current, transientFailures: failures + 1 });
        throw new ProviderError(
          'TRANSIENT',
          `O ${this.label} está instável no momento (falha simulada). Tente de novo em instantes.`,
          { code: 'simulated_transient' },
        );
      }
    }
    if (text.includes(SIMULATION_TEXT_MARKERS.rateLimit) && current['rateLimited'] !== true) {
      current = { ...current, rateLimited: true };
      await input.saveState(current);
      throw new ProviderError(
        'RATE_LIMIT',
        `O ${this.label} limitou as publicações por enquanto (falha simulada).`,
        { code: 'simulated_rate_limit', retryAfterSeconds: SIMULATION_RATE_LIMIT_SECONDS },
      );
    }
    return current;
  }

  // ── A "rede" recebe o vídeo ───────────────────────────────────────────────
  private async receive(input: PublishInput, failing: AdapterState): Promise<PublishOutcome> {
    assertTextAccepted(input.destination, input.text);
    assertYouTubeDestinationFits(input.destination, input.media);

    const random = randomBytes(6);
    const hex = random.toString('hex');
    const text = `${input.text.title ?? ''}\n${input.text.body}`.toLowerCase();
    const state: AdapterState = {
      ...failing,
      step: 'processing',
      postId:
        this.network === 'TIKTOK'
          ? `sim-tt-rascunho${draftVariant(text)}-${hex}-` +
            this.now().getTime().toString(36)
          : `sim-${NETWORK_SLUG[this.network]}-${hex}`,
      // Metade dos posts passa por uma conferência a mais, como uma rede que demora a processar.
      pendingTotal: 1 + ((random[0] ?? 0) % 2),
      pendingDone: 1,
      receivedAt: this.now().toISOString(),
    };
    // Gravado ANTES de responder: daqui em diante toda chamada devolve este mesmo post.
    await input.saveState(state);
    return pending(state, SIMULATION_CHECK_SECONDS);
  }

  private async advance(input: PublishInput, state: AdapterState, postId: string): Promise<PublishOutcome> {
    const outcome: PublishOutcome =
      this.network === 'TIKTOK'
        ? { status: 'draft_sent', externalId: postId }
        : { status: 'published', externalId: postId, permalink: this.permalinkOf(input.destination, postId) };
    if (state['step'] === 'published') return outcome;

    const done = stateNumber(state, 'pendingDone') ?? 1;
    if (done < (stateNumber(state, 'pendingTotal') ?? 1)) {
      const waiting: AdapterState = { ...state, pendingDone: done + 1 };
      await input.saveState(waiting);
      return pending(waiting, SIMULATION_CHECK_SECONDS);
    }
    await input.saveState({ ...state, step: 'published', publishedAt: this.now().toISOString() });
    return outcome;
  }

  // ── Credenciais e conta ───────────────────────────────────────────────────
  /** Token da simulação de outra rede ou vencido → AUTH; marcador `falha-publicar-<tipo>` na conta → a falha. */
  private assertCredentials(credentials: ProfileCredentials): void {
    const token = parseSimulationToken(credentials.accessToken);
    if (token) {
      const expectedKind = this.network === 'FACEBOOK' ? 'pt' : 'at';
      if (token.network !== this.network || token.kind !== expectedKind) {
        throw new ProviderError('AUTH', `O acesso simulado ao ${this.label} é inválido.`, {
          code: 'simulated_invalid_token',
        });
      }
      if (token.expiresAt !== null && token.expiresAt.getTime() <= this.now().getTime()) {
        throw new ProviderError(
          'AUTH',
          `O acesso simulado ao ${this.label} expirou. Conecte a conta novamente.`,
          { code: 'simulated_token_expired' },
        );
      }
    }
    for (const id of [credentials.profileExternalId, credentials.accountExternalId, token?.accountId]) {
      if (id) throwSimulatedFailure(this.network, id, SIMULATION_FAILURE_OPERATION);
    }
  }

  private permalinkOf(destination: Destination, postId: string): string {
    return `https://simulacao.octopus.invalid/${this.network.toLowerCase()}/${POST_PATH[destination]}/${postId}`;
  }

  /**
   * TikTok: 10 min depois do envio (instante gravado no próprio id) a pessoa "conclui o post". Daí em diante a
   * consulta devolve o id do post (sem marcador) ou só "concluído, sem id" (`-lista` e `-webhook`).
   */
  private draftOf(externalId: string): DraftInspection {
    const match = DRAFT_ID.exec(externalId);
    if (!match) {
      return {
        status: 'failed',
        code: 'simulated_unknown_draft',
        message: 'O TikTok não reconhece este rascunho (simulação).',
      };
    }
    const [, variant, hex = '', sentAt = ''] = match;
    const elapsedMs = this.now().getTime() - Number.parseInt(sentAt, 36);
    if (variant === '-parado' || elapsedMs < SIMULATION_DRAFT_TO_POST_SECONDS * 1000) {
      return { status: 'draft', completed: false };
    }
    if (variant) return { status: 'draft', completed: true };
    const postId = `sim-tt-${hex}`;
    return { status: 'published', externalId: postId, permalink: this.permalinkOf('TIKTOK_VIDEO', postId) };
  }

  /** TikTok: a lista de vídeos públicos só traz o post dos rascunhos `-lista`, depois dos 10 min. */
  private recentPostsOf(draftExternalId: string): DraftPostCandidate[] {
    const match = DRAFT_ID.exec(draftExternalId);
    if (!match || match[1] !== '-lista') return [];
    const sentAt = Number.parseInt(match[3] ?? '', 36);
    const postedAt = sentAt + SIMULATION_DRAFT_TO_POST_SECONDS * 1000;
    if (!Number.isFinite(sentAt) || this.now().getTime() < postedAt) return [];
    const postId = `sim-tt-${match[2] ?? ''}`;
    return [
      {
        id: postId,
        createdAt: new Date(postedAt),
        permalink: this.permalinkOf('TIKTOK_VIDEO', postId),
        durationSeconds: null,
      },
    ];
  }
}

function draftVariant(text: string): string {
  if (text.includes(SIMULATION_TEXT_MARKERS.draftStays)) return '-parado';
  if (text.includes(SIMULATION_TEXT_MARKERS.draftByList)) return '-lista';
  if (text.includes(SIMULATION_TEXT_MARKERS.draftByWebhook)) return '-webhook';
  return '';
}
