import { idSchema, type Destination, type PublicationDetail } from '@octopus/shared';
import { CalendarClock, FileX2, Repeat2, SearchX } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { publishReusePath } from '@/app/paths';
import {
  Button,
  DetailPanel,
  EmptyState,
  formatDateTime,
  InlineAlert,
  PillSelector,
  Skeleton,
} from '@/design-system';
import {
  destinationText,
  isMediaPurged,
  MEDIA_PURGED_MESSAGE,
  MEDIA_PURGED_REUSE_REASON,
  PublicationOptionsNote,
  PublicationSituation,
  PublicationTargets,
  PublicationThumb,
  TargetCountsSummary,
  usePublication,
} from '@/features/publications';
import { errorMessage } from '@/lib/api';
import { canReschedule, isMissingPublication } from '../library-view';
import { RescheduleDialog } from './RescheduleDialog';

export interface LibraryDetailPanelProps {
  /** Publicação do endereço (`?publicacao=`); null = painel fechado. */
  itemId: string | null;
  onClose: () => void;
}

function LoadingDetail() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span role="status" className="sr-only">
        Carregando a publicação
      </span>
      <div className="flex items-start gap-4">
        <Skeleton shape="block" className="aspect-[9/16] h-auto w-32 sm:w-44" />
        <div className="min-w-0 flex-1">
          <Skeleton className="h-5.5 w-28" />
          <Skeleton className="mt-4 h-3.5 w-40 max-w-full" />
          <Skeleton className="mt-2 h-3.5 w-48 max-w-full" />
          <Skeleton className="mt-2 h-3.5 w-32 max-w-full" />
        </div>
      </div>
      <div>
        <Skeleton className="w-24" />
        <Skeleton className="mt-3 h-3.5" />
        <Skeleton className="mt-2 h-3.5 w-3/4" />
      </div>
      <div className="flex flex-col gap-4">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-center gap-3">
            <Skeleton shape="circle" className="size-pill-xs" />
            <div className="min-w-0 flex-1">
              <Skeleton className="w-40 max-w-full" />
              <Skeleton className="mt-1.5 h-3 w-24" />
            </div>
            <Skeleton className="h-5.5 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3">
      <h3 id={titleId} className="card-label font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Texto final de cada rede (RN-03: o que o usuário deixou na tela ao publicar), uma rede por vez. */
function DestinationTexts({ publication }: { publication: PublicationDetail }) {
  const { texts } = publication;
  const [chosen, setChosen] = useState<Destination | null>(null);
  const current = texts.find((text) => text.destination === chosen) ?? texts[0];
  if (!current) return null;
  return (
    <Section title="Texto por rede">
      <PillSelector
        label="Rede do texto"
        value={current.destination}
        onValueChange={setChosen}
        options={texts.map((text) => ({ value: text.destination, label: destinationText(text.destination) }))}
        size="xs"
        scrollable
      />
      <div data-part="destination-text" className="rounded-inner bg-canvas px-4 py-3">
        {current.title ? (
          <p className="card-label break-words font-semibold text-fg">
            <span className="sr-only">Título: </span>
            {current.title}
          </p>
        ) : null}
        <p className="body-text whitespace-pre-wrap break-words text-fg">{current.body}</p>
        {current.aiGenerated ? (
          <p className="micro-meta mt-2 text-fg-muted">
            {current.edited ? 'Adaptado pela IA e editado antes de publicar.' : 'Adaptado pela IA.'}
          </p>
        ) : null}
      </div>
    </Section>
  );
}

interface DetailBodyProps {
  publication: PublicationDetail;
  /** Momento da leitura. */
  now: number;
  /** A última releitura falhou: o painel mostra a leitura anterior. */
  refreshError: unknown;
  onRefresh: () => void;
  notice: string | null;
  onDismissNotice: () => void;
}

/**
 * Prévia do vídeo. Arquivo removido para liberar espaço (decisão P6: `purgedAt`, ou 410 MEDIA_PURGED ao reproduzir):
 * fica a miniatura e, no lugar do player, o aviso.
 */
