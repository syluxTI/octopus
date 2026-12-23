import { DESTINATION_LABELS, DESTINATION_NETWORK, type Publication } from '@octopus/shared';
import { Repeat2 } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { publishReusePath } from '@/app/paths';
import { Button, Card, cn, formatDateTime, NetworkBadge } from '@/design-system';
import {
  isMediaPurged,
  MEDIA_PURGED_REUSE_REASON,
  PublicationSituation,
  PublicationThumb,
  TargetCountsSummary,
} from '@/features/publications';
import { excerptOf, hasOwnMoment } from '../library-view';

export interface LibraryItemProps {
  publication: Publication;
  /** Momento da leitura da lista: decide "hoje", "amanhã" e "ontem" em Brasília. */
  now: number;
  /** Parâmetros de consulta que abrem o detalhe deste item (mantêm filtros e página). */
  detailSearch: string;
  /** O detalhe deste item está aberto. */
  selected: boolean;
}

/**
 * Um item do histórico (RF-22): miniatura vertical, nome do arquivo, trecho do texto-base, situação geral com
 * a data agendada ou do primeiro post, data de criação, redes de destino e o resumo das entregas. O cartão
 * inteiro abre o detalhe; "Reutilizar" (RF-25) leva direto a Publicar com o vídeo e o texto preenchidos.
 */
export function LibraryItem({ publication, now, detailSearch, selected }: LibraryItemProps) {
  const titleId = useId();
  const reuseReasonId = useId();
  const name = publication.media.originalName;
  const purged = isMediaPurged(publication.media);
  const networks = [...new Set(publication.destinations.map((destination) => DESTINATION_NETWORK[destination]))];
  const destinations = publication.destinations.map((destination) => DESTINATION_LABELS[destination]);

  return (
    <Card
      as="article"
      aria-labelledby={titleId}
      data-publication={publication.id}
      data-selected={selected || undefined}
      className={cn(
        'relative flex h-full min-w-0 items-start gap-4 transition-shadow duration-(--duration-fast) hover:shadow-float',
        selected && 'shadow-float',
      )}
    >
      <PublicationThumb media={publication.media} className="w-20 sm:w-24" />
      <div className="flex min-w-0 flex-1 flex-col self-stretch">
        <h2 id={titleId} className="card-label break-words font-semibold text-fg">
          {/* O link estica até as bordas do cartão: tocar em qualquer ponto abre o detalhe. */}
          <Link
            to={{ search: detailSearch }}
            state={{ fromLibrary: true }}
            preventScrollReset
            data-part="open"
            aria-current={selected ? 'true' : undefined}
            className={cn(
              "after:absolute after:inset-0 after:rounded-card after:content-['']",
              'focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus',
            )}
          >
            {name}
          </Link>
        </h2>
        <p data-part="excerpt" className="body-text mt-1 line-clamp-2 break-words text-fg-muted">
          {excerptOf(publication.baseText)}
        </p>
        <PublicationSituation publication={publication} now={now} size="sm" className="mt-2.5" />
        {hasOwnMoment(publication) ? (
          <p data-part="created" className="micro-meta mt-1 text-fg-muted">
            Criada em {formatDateTime(publication.createdAt)}
          </p>
        ) : null}
        <div data-part="destinations" className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span aria-hidden="true" className="flex items-center gap-1">
            {networks.map((network) => (
              <NetworkBadge key={network} network={network} size="sm" />
            ))}
          </span>
          <span className="micro-meta min-w-0 break-words text-fg-muted">
            <span className="sr-only">Destinos: </span>
            {destinations.join(' · ')}
          </span>
        </div>
        <TargetCountsSummary counts={publication.counts} label={`Entregas de ${name}`} className="mt-2" />
        <div className="mt-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1 pt-3">
          {purged ? (
            <>
              {/* Arquivo removido para liberar espaço (decisão P6): o histórico continua, reutilizar não. */}
              <p id={reuseReasonId} data-part="media-purged" className="micro-meta min-w-0 flex-1 text-fg-muted">
                {MEDIA_PURGED_REUSE_REASON}
              </p>
              <Button
                size="sm"
                variant="secondary"
                leftIcon={<Repeat2 />}
                disabled
                aria-label={`Reutilizar ${name} em nova publicação`}
                aria-describedby={reuseReasonId}
                className="relative z-10 bg-card"
              >
                Reutilizar
              </Button>
            </>
          ) : (
            /* Acima da área do link do cartão. */
            <Button asChild size="sm" variant="secondary" leftIcon={<Repeat2 />} className="relative z-10 bg-card">
              <Link to={publishReusePath(publication.id)} aria-label={`Reutilizar ${name} em nova publicação`}>
                Reutilizar
              </Link>
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
