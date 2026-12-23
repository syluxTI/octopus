import { ChartNoAxesColumn, Link2 } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, Card, cn, DarkPanel, EmptyState, InlineAlert } from '@/design-system';
import { PATHS } from '@/app/paths';
import { useBlocks } from '@/features/connections/queries';
import { errorMessage } from '@/lib/api';
import { DailyEvolution } from '../components/DailyEvolution';
import { DashboardFilters } from '../components/DashboardFilters';
import { EngagementBreakdown } from '../components/EngagementBreakdown';
import { SummaryZone } from '../components/SummaryZone';
import { TopVideos } from '../components/TopVideos';
import { formatPeriod, formatUpdatedAt } from '../dates';
import {
  clearFilters,
  connectedProfiles,
  hasActiveFilters,
  isPeriodInProgress,
  parseDashboardView,
  toDashboardQuery,
  writeDashboardView,
  type DashboardView,
} from '../filters';
import { consideredDestinations, dashboardState, metricAvailability } from '../metrics';
import { useDashboardSummary, useDashboardTimeseries, useDashboardTopVideos } from '../queries';
import { useToday } from '../use-today';

/**
 * /dashboard — resultados das publicações feitas pelo Octopus (RF-01 a RF-06): filtros no endereço, números
 * principais com comparação, quebra por rede, evolução diária e melhores vídeos. Tudo vem das três rotas de
 * contracts/dashboard.ts; o tempo real refaz as consultas a cada `metrics.updated`.
 */
export default function DashboardPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const today = useToday();
  const view = useMemo(() => parseDashboardView(searchParams, today), [searchParams, today]);
  const query = useMemo(() => toDashboardQuery(view), [view]);
  // Os números vão só até hoje: a comparação com o período anterior usa o mesmo número de dias (ver filters.ts).
  const summaryQuery = useMemo(() => toDashboardQuery(view, today), [view, today]);

  const summary = useDashboardSummary(summaryQuery);
  const timeseries = useDashboardTimeseries(query);
  const topVideos = useDashboardTopVideos(query, view.sort);
  const blocks = useBlocks();

  // Sem novo item no histórico: "voltar" sai do Dashboard em vez de desfazer filtro por filtro.
  const change = (next: DashboardView) =>
    setSearchParams((current) => writeDashboardView(current, next, today), { replace: true });

  const data = summary.data;
  const blockItems = blocks.data?.items;
  const profiles = blockItems ? connectedProfiles(blockItems) : null;
  const selectedProfile = view.profileId ? profiles?.find((profile) => profile.id === view.profileId) : undefined;
  const destinations = data ? consideredDestinations(data, selectedProfile?.destinations ?? null) : [];

  const state = data ? dashboardState(data, profiles ? profiles.length : null) : null;
  const failed = !data && summary.isError;
  const filtered = hasActiveFilters(view, today);
  const period = data && !summary.isPlaceholderData ? data.period : view.period;
  const refreshing = summary.isPlaceholderData;

  const retryAll = () => {
    void summary.refetch();
    if (timeseries.isError) void timeseries.refetch();
    if (topVideos.isError) void topVideos.refetch();
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="page-title text-fg">Dashboard</h1>
          <p className="body-text mt-1 max-w-prose-box text-fg-muted">
            Resultados das publicações feitas pelo Octopus de {formatPeriod(period.from, period.to)}.
          </p>
        </div>
        {data && !refreshing ? (
          <div className="micro-meta flex min-w-0 flex-col gap-0.5 text-fg-muted sm:items-end sm:text-right">
            <p data-part="comparison-period">
              Comparação com {formatPeriod(data.previousPeriod.from, data.previousPeriod.to)}
              {isPeriodInProgress(view.period, today) ? ' · período em andamento, contado até hoje' : null}
            </p>
            <p data-part="updated-at">
              {data.updatedAt ? formatUpdatedAt(data.updatedAt) : 'Ainda sem coleta de métricas'}
            </p>
          </div>
        ) : null}
      </div>

      <DashboardFilters view={view} today={today} blocks={blockItems} onChange={change} />

      {data && summary.isError ? (
        <InlineAlert tone="info" title="Não foi possível atualizar agora">
          Os números abaixo são os da última leitura.{' '}
          <button type="button" className="font-semibold underline" onClick={retryAll}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : null}

      {failed ? (
        <Card>
          <InlineAlert title="Não foi possível carregar o Dashboard">
            {errorMessage(summary.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={retryAll}>
              Tentar de novo
            </button>
          </InlineAlert>
        </Card>
      ) : state === 'no-connections' ? (
        <Card>
          <EmptyState
            icon={<Link2 />}
            title="Conecte suas redes para começar"
            description="O Dashboard mostra os resultados dos vídeos que você publica pelo Octopus. Conecte as contas das redes e publique o primeiro vídeo."
            action={
              <Button asChild variant="primary">
                <Link to={PATHS.connections}>Ir para Conexões</Link>
              </Button>
            }
          />
        </Card>
      ) : state === 'no-publications' ? (
        <Card>
          <EmptyState
            icon={<ChartNoAxesColumn />}
            title={filtered ? 'Nenhuma publicação com estes filtros' : 'Nenhuma publicação neste período'}
            description="Publique um vídeo para acompanhar aqui as visualizações, os engajamentos e os seguidores ganhos."
            action={
              <>
                <Button asChild variant="primary">
                  <Link to={PATHS.publish}>Publicar um vídeo</Link>
                </Button>
                {filtered ? <Button onClick={() => change(clearFilters(view, today))}>Limpar filtros</Button> : null}
              </>
            }
          />
        </Card>
      ) : (
        <>
          {state === 'awaiting-metrics' ? (
            <InlineAlert tone="info" title="Ainda sem números neste período">
              Os números aparecem alguns minutos depois da publicação. Esta página se atualiza sozinha quando eles
              chegarem.
            </InlineAlert>
          ) : null}

          <div
            aria-busy={!data || refreshing || undefined}
            className={cn('flex flex-col gap-5 transition-opacity', refreshing && 'opacity-50')}
          >
            {!data ? (
              <span role="status" className="sr-only">
                Carregando os resultados
              </span>
            ) : null}
            <SummaryZone
              summary={data}
              view={view}
              today={today}
              destinations={destinations}
              blocks={blockItems}
              searchParams={searchParams}
            />
            <EngagementBreakdown summary={data} destinations={destinations} />
          </div>

          <DarkPanel className="grid gap-x-8 gap-y-10 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-5">
              <DailyEvolution
                query={timeseries}
                metric={view.metric}
                onMetricChange={(metric) => change({ ...view, metric })}
                availability={data ? metricAvailability(view.metric, data.unavailable, destinations) : null}
                today={today}
              />
            </div>
            <div className="min-w-0 lg:col-span-7">
              <TopVideos
                query={topVideos}
                sort={view.sort}
                onSortChange={(sort) => change({ ...view, sort })}
                viewsAvailability={data ? metricAvailability('views', data.unavailable, destinations) : null}
              />
            </div>
          </DarkPanel>
        </>
      )}
    </div>
  );
}
