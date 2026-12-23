import { appDay, type Publication } from '@octopus/shared';
import { cn, PublicationStatusPill } from '@/design-system';
import { publicationWhenText } from '../tracking';

export interface PublicationSituationProps {
  publication: Pick<Publication, 'status' | 'mode' | 'scheduledAt' | 'firstPublishedAt' | 'createdAt'>;
  /** Momento da leitura (ex.: `dataUpdatedAt` da consulta): decide "hoje", "amanhã" e "ontem" em Brasília. */
  now: number;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Situação geral de uma publicação em pílula, com quando ela foi ou será publicada (horário de Brasília):
 * "Agendada · Agendada para amanhã às 09:00", "Publicando · Primeiro post hoje às 12:03".
 */
export function PublicationSituation({
  publication,
  now,
  size = 'md',
  className,
}: PublicationSituationProps) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <PublicationStatusPill status={publication.status} size={size} />
      <span className="micro-meta text-fg-muted">{publicationWhenText(publication, appDay(now))}</span>
    </div>
  );
}
