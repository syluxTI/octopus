import { appDay, type PublicationDetail } from '@octopus/shared';
import { memo, useId } from 'react';
import { Card } from '@/design-system';
import { excerptOf, isMediaPurged, MEDIA_PURGED_MESSAGE, type TargetFilter } from '../tracking';
import { PublicationOptionsNote } from './PublicationOptionsNote';
import { PublicationSituation } from './PublicationSituation';
import { PublicationTargets } from './PublicationTargets';
import { PublicationThumb } from './PublicationThumb';
import { TargetCountsSummary } from './TargetCountsSummary';

export interface PublicationCardProps {
  publication: PublicationDetail;
  /** Posição do vídeo no lote (1, 2, 3...) e o total, para "Vídeo 2 de 5". */
  position: number;
  total: number;
  now: number;
  filter: TargetFilter;
  hideRetryFailed: boolean;
}

/**
 * Cartão de uma publicação (um vídeo) na página do lote: miniatura vertical, trecho do texto-base, situação
 * geral, quando foi ou será publicada e as entregas. Só redesenha quando a publicação, o filtro ou o dia mudam:
 * num lote com vários vídeos, o evento de um não mexe nos cartões dos outros.
 */
export const PublicationCard = memo(
  function PublicationCard({
    publication,
    position,
    total,
    now,
    filter,
    hideRetryFailed,
  }: PublicationCardProps) {
    const titleId = useId();
    const name = publication.media.originalName;
    return (
      <Card as="section" aria-labelledby={titleId} data-publication={publication.id} className="min-w-0">
        <div className="mb-4 flex items-start gap-4 border-b border-line pb-4">
          <PublicationThumb media={publication.media} />
          <div className="min-w-0 flex-1">
            {total > 1 ? (
              <p className="micro-meta text-fg-secondary">
                Vídeo {position} de {total}
              </p>
            ) : null}
            <h2 id={titleId} className="section-title break-words text-fg">
              {name}
            </h2>
            <p className="body-text mt-1 line-clamp-2 break-words text-fg-muted">
              {excerptOf(publication.baseText)}
            </p>
            <PublicationSituation publication={publication} now={now} className="mt-2.5" />
            <PublicationOptionsNote publication={publication} className="mt-2" />
            {isMediaPurged(publication.media) ? (
              <p data-part="media-purged" className="micro-meta mt-2 text-fg-muted">
                {MEDIA_PURGED_MESSAGE}
              </p>
            ) : null}
            <TargetCountsSummary counts={publication.counts} label={`Entregas de ${name}`} className="mt-2" />
          </div>
        </div>
        <PublicationTargets
          publication={publication}
          now={now}
          filter={filter}
          hideRetryFailed={hideRetryFailed}
        />
      </Card>
    );
  },
  (previous, next) =>
    previous.publication === next.publication &&
    previous.filter === next.filter &&
    previous.position === next.position &&
    previous.total === next.total &&
    previous.hideRetryFailed === next.hideRetryFailed &&
    // Do relógio só importa o dia (hoje, amanhã, ontem): a releitura em si não redesenha o cartão.
    appDay(previous.now) === appDay(next.now),
);
