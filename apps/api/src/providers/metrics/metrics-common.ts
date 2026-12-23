import { type Destination, DESTINATION_NETWORK, NETWORK_LABELS, type Network } from '@octopus/shared';
import { type MetricsAdapter, type PostMetrics, ProviderError } from '../provider.types.js';

/**
 * Peças comuns dos adaptadores de métricas (Onda 4).
 *
 * POST QUE NÃO EXISTE MAIS: `ProviderError` não tem um tipo "não encontrado". Os adaptadores sinalizam com
 * `postNotFoundError` (tipo CONTENT, código `POST_NOT_FOUND`) e a coleta reconhece com `isPostNotFound`: é o
 * único erro que faz a coleta daquela entrega parar de vez.
 */
export const POST_NOT_FOUND_CODE = 'POST_NOT_FOUND';

/** Maior valor que cabe nas colunas de contagem (inteiro de 32 bits do PostgreSQL). */
export const MAX_COUNT = 2_147_483_647;

/**
 * Entrada de `fetchPostMetrics` (a da interface `MetricsAdapter`). `publishedAt` é opcional: a coleta o informa
 * sempre; quem não informar recebe o comportamento sem ele. Usos: a simulação calcula a idade do post; o YouTube
 * limita o período pedido à Analytics API.
 */
export type PostMetricsInput = Parameters<MetricsAdapter['fetchPostMetrics']>[0] & {
  /**
   * Formato do post quando o destino tem mais de um (Facebook: `reel` ou `video`, gravado pelo adaptador de
   * publicação em `platformState.format`). A coleta informa quando conhece; sem ele o adaptador descobre sozinho.
   */
  format?: string | null;
};

/**
 * Capacidade opcional de um adaptador de métricas: obter o link público de um post já publicado. A coleta usa
 * para preencher o link de entregas que ficaram sem ele (Facebook; ver facebook.metrics.ts).
 */
export interface PostPermalinkResolver {
  fetchPostPermalink(input: PostMetricsInput): Promise<string | null>;
}

export function asPermalinkResolver(adapter: MetricsAdapter): PostPermalinkResolver | null {
  const candidate = adapter as MetricsAdapter & Partial<PostPermalinkResolver>;
  return typeof candidate.fetchPostPermalink === 'function' ? (candidate as PostPermalinkResolver) : null;
}

export const NO_POST_METRICS: Readonly<PostMetrics> = {
  views: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
};

export function postNotFoundError(network: Network, httpStatus?: number): ProviderError {
  return new ProviderError(
    'CONTENT',
    `O post não existe mais no ${NETWORK_LABELS[network]} (foi apagado ou ficou inacessível para esta conta).`,
    { code: POST_NOT_FOUND_CODE, httpStatus },
  );
}

export function isPostNotFound(error: unknown): boolean {
  return error instanceof ProviderError && error.code === POST_NOT_FOUND_CODE;
}

/** Contagem vinda da rede: inteiro não negativo (texto numérico aceito), limitado a `MAX_COUNT`; senão null. */
export function toCount(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.min(Math.floor(parsed), MAX_COUNT);
}

/** Chamar o adaptador de uma rede com destino de outra é erro de programação, não da rede. */
export function assertDestinationOf(network: Network, destination: Destination): void {
  if (DESTINATION_NETWORK[destination] !== network) {
    throw new Error(`O destino ${destination} não é da rede ${network}.`);
  }
}
