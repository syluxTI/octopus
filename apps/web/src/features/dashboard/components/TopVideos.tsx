import { DESTINATION_LABELS, type DashboardTopVideos, type TopVideo } from '@octopus/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { useId } from 'react';
import { Link } from 'react-router';
import {
  Carousel,
  cn,
  formatCompact,
  formatCountdown,
  formatShortDate,
  InlineAlert,
  KpiValue,
  PillSelector,
  pluralize,
  Skeleton,
  splitCompact,
} from '@/design-system';
import { libraryItemPath } from '@/features/library';
import { PublicationThumb } from '@/features/publications';
import { errorMessage } from '@/lib/api';
import { TOP_VIDEO_SORTS, type TopVideosSort } from '../filters';
import type { Availability } from '../metrics';

const SORT_LABELS: Record<TopVideosSort, string> = { views: 'Visualizações', engagements: 'Engajamentos' };
const SORT_OPTIONS = TOP_VIDEO_SORTS.map((sort) => ({ value: sort, label: SORT_LABELS[sort] }));

interface TopVideoCardProps {
  video: TopVideo;
  position: number;
  sort: TopVideosSort;
  /** false = a rede filtrada não fornece visualizações: aparece "não disponível" em vez de zero. */
  viewsAvailable: boolean;
}

function TopVideoCard({ video, position, sort, viewsAvailable }: TopVideoCardProps) {
  const text = video.baseText.trim();
  const viewsFirst = sort === 'views';
  const viewsText = viewsAvailable ? formatCompact(video.views) : null;
  return (
    <article data-publication={video.publicationId} className="relative flex h-full gap-3.5 rounded-card bg-dark-raised p-3.5">
      <div className="relative shrink-0 self-start">
        <PublicationThumb media={{ thumbnailUrl: video.thumbnailUrl }} className="w-20 sm:w-24" />
        <span className="micro-meta tabular absolute left-1.5 top-1.5 rounded-pill bg-dark px-2 py-0.5 font-semibold text-white">
          <span className="sr-only">Posição </span>
          {position}º
        </span>
        {video.durationMs ? (
          <span className="micro-meta tabular absolute bottom-1.5 right-1.5 rounded-pill bg-dark px-1.5 py-0.5 text-white">
            <span className="sr-only">Duração </span>
            {formatCountdown(video.durationMs / 1000)}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <h3 className="card-label line-clamp-3 break-words">
          <Link
            to={libraryItemPath(video.publicationId)}
            className="rounded-tick after:absolute after:inset-0 after:rounded-card"
          >
            {text || 'Vídeo sem texto'}
            <span className="sr-only"> (abrir na Biblioteca)</span>
          </Link>
        </h3>
        <p className="micro-meta mt-1 text-fg-secondary">
          {video.firstPublishedAt ? `Publicado em ${formatShortDate(video.firstPublishedAt)}` : 'Ainda não publicado'}
          {' · '}
          {pluralize(video.deliveries, 'perfil', 'perfis')}
        </p>

        <div className="mt-auto pt-4">
          <p className="micro-meta text-fg-secondary">{SORT_LABELS[sort]}</p>
          {viewsFirst && viewsText === null ? (
            <p className="card-label mt-1 text-fg-secondary">Não disponível nesta rede</p>
          ) : (
            <KpiValue value={splitCompact(viewsFirst ? video.views : video.engagements)} />
          )}
          <p className="micro-meta mt-1.5 text-fg-secondary">
            {viewsFirst
              ? `${formatCompact(video.engagements)} ${video.engagements === 1 ? 'engajamento' : 'engajamentos'}`
              : viewsText === null
                ? 'Visualizações não disponíveis nesta rede'
                : `${viewsText} ${video.views === 1 ? 'visualização' : 'visualizações'}`}
          </p>
          {video.bestDestination ? (
            <p className="micro-meta mt-0.5 text-fg-secondary">Melhor em {DESTINATION_LABELS[video.bestDestination]}</p>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export interface TopVideosProps {
  query: UseQueryResult<DashboardTopVideos>;
  sort: TopVideosSort;
  onSortChange: (sort: TopVideosSort) => void;
  /** Disponibilidade das visualizações nas redes consideradas (null enquanto o resumo não chegou). */
  viewsAvailability: Availability | null;
}

/**
 * Melhores vídeos do período (RF-06), em carrossel: miniatura vertical, trecho do texto-base, data, números e
 * em quantos perfis saiu. Cada item leva à Biblioteca.
 */
export function TopVideos({ query, sort, onSortChange, viewsAvailability }: TopVideosProps) {
  const titleId = useId();
  const items = query.data?.items ?? [];
  const viewsAvailable = viewsAvailability?.state !== 'unavailable';

  const header = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 id={titleId} className="section-title flex items-baseline gap-2">
        Melhores vídeos
        {query.data && items.length > 0 ? (
          <span className="micro-meta text-fg-secondary">{pluralize(items.length, 'vídeo', 'vídeos')}</span>
        ) : null}
      </h2>
      <PillSelector size="xs" label="Ordenar os melhores vídeos por" value={sort} onValueChange={onSortChange} options={SORT_OPTIONS} />
    </div>
  );

  if (query.data && items.length > 0) {
    return (
      <div
        aria-busy={query.isPlaceholderData || undefined}
        className={cn('min-w-0 transition-opacity', query.isPlaceholderData && 'opacity-50')}
      >
        <Carousel label="Vídeos de melhor desempenho" header={header} itemClassName="w-[19rem] max-w-[82vw]">
          {items.map((video, index) => (
            <TopVideoCard
              key={video.publicationId}
              video={video}
              position={index + 1}
              sort={sort}
              viewsAvailable={viewsAvailable}
            />
          ))}
        </Carousel>
      </div>
    );
  }

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-4">
      {header}
      {query.data ? (
        <p className="body-text py-10 text-center text-fg-muted">Nenhum vídeo com resultados neste período.</p>
      ) : query.isError ? (
        <InlineAlert title="Não foi possível carregar os melhores vídeos">
          {errorMessage(query.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : (
        <div aria-busy="true" className="flex gap-cards overflow-hidden">
          <span role="status" className="sr-only">
            Carregando os melhores vídeos
          </span>
          {[0, 1].map((card) => (
            <div key={card} className="flex w-[19rem] max-w-[82vw] shrink-0 gap-3.5 rounded-card bg-dark-raised p-3.5">
              <Skeleton shape="block" className="aspect-[9/16] h-auto w-20 sm:w-24" />
              <div className="min-w-0 flex-1">
                <Skeleton />
                <Skeleton className="mt-2 w-2/3" />
                <Skeleton className="mt-8 h-8 w-20" />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
