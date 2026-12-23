import type { DashboardTimeseries } from '@octopus/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { useId, useMemo } from 'react';
import { cn, InlineAlert, PillSelector, Skeleton, TimelineChart } from '@/design-system';
import { errorMessage } from '@/lib/api';
import { chartSummary, dailyPoints, metricCount } from '../chart-data';
import { CHART_METRICS, type ChartMetric } from '../filters';
import { METRIC_LABELS, unavailableText, type Availability } from '../metrics';

const METRIC_OPTIONS = CHART_METRICS.map((metric) => ({
  value: metric,
  label: metric === 'followersGained' ? 'Seguidores' : METRIC_LABELS[metric],
}));

export interface DailyEvolutionProps {
  query: UseQueryResult<DashboardTimeseries>;
  metric: ChartMetric;
  onMetricChange: (metric: ChartMetric) => void;
  /** Disponibilidade da métrica escolhida nas redes consideradas (null enquanto o resumo não chegou). */
  availability: Availability | null;
  /** Hoje (Brasília): o gráfico abre com a dica nesse dia, quando ele está no período. */
  today: string;
}

/** Evolução diária (RF-05): o período dia a dia, com seletor de métrica. */
export function DailyEvolution({ query, metric, onMetricChange, availability, today }: DailyEvolutionProps) {
  const titleId = useId();
  const points = useMemo(() => (query.data ? dailyPoints(query.data, metric) : []), [query.data, metric]);
  const unavailable = availability?.state === 'unavailable';

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="section-title">
          Evolução diária
        </h2>
        <PillSelector
          size="xs"
          label="Métrica do gráfico"
          value={metric}
          onValueChange={onMetricChange}
          options={METRIC_OPTIONS}
          scrollable
        />
      </div>

      {unavailable && availability ? (
        <p className="body-text py-10 text-center text-fg-muted">
          {METRIC_LABELS[metric]}: {unavailableText(availability).toLowerCase()}.
        </p>
      ) : query.data ? (
        <div
          aria-busy={query.isPlaceholderData || undefined}
          className={cn('flex min-w-0 flex-col gap-2 transition-opacity', query.isPlaceholderData && 'opacity-50')}
        >
          <p className="micro-meta text-fg-secondary">{chartSummary(points, metric)}</p>
          <TimelineChart
            label={`${METRIC_LABELS[metric]} por dia`}
            data={points}
            defaultActiveKey={today}
            formatValue={(value) => metricCount(metric, value)}
          />
        </div>
      ) : query.isError ? (
        <InlineAlert title="Não foi possível carregar a evolução diária">
          {errorMessage(query.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : (
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Carregando a evolução diária
          </span>
          <Skeleton className="w-56" />
          <Skeleton shape="block" className="mt-3 h-60" />
        </div>
      )}
    </section>
  );
}
