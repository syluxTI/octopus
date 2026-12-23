import { daysBetween, type DashboardTimeseries, type TimeseriesDay } from '@octopus/shared';
import { pluralize, type TimelineChartPoint } from '@/design-system';
import { formatAxisDay, formatDay } from './dates';
import { countDays, type ChartMetric } from './filters';

/** Dados do gráfico de evolução diária (RF-05), a partir de GET /dashboard/timeseries. */

const METRIC_NOUNS: Record<ChartMetric, readonly [singular: string, plural: string]> = {
  views: ['visualização', 'visualizações'],
  engagements: ['engajamento', 'engajamentos'],
  followersGained: ['seguidor ganho', 'seguidores ganhos'],
};

const EMPTY_TEXT: Record<ChartMetric, string> = {
  views: 'Nenhuma visualização registrada neste período.',
  engagements: 'Nenhum engajamento registrado neste período.',
  followersGained: 'Nenhum seguidor ganho neste período.',
};

/** "9.140 visualizações", "1 engajamento", "−5 seguidores ganhos". */
export function metricCount(metric: ChartMetric, value: number): string {
  const [singular, plural] = METRIC_NOUNS[metric];
  return pluralize(value, singular, plural);
}

/** Teto de pontos aceito (o contrato limita o período; isto só protege a tela de uma resposta fora dele). */
const MAX_POINTS = 800;

/** Um ponto por dia do período, na ordem; dia que a API não trouxe entra como zero (sem buracos). */
export function dailyPoints(timeseries: DashboardTimeseries, metric: ChartMetric): TimelineChartPoint[] {
  const { from, to } = timeseries.period;
  const size = countDays(from, to);
  if (!(size >= 1) || size > MAX_POINTS) return [];
  const byDate = new Map<string, TimeseriesDay>(timeseries.days.map((day) => [day.date, day]));
  const crossesYear = from.slice(0, 4) !== to.slice(0, 4);
  return daysBetween(from, to).map((date) => ({
    key: date,
    label: formatDay(date),
    tick: formatAxisDay(date, crossesYear),
    value: byDate.get(date)?.[metric] ?? 0,
  }));
}

/** Resumo em texto do gráfico: o melhor dia do período, ou que não houve registro. */
export function chartSummary(points: readonly TimelineChartPoint[], metric: ChartMetric): string {
  const peak = points.reduce<TimelineChartPoint | null>(
    (top, point) => (point.value > (top?.value ?? 0) ? point : top),
    null,
  );
  return peak ? `Melhor dia: ${peak.label}, com ${metricCount(metric, peak.value)}.` : EMPTY_TEXT[metric];
}