function MediaPreview({ media }: { media: PublicationDetail['media'] }) {
  // Guardado por vídeo: o player de outra publicação começa do zero.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [goneSrc, setGoneSrc] = useState<string | null>(null);
  const purged = isMediaPurged(media) || goneSrc === media.contentUrl;

  if (purged) {
    return (
      <div data-part="media-purged" className="flex w-32 shrink-0 flex-col gap-2 sm:w-44">
        <PublicationThumb media={media} className="w-full rounded-inner sm:w-full" />
        <p role="note" className="micro-meta flex items-start gap-1.5 text-fg-secondary">
          <FileX2 aria-hidden="true" className="mt-px size-3.5 shrink-0 stroke-[1.75]" />
          <span className="min-w-0">{MEDIA_PURGED_MESSAGE}</span>
        </p>
      </div>
    );
  }

  /** O player não diz por que falhou: pergunta à API se foi 410 MEDIA_PURGED (o aviso do tempo real pode ter se perdido). */
  const onError = () => {
    const src = media.contentUrl;
    if (failedSrc === src) return;
    setFailedSrc(src);
    void fetch(src, { method: 'GET', headers: { Range: 'bytes=0-0' }, credentials: 'include' })
      .then(async (response) => {
        if (response.status !== 410) return;
        const body: unknown = await response.json().catch(() => null);
        const code = body && typeof body === 'object' && 'code' in body ? body.code : undefined;
        if (code === undefined || code === 'MEDIA_PURGED') setGoneSrc(src);
      })
      .catch(() => undefined);
  };

  return (
    <video
      controls
      playsInline
      preload="metadata"
      src={media.contentUrl}
      {...(media.thumbnailUrl ? { poster: media.thumbnailUrl } : {})}
      aria-label={`Prévia de ${media.originalName}`}
      className="aspect-[9/16] w-32 shrink-0 rounded-inner bg-dark object-contain sm:w-44"
      onError={onError}
    />
  );
}

