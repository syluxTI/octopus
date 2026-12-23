import {
  DESTINATION_LABELS,
  DESTINATION_NETWORK,
  NETWORK_LABELS,
  type DashboardSummary,
  type Destination,
  type MetricTotals,
  type Network,
} from '@octopus/shared';
import { formatNumber } from '@/design-system';

/** Regras de leitura dos números do Dashboard (contracts/dashboard.ts): comparação e disponibilidade por rede. */

// ── Comparação com o período anterior ────────────────────────────────────────
export type Comparison =
  /** Sem base: o período anterior não teve esse número (dividir por zero daria infinito). */
  | { kind: 'none' }
  | { kind: 'same' }
  | { kind: 'up' | 'down'; percent: number };

/** Abaixo disto a diferença é tratada como "igual" (evita "0% acima"). */
const SAME_THRESHOLD = 0.05;

/**
 * Variação do período atual sobre o anterior. A base é o valor absoluto do anterior, para que um saldo
 * negativo de seguidores não inverta o sentido da comparação.
 */
export function compare(current: number, previous: number): Comparison {
  if (previous === 0) return current === 0 ? { kind: 'same' } : { kind: 'none' };
  const percent = ((current - previous) / Math.abs(previous)) * 100;
  if (Math.abs(percent) < SAME_THRESHOLD) return { kind: 'same' };
  return { kind: percent > 0 ? 'up' : 'down', percent: Math.abs(percent) };
}

/** "12%", "3,4%" (abaixo de 10 ganha uma casa) ou "mais de 999%". */
export function formatChange(percent: number): string {
  if (percent > 999) return 'mais de 999%';
  const decimals = percent < 10 && Math.round(percent * 10) % 10 !== 0 ? 1 : 0;
  return `${formatNumber(percent, decimals)}%`;
}

// ── Disponibilidade por rede ─────────────────────────────────────────────────
/** Métricas que vêm de cada publicação (por destino). */
export const VIDEO_METRICS = ['views', 'likes', 'comments', 'shares', 'saves'] as const;
export type VideoMetric = (typeof VIDEO_METRICS)[number];
export const ENGAGEMENT_PARTS = ['likes', 'comments', 'shares', 'saves'] as const;
export type EngagementPart = (typeof ENGAGEMENT_PARTS)[number];
export type MetricKey = VideoMetric | 'engagements' | 'followersGained';

export const METRIC_LABELS: Record<MetricKey, string> = {
  views: 'Visualizações',
  likes: 'Curtidas',
  comments: 'Comentários',
  shares: 'Compartilhamentos',
  saves: 'Salvamentos',
  engagements: 'Engajamentos',
  followersGained: 'Seguidores ganhos',
};

export interface Availability {
  /**
   * available = todas as redes consideradas fornecem; partial = algumas não fornecem (o número não as inclui);
   * unavailable = nenhuma fornece: a tela diz "não disponível" em vez de zero.
   */
  state: 'available' | 'partial' | 'unavailable';
  /** Nomes das redes que não fornecem a métrica, na ordem do produto. */
  missing: string[];
  /** Quantas redes estão sendo consideradas (1 = "nesta rede"). */
  considered: number;
}

type Unavailable = DashboardSummary['unavailable'];

/** Destinos que entram nos números: os do resumo (com filtro de rede, só ele) e, com perfil escolhido, os dele. */
export function consideredDestinations(
  summary: Pick<DashboardSummary, 'byDestination'>,
  profileDestinations: readonly Destination[] | null,
): Destination[] {
  const all = summary.byDestination.map((item) => item.destination);
  if (!profileDestinations) return all;
  const narrowed = all.filter((destination) => profileDestinations.includes(destination));
  return narrowed.length > 0 ? narrowed : all;
}

function classify(missing: string[], considered: number): Availability {
  const state = missing.length === 0 ? 'available' : missing.length >= considered ? 'unavailable' : 'partial';
  return { state, missing, considered };
}

/** Destinos que não fornecem NENHUMA parte dos engajamentos. */
function withoutEngagements(unavailable: Unavailable, destination: Destination): boolean {
  return ENGAGEMENT_PARTS.every((part) => unavailable[part].includes(destination));
}

/**
 * Disponibilidade de uma métrica nas redes consideradas. Seguidores são medidos por perfil, então valem as
 * redes (YouTube e YouTube Shorts contam como uma só).
 */
export function metricAvailability(
  metric: MetricKey,
  unavailable: Unavailable,
  destinations: readonly Destination[],
): Availability {
  if (metric === 'followersGained') {
    const networks = [...new Set(destinations.map((destination) => DESTINATION_NETWORK[destination]))];
    const missing = networks.filter((network: Network) => unavailable.followers.includes(network));
    return classify(
      missing.map((network) => NETWORK_LABELS[network]),
      networks.length,
    );
  }
  const missing =
    metric === 'engagements'
      ? destinations.filter((destination) => withoutEngagements(unavailable, destination))
      : destinations.filter((destination) => unavailable[metric].includes(destination));
  return classify(
    missing.map((destination) => DESTINATION_LABELS[destination]),
    destinations.length,
  );
}

const listFormatter = new Intl.ListFormat('pt-BR', { style: 'long', type: 'conjunction' });

/** "Não disponível nesta rede" / "Não disponível nestas redes". */
export function unavailableText(availability: Availability): string {
  return availability.considered <= 1 ? 'Não disponível nesta rede' : 'Não disponível nestas redes';
}

/** Aviso discreto de quais redes não entram no número: "Não inclui TikTok e YouTube Shorts". */
export function missingNote(availability: Availability): string | null {
  if (availability.state !== 'partial') return null;
  return `Não inclui ${listFormatter.format(availability.missing)}`;
}

// ── Estados vazios ───────────────────────────────────────────────────────────
const ACTIVITY_FIELDS = ['views', 'likes', 'comments', 'shares', 'saves', 'engagements', 'followersGained'] as const;

/** Algum número coletado no período? */
export function hasMetricActivity(totals: MetricTotals): boolean {
  return ACTIVITY_FIELDS.some((field) => totals[field] !== 0);
}

export type DashboardState =
  /** Há números para mostrar. */
  | 'data'
  /** Publicou no período, mas a coleta ainda não trouxe números. */
  | 'awaiting-metrics'
  /** Nada publicado nem coletado no período, e nenhuma rede conectada. */
  | 'no-connections'
  /** Nada publicado nem coletado no período. */
  | 'no-publications';

/**
 * O que a tela mostra para um resumo. `connectedProfiles` = perfis conectados na área de trabalho (null
 * enquanto a lista de blocos não chegou: sem essa informação a tela não afirma que faltam conexões).
 */
export function dashboardState(summary: DashboardSummary, connectedProfiles: number | null): DashboardState {
  if (hasMetricActivity(summary.totals)) return 'data';
  const published = summary.totals.deliveries > 0 || summary.deliveryStatus.published > 0;
  if (published) return 'awaiting-metrics';
  // Entregas criadas que ainda não saíram (na fila, com erro): a tela mostra a situação delas.
  if (summary.deliveryStatus.total > 0) return 'data';
  return connectedProfiles === 0 ? 'no-connections' : 'no-publications';
}
