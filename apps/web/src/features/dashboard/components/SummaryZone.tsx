import {
  DESTINATION_FORMAT_LABELS,
  DESTINATION_LABELS,
  DESTINATION_NETWORK,
  DESTINATIONS,
  type Block,
  type DashboardSummary,
  type Destination,
  type DestinationBreakdown,
} from '@octopus/shared';
import { Camera, Clapperboard, Heart, MonitorPlay, Music2, ThumbsUp, UserPlus, Zap } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import {
  ArcGauge,
  DotMatrix,
  formatCompact,
  formatNumber,
  formatPercent,
  KpiCard,
  KpiGrid,
  KpiValue,
  PeakCurve,
  pluralize,
  Skeleton,
  splitCompact,
  splitNumber,
  type KpiGridItem,
} from '@/design-system';
import { PATHS } from '@/app/paths';
import { dashboardSearch, type DashboardView } from '../filters';
import { metricAvailability, missingNote, unavailableText, type Availability } from '../metrics';
import { Delta } from './Delta';

const DESTINATION_ICONS: Record<Destination, ReactNode> = {
  INSTAGRAM_REELS: <Camera />,
  TIKTOK_VIDEO: <Music2 />,
  FACEBOOK_REELS: <ThumbsUp />,
  YOUTUBE_VIDEO: <MonitorPlay />,
  YOUTUBE_SHORTS: <Zap />,
};

/** Linha auxiliar de um cartão: comparação e, se houver, as redes que não entram no número. */
function MetricHint({
  current,
  previous,
  availability,
}: {
  current: number;
  previous: number;
  availability: Availability;
}) {
  if (availability.state === 'unavailable') return null;
  const note = missingNote(availability);
  return (
    <>
      <Delta current={current} previous={previous} />
      {note ? <span className="mt-0.5 block">{note}</span> : null}
    </>
  );
}

interface ViewsHeroProps {
  summary: DashboardSummary | undefined;
  availability: Availability | null;
}

/** Número principal da tela (guia §6): visualizações, com o medidor em arco da comparação. */
function ViewsHero({ summary, availability }: ViewsHeroProps) {
  const titleId = useId();
  const views = summary?.totals.views ?? 0;
  const previous = summary?.previous.views ?? 0;
  const unavailable = availability?.state === 'unavailable';
  // 100% = igual ao período anterior (ponteiro no topo); a escala vai até o dobro.
  const pace = summary && !unavailable && previous > 0 ? (views / previous) * 100 : null;
  const note = availability ? missingNote(availability) : null;
  return (
    <section aria-labelledby={titleId} className="flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h2 id={titleId} className="card-label text-fg">
          Visualizações
        </h2>
        {!summary || !availability ? (
          <Skeleton shape="block" className="mt-2 h-14 w-44" />
        ) : unavailable ? (
          <p className="section-title mt-2 text-fg-muted">{unavailableText(availability)}</p>
        ) : (
          <>
            <KpiValue size="display" value={splitCompact(views)} className="mt-1" />
            <div className="micro-meta mt-2 flex flex-col gap-0.5 text-fg-muted">
              {views >= 1000 ? <p>{formatNumber(views)} no total</p> : null}
              <p>
                <Delta current={views} previous={previous} />
              </p>
              {note ? <p>{note}</p> : null}
            </div>
          </>
        )}
      </div>
      {pace !== null ? (
        <ArcGauge
          value={pace}
          max={200}
          size={128}
          label={`Visualizações em ${formatPercent(Math.round(pace))} do período anterior`}
          className="max-[23rem]:hidden"
        />
      ) : null}
    </section>
  );
}

function destinationHint(item: DestinationBreakdown, engagements: Availability): ReactNode {
  return (
    <>
      {DESTINATION_FORMAT_LABELS[item.destination]} · {pluralize(item.profiles, 'perfil conectado', 'perfis conectados')}
      <span className="mt-0.5 block">
        {engagements.state === 'unavailable'
          ? 'Engajamentos não disponíveis'
          : `${formatCompact(item.engagements)} ${item.engagements === 1 ? 'engajamento' : 'engajamentos'}`}
        {' · '}
        {pluralize(item.deliveries, 'entrega', 'entregas')}
      </span>
    </>
  );
}

/** Conexões da rede que pedem atenção (expiradas ou com erro), dentro do bloco filtrado: pendência real. */
function attentionFor(blocks: readonly Block[] | undefined, destination: Destination, blockId: string | null): number {
  if (!blocks) return 0;
  const network = DESTINATION_NETWORK[destination];
  return blocks
    .filter((block) => blockId === null || block.id === blockId)
    .flatMap((block) => block.connections)
    .filter((connection) => connection.network === network && connection.status !== 'ACTIVE').length;
}

export interface SummaryZoneProps {
  /** undefined = ainda carregando: os cartões aparecem com o número em esqueleto. */
  summary: DashboardSummary | undefined;
  view: DashboardView;
  today: string;
  /** Destinos considerados nos números (o perfil escolhido restringe). */
  destinations: readonly Destination[];
  blocks: readonly Block[] | undefined;
  /** Parâmetros atuais do endereço, para os links que aplicam o filtro de rede. */
  searchParams: URLSearchParams;
}

/**
 * Zona superior (guia §6): à esquerda o número principal de visualizações e os cartões de engajamentos e de
 * seguidores ganhos; à direita a grade com um cartão por rede e o de publicações. Tudo vem do resumo.
 */