function DetailBody({ publication, now, refreshError, onRefresh, notice, onDismissNotice }: DetailBodyProps) {
  const { media } = publication;
  const name = media.originalName;
  return (
    <div className="flex flex-col gap-6">
      {refreshError ? (
        <InlineAlert tone="info" title="Não foi possível atualizar agora">
          {errorMessage(refreshError)} O painel mostra a última leitura.{' '}
          <button type="button" className="font-semibold underline" onClick={onRefresh}>
            Atualizar agora
          </button>
        </InlineAlert>
      ) : null}
      {notice ? (
        <InlineAlert tone="info" title="A data não foi alterada">
          {notice} O painel já mostra a situação atual.{' '}
          <button type="button" className="font-semibold underline" onClick={onDismissNotice}>
            Fechar aviso
          </button>
        </InlineAlert>
      ) : null}

      <div className="flex items-start gap-4">
        <MediaPreview key={media.id} media={media} />
        <div className="micro-meta min-w-0 flex-1 text-fg-muted">
          <dl data-part="facts" className="grid gap-3">
            <div>
              <dt>Criada em</dt>
              <dd className="body-text break-words text-fg">
                {formatDateTime(publication.createdAt)}
                <span className="text-fg-muted"> · por {publication.createdByName}</span>
              </dd>
            </div>
            {publication.mode === 'SCHEDULED' && publication.scheduledAt ? (
              <div>
                <dt>{publication.status === 'CANCELED' ? 'Estava agendada para' : 'Agendada para'}</dt>
                <dd className="body-text text-fg">{formatDateTime(publication.scheduledAt)}</dd>
              </div>
            ) : null}
            {publication.firstPublishedAt ? (
              <div>
                <dt>Primeiro post</dt>
                <dd className="body-text text-fg">{formatDateTime(publication.firstPublishedAt)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Redes de destino</dt>
              <dd className="body-text break-words text-fg">
                {publication.destinations.map(destinationText).join(', ') || 'Nenhuma'}
              </dd>
            </div>
          </dl>
          <PublicationOptionsNote publication={publication} className="mt-3" />
          <p className="mt-3">Datas e horas no horário de Brasília.</p>
        </div>
      </div>

      <Section title="Texto-base">
        <p data-part="base-text" className="body-text whitespace-pre-wrap break-words text-fg">
          {publication.baseText}
        </p>
      </Section>

      <DestinationTexts publication={publication} />

      <Section title="Entregas por perfil">
        <TargetCountsSummary variant="stats" counts={publication.counts} label={`Entregas de ${name}`} />
        <PublicationTargets publication={publication} now={now} />
      </Section>
    </div>
  );
}

/**
 * Detalhe de uma publicação (RF-23), aberto por cima da lista: prévia do vídeo, texto-base, texto de cada rede
 * e as entregas por perfil com situação, motivo do erro e link do post. Ações: reutilizar (RF-25), reenviar
 * falhas e cancelar o que não saiu (na lista de entregas) e, na agendada, alterar a data e a hora.
 * Atualiza sozinho pelos eventos do tempo real (consulta de `@/features/publications`).
 */
export function LibraryDetailPanel({ itemId, onClose }: LibraryDetailPanelProps) {
  // O que veio no endereço nem é um id: não há o que perguntar à API.
  const validId = itemId !== null && idSchema.safeParse(itemId).success ? itemId : null;
  const detail = usePublication(validId);
  // Guardado por publicação: fechar o painel ou trocar de item nunca deixa o diálogo aberto para outro.
  const [rescheduleFor, setRescheduleFor] = useState<string | null>(null);
  // Aviso da recusa de alterar a data, preso à publicação em que aconteceu.
  const [notice, setNotice] = useState<{ id: string; message: string } | null>(null);
  const reuseReasonId = useId();

  const publication = detail.data && detail.data.id === validId ? detail.data : undefined;
  const missing = itemId !== null && (validId === null || (!publication && isMissingPublication(detail.error)));

  let title = 'Publicação';
  let body: ReactNode;
  if (missing) {
    title = 'Publicação não encontrada';
    body = (
      <EmptyState
        as="h3"
        icon={<SearchX />}
        title="Esta publicação não está mais aqui"
        description="Ela foi removida ou pertence a outra área de trabalho. As demais publicações continuam na Biblioteca."
        action={
          <Button variant="primary" onClick={onClose}>
            Voltar para a Biblioteca
          </Button>
        }
      />
    );
  } else if (!publication) {
    body = detail.isError ? (
      <InlineAlert title="Não foi possível carregar a publicação">
        {errorMessage(detail.error)}{' '}
        <button type="button" className="font-semibold underline" onClick={() => void detail.refetch()}>
          Tentar de novo
        </button>
      </InlineAlert>
    ) : (
      <LoadingDetail />
    );
  } else {
    title = publication.media.originalName;
    body = (
      <DetailBody
        publication={publication}
        now={detail.dataUpdatedAt}
        refreshError={detail.isError ? detail.error : null}
        onRefresh={() => void detail.refetch()}
        notice={notice?.id === publication.id ? notice.message : null}
        onDismissNotice={() => setNotice(null)}
      />
    );
  }

  return (
    <DetailPanel
      open={itemId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      closeLabel="Fechar o detalhe"
      description={
        publication ? <PublicationSituation publication={publication} now={detail.dataUpdatedAt} /> : undefined
      }
      footer={
        publication ? (
          <>
            {canReschedule(publication) ? (
              <Button leftIcon={<CalendarClock />} onClick={() => setRescheduleFor(publication.id)}>
                Alterar data e hora
              </Button>
            ) : null}
            {isMediaPurged(publication.media) ? (
              <div className="flex min-w-0 flex-col items-end gap-1">
                <Button
                  variant="primary"
                  leftIcon={<Repeat2 />}
                  disabled
                  aria-label="Reutilizar em nova publicação"
                  aria-describedby={reuseReasonId}
                >
                  Reutilizar
                </Button>
                <p id={reuseReasonId} className="micro-meta text-right text-fg-muted">
                  {MEDIA_PURGED_REUSE_REASON}
                </p>
              </div>
            ) : (
              <Button asChild variant="primary" leftIcon={<Repeat2 />}>
                <Link to={publishReusePath(publication.id)} aria-label="Reutilizar em nova publicação">
                  Reutilizar
                </Link>
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {body}
      {publication ? (
        <RescheduleDialog
          publication={publication}
          open={rescheduleFor === publication.id}
          onOpenChange={(open) => setRescheduleFor(open ? publication.id : null)}
          onInvalidState={(message) => setNotice({ id: publication.id, message })}
        />
      ) : null}
    </DetailPanel>
  );
}
