import type { DashboardSummary, Destination } from '@octopus/shared';
import { Bookmark, Heart, MessageCircle, Share2 } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Card, KpiValue, Skeleton, splitCompact } from '@/design-system';
import {
  ENGAGEMENT_PARTS,
  METRIC_LABELS,
  metricAvailability,
  missingNote,
  unavailableText,
  type EngagementPart,
} from '../metrics';
import { Delta } from './Delta';

const PART_ICONS: Record<EngagementPart, ReactNode> = {
  likes: <Heart />,
  comments: <MessageCircle />,
  shares: <Share2 />,
  saves: <Bookmark />,
};

export interface EngagementBreakdownProps {
  /** undefined = ainda carregando. */
  summary: DashboardSummary | undefined;
  /** Destinos considerados nos números (o perfil escolhido restringe). */
  destinations: readonly Destination[];
}

/**
 * Detalhamento dos engajamentos (RF-03): curtidas, comentários, compartilhamentos e salvamentos, cada um com a
 * comparação. O que a rede não fornece aparece como "não disponível", nunca como zero.
 */
export function EngagementBreakdown({ summary, destinations }: EngagementBreakdownProps) {
  const titleId = useId();
  return (
    <Card as="section" aria-labelledby={titleId}>
      <h2 id={titleId} className="card-label text-fg">
        Engajamentos em detalhe
      </h2>
      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-6 lg:grid-cols-4">
        {ENGAGEMENT_PARTS.map((part) => {
          const availability = summary ? metricAvailability(part, summary.unavailable, destinations) : null;
          const note = availability ? missingNote(availability) : null;
          return (
            <div key={part} data-metric={part} className="min-w-0 lg:border-l lg:border-line lg:pl-5 lg:first:border-l-0 lg:first:pl-0">
              <dt className="micro-meta flex items-center gap-1.5 text-fg-secondary [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:stroke-[1.5]">
                {PART_ICONS[part]}
                {METRIC_LABELS[part]}
              </dt>
              <dd className="mt-2 min-w-0">
                {!summary || !availability ? (
                  <Skeleton className="h-8 w-20" />
                ) : availability.state === 'unavailable' ? (
                  <span className="card-label text-fg-secondary">{unavailableText(availability)}</span>
                ) : (
                  <>
                    <KpiValue value={splitCompact(summary.totals[part])} />
                    <span className="micro-meta mt-1.5 block text-fg-secondary">
                      <Delta current={summary.totals[part]} previous={summary.previous[part]} />
                    </span>
                    {note ? <span className="micro-meta mt-0.5 block text-fg-secondary">{note}</span> : null}
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}
