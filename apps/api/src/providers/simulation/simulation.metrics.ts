import { NETWORK_LABELS, type Network } from '@octopus/shared';
import { maskPostMetrics, type PostMetricKey } from '../metrics/metrics-catalog.js';
import { assertDestinationOf, MAX_COUNT, type PostMetricsInput } from '../metrics/metrics-common.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import {
  type MetricsAdapter,
  type PostMetrics,
  type ProfileCredentials,
  ProviderError,
} from '../provider.types.js';
import { parseSimulationToken, simulationHash, throwSimulatedFailure } from './simulation.codec.js';

/**
 * SIMULAÇÃO DAS MÉTRICAS — imita os números das quatro redes quando `PROVIDERS_SIMULATION=true` (recusada em
 * produção). Junto com as simulações do login e da publicação, é o único lugar do Octopus que finge uma rede.
 * Nada sai para a internet e nada é sorteado: o mesmo post, com a mesma idade, tem sempre os mesmos números.
 *
 * POST: os números saem do identificador do post (o "potencial" do vídeo, as taxas de curtida, comentário...) e
 * da IDADE dele. A curva sobe rápido nos primeiros dias e segue subindo devagar até 30 dias; todos os números
 * são funções crescentes da idade — NUNCA diminuem. O que o destino não fornece de verdade sai `null`, pela
 * mesma tabela dos adaptadores reais (metrics-catalog.ts): o Dashboard simulado mostra "não disponível" nos
 * mesmos lugares.
 *   A idade vem de `publishedAt`, que a coleta informa. Sem ele (campo extra, ver `PostMetricsInput`), conta a
 *   partir da primeira vez que este processo viu o post — só para não quebrar; reiniciar o processo zera essa
 *   referência.
 * PERFIL: seguidores = uma base derivada do identificador do perfil mais um crescimento diário constante, contado
 * de uma data fixa: também só cresce.
 *
 * PROVOCAR FALHAS, mesma convenção do login (`simulation.codec.ts`): identificador da conta ou do perfil contendo
 * `falha-metricas-<tipo>` faz toda coleta daquele perfil falhar com o tipo pedido. Monte com
 * `simulationFailureMarker('metricas', 'RATE_LIMIT')`.
 *
 * TOKENS: como na publicação simulada — token da simulação de outra rede ou vencido é recusado com AUTH; token que
 * não é da simulação é aceito.
 */
export const SIMULATION_METRICS_OPERATION = 'metricas';

const HOUR_SECONDS = 3600;
const DAY_SECONDS = 24 * HOUR_SECONDS;
/** Idade em que a parte lenta da curva termina de subir. */
const TAIL_SECONDS = 30 * DAY_SECONDS;
/** Data fixa de onde se conta o crescimento dos seguidores. */
const FOLLOWERS_EPOCH_MS = Date.UTC(2026, 0, 1);
const MAX_REMEMBERED_POSTS = 5_000;

/** Fração de 0 a 1 a partir de um byte do hash. */
const fraction = (hash: Buffer, offset: number): number => hash.readUInt8(offset) / 255;

/**
 * Números acumulados de um post simulado com `ageSeconds` de idade. Função pura e crescente na idade.
 * Exportada para os testes.
 */
export function simulatedPostMetrics(externalId: string, ageSeconds: number): Record<PostMetricKey, number> {
  const hash = simulationHash(`metricas:post:${externalId}`);
  // A maioria dos vídeos é modesta e alguns estouram: o cubo concentra os valores perto do piso.
  const potential = 300 + Math.floor((hash.readUInt32BE(0) / 0xffff_ffff) ** 3 * 150_000);
  const riseSeconds = (18 + (hash.readUInt8(4) % 54)) * HOUR_SECONDS;
  const age = Math.max(0, Number.isFinite(ageSeconds) ? ageSeconds : 0);
  const growth = 0.85 * (1 - Math.exp(-age / riseSeconds)) + 0.15 * Math.min(1, age / TAIL_SECONDS);

  const views = Math.min(Math.floor(potential * growth), MAX_COUNT);
  const likes = Math.floor(views * (0.02 + fraction(hash, 5) * 0.1));
  return {
    views,
    likes,
    comments: Math.floor(likes * (0.03 + fraction(hash, 6) * 0.12)),
    shares: Math.floor(likes * (0.02 + fraction(hash, 7) * 0.15)),
    saves: Math.floor(likes * (0.05 + fraction(hash, 8) * 0.25)),
  };
}

/** Seguidores de um perfil simulado em `at`. Função pura e crescente no tempo. Exportada para os testes. */
export function simulatedFollowers(network: Network, profileExternalId: string, at: Date): number {
  const hash = simulationHash(`metricas:perfil:${network}:${profileExternalId}`);
  const base = 150 + (hash.readUInt32BE(0) % 250_000);
  const perDay = 1 + (hash.readUInt8(4) % 40);
  const days = Math.max(0, at.getTime() - FOLLOWERS_EPOCH_MS) / (DAY_SECONDS * 1000);
  return Math.min(base + Math.floor(days * perDay), MAX_COUNT);
}

export class SimulationMetricsAdapter implements MetricsAdapter {
  private readonly label: string;
  /** Só para chamadas sem `publishedAt`: quando este processo viu cada post pela primeira vez. */
  private readonly firstSeen = new Map<string, number>();

  constructor(
    readonly network: Network,
    private readonly now: Clock = systemClock,
  ) {
    this.label = NETWORK_LABELS[network];
  }

  fetchPostMetrics(input: PostMetricsInput): Promise<PostMetrics> {
    return this.attempt(() => {
      assertDestinationOf(this.network, input.destination);
      this.assertCredentials(input.credentials);
      const now = this.now().getTime();
      const bornAt = input.publishedAt?.getTime() ?? this.rememberedBirth(input.externalId, now);
      return maskPostMetrics(
        input.destination,
        simulatedPostMetrics(input.externalId, (now - bornAt) / 1000),
      );
    });
  }

  fetchProfileMetrics(input: { credentials: ProfileCredentials }): Promise<{ followers: number | null }> {
    return this.attempt(() => {
      this.assertCredentials(input.credentials);
      return { followers: simulatedFollowers(this.network, input.credentials.profileExternalId, this.now()) };
    });
  }

  /** Como uma rede de verdade, a falha chega como promessa rejeitada. */
  private attempt<T>(run: () => T): Promise<T> {
    try {
      return Promise.resolve(run());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private rememberedBirth(externalId: string, now: number): number {
    const known = this.firstSeen.get(externalId);
    if (known !== undefined) return known;
    if (this.firstSeen.size >= MAX_REMEMBERED_POSTS) {
      const oldest = this.firstSeen.keys().next();
      if (!oldest.done) this.firstSeen.delete(oldest.value);
    }
    this.firstSeen.set(externalId, now);
    return now;
  }

  /** Token da simulação de outra rede ou vencido → AUTH; marcador `falha-metricas-<tipo>` na conta → a falha. */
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
      if (id) throwSimulatedFailure(this.network, id, SIMULATION_METRICS_OPERATION);
    }
  }
}