export function SummaryZone({ summary, view, today, destinations, blocks, searchParams }: SummaryZoneProps) {
  const loading = summary === undefined;
  const unavailable = summary?.unavailable;
  const availabilityOf = (metric: 'views' | 'engagements' | 'followersGained') =>
    unavailable ? metricAvailability(metric, unavailable, destinations) : null;
  const views = availabilityOf('views');
  const engagements = availabilityOf('engagements');
  const followers = availabilityOf('followersGained');

  const shown: readonly Destination[] = summary
    ? summary.byDestination.map((item) => item.destination)
    : view.destination
      ? [view.destination]
      : DESTINATIONS;
  const byDestination = new Map(summary?.byDestination.map((item) => [item.destination, item]));

  const destinationItems: KpiGridItem[] = shown.map((destination) => {
    const item = byDestination.get(destination);
    const label = DESTINATION_LABELS[destination];
    const attention = attentionFor(blocks, destination, view.blockId);
    const selected = view.destination === destination;
    const base: KpiGridItem = {
      id: destination,
      icon: DESTINATION_ICONS[destination],
      label,
      value: null,
      loading,
      action: {
        label: selected ? 'Ver todas as redes' : `Filtrar por ${label}`,
        to: `${PATHS.dashboard}${dashboardSearch(searchParams, { ...view, destination: selected ? null : destination, profileId: selected ? view.profileId : null }, today)}`,
      },
      ...(attention > 0 ? { alert: pluralize(attention, 'conexão pede atenção', 'conexões pedem atenção') } : {}),
    };
    if (!item || !unavailable) return { ...base, hint: DESTINATION_FORMAT_LABELS[destination] };
    const itemViews = metricAvailability('views', unavailable, [destination]);
    const itemEngagements = metricAvailability('engagements', unavailable, [destination]);
    const hasTrend = itemViews.state === 'available' && item.trend.length >= 2 && item.trend.some((value) => value > 0);
    return {
      ...base,
      hint: destinationHint(item, itemEngagements),
      value: itemViews.state === 'available' ? splitCompact(item.views) : null,
      emptyText: 'Visualizações não disponíveis',
      ...(hasTrend
        ? {
            chart: (
              <PeakCurve
                values={item.trend}
                label={`${label}: visualizações por dia nos últimos ${item.trend.length} dias do período`}
              />
            ),
          }
        : {}),
    };
  });

  // Destaque (um só por grade): a rede com mais visualizações, quando há mais de uma para comparar.
  const best = summary && summary.byDestination.length > 1
    ? summary.byDestination
        .filter((item) => unavailable && !unavailable.views.includes(item.destination))
        .reduce<DestinationBreakdown | null>((top, item) => (item.views > (top?.views ?? 0) ? item : top), null)
    : null;

  const status = summary?.deliveryStatus;
  const publicationsItem: KpiGridItem = {
    id: 'publications',
    icon: <Clapperboard />,
    label: 'Publicações',
    loading,
    value: summary ? splitNumber(summary.totals.videos, { unit: summary.totals.videos === 1 ? 'vídeo' : 'vídeos' }) : null,
    action: { label: 'Ver publicações na Biblioteca', to: PATHS.library },
    ...(summary && status
      ? {
          hint: (
            <>
              {pluralize(summary.totals.deliveries, 'entrega publicada', 'entregas publicadas')}
              {status.queue > 0 ? ` · ${formatNumber(status.queue)} na fila` : ''}
              <span className="mt-0.5 block">
                <Delta current={summary.totals.videos} previous={summary.previous.videos} />
              </span>
            </>
          ),
          ...(status.failed > 0 ? { alert: pluralize(status.failed, 'entrega com erro', 'entregas com erro') } : {}),
          ...(status.total > 0
            ? {
                chart: (
                  <DotMatrix
                    active={Math.round((status.published / status.total) * 12)}
                    total={12}
                    label={`${formatNumber(status.published)} de ${pluralize(status.total, 'entrega criada', 'entregas criadas')} no período já publicadas`}
                  />
                ),
              }
            : {}),
        }
      : {}),
  };

  return (
    <div className="grid gap-cards lg:grid-cols-12">
      <div className="flex min-w-0 flex-col gap-5 lg:col-span-4">
        <ViewsHero summary={summary} availability={views} />
        <div className="mt-auto grid grid-cols-2 gap-cards">
          <KpiCard
            icon={<Heart />}
            label="Engajamentos"
            loading={loading}
            value={summary && engagements?.state !== 'unavailable' ? splitCompact(summary.totals.engagements) : null}
            emptyText={engagements ? unavailableText(engagements) : undefined}
            hint={
              summary && engagements ? (
                <MetricHint
                  current={summary.totals.engagements}
                  previous={summary.previous.engagements}
                  availability={engagements}
                />
              ) : undefined
            }
          />
          <KpiCard
            icon={<UserPlus />}
            label="Seguidores ganhos"
            loading={loading}
            value={summary && followers?.state !== 'unavailable' ? splitNumber(summary.totals.followersGained) : null}
            emptyText={followers ? unavailableText(followers) : undefined}
            hint={
              summary && followers ? (
                <MetricHint
                  current={summary.totals.followersGained}
                  previous={summary.previous.followersGained}
                  availability={followers}
                />
              ) : undefined
            }
          />
        </div>
      </div>

      <KpiGrid
        className="lg:col-span-8"
        label="Resultados por rede"
        items={[...destinationItems, publicationsItem]}
        featuredId={best && best.views > 0 ? best.destination : null}
      />
    </div>
  );
}
