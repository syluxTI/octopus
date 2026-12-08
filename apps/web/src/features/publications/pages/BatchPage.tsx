import { Plus, RotateCcw, SearchX } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { PATHS } from '@/app/paths';
import {
  Button,
  Card,
  EmptyState,
  InlineAlert,
  notify,
  PillSelector,
  pluralize,
  Skeleton,
  type PillOption,
} from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';
import { useRealtimeStatus } from '@/lib/use-realtime';
import { describeRetryRefusals, type ActionNotice } from '../action-errors';
import { ActionNoticeAlert } from '../components/ActionNoticeAlert';
import { PublicationCard } from '../components/PublicationCard';
import { TargetCountsSummary } from '../components/TargetCountsSummary';
import { usePublicationBatch, useRetryFailedMany } from '../queries';
import { countOf, filterLabel, MAIN_GROUPS, matchesFilter, sumCounts, type TargetFilter } from '../tracking';

const INTRO = 'Veja, perfil por perfil, o que está na fila, o que já foi publicado e o que deu erro.';

const EMPTY_FILTER_TEXT: Record<Exclude<TargetFilter, 'ALL'>, string> = {
  QUEUE: 'Nenhuma entrega na fila neste lote.',
  PUBLISHED: 'Nenhuma entrega publicada ainda neste lote.',
  ERROR: 'Nenhuma entrega com erro neste lote.',
  OTHER: 'Nenhuma entrega cancelada ou não enviada neste lote.',
};

function LoadingBatch() {
  return (
    <div aria-busy="true" className="flex flex-col gap-cards">
      <span role="status" className="sr-only">
        Carregando o lote
      </span>
      <Card>
        <div className="grid grid-cols-3 gap-6">
          {[0, 1, 2].map((stat) => (
            <div key={stat}>
              <Skeleton className="h-8 w-14" />
              <Skeleton className="mt-2 h-3 w-20" />
            </div>
          ))}
        </div>
        <Skeleton className="mt-5 h-1.5" />
      </Card>
      <Card>
        <div className="flex items-start gap-4">
          <Skeleton shape="block" className="aspect-[9/16] h-auto w-16 rounded-tick sm:w-20" />
          <div className="min-w-0 flex-1">
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="mt-2 h-3.5 w-3/4" />
            <Skeleton className="mt-3 h-5.5 w-28" />
          </div>
        </div>
        <div className="mt-6 flex flex-col gap-4">
          {[0, 1, 2, 3].map((row) => (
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
      </Card>
    </div>
  );
}

/**
 * /publicar/lote/:batchId — acompanhamento de um lote recém-enviado (RF-14): totais nos três grupos, um cartão
 * por vídeo com as entregas de cada perfil, link do post (RF-23) e reenvio só do que falhou (RF-15). Atualiza
 * pelos eventos do tempo real e, enquanto houver entrega em aberto, por uma releitura de segurança.
 */
export default function BatchPage() {
  const { batchId } = useParams();
  const batch = usePublicationBatch(batchId);
  const retryMany = useRetryFailedMany();
  const live = useRealtimeStatus() === 'open';
  const [filter, setFilter] = useState<TargetFilter>('ALL');
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  const publications = useMemo(() => batch.data?.publications ?? [], [batch.data]);
  const totals = useMemo(
    () => sumCounts(publications.map((publication) => publication.counts)),
    [publications],
  );
  const shown = useMemo(
    () =>
      filter === 'ALL'
        ? publications
        : publications.filter((publication) =>
            publication.targets.some((target) => matchesFilter(target, filter)),
          ),
    [publications, filter],
  );

  // Lote de outra área de trabalho também responde 404; um endereço que nem é um id válido, 422.
  const notFound =
    (isApiError(batch.error) &&
      (batch.error.code === 'NOT_FOUND' || batch.error.code === 'VALIDATION_ERROR')) ||
    (batch.data !== undefined && publications.length === 0);
  const hasFailures = totals.failed > 0;

  const retryAll = () => {
    if (retryMany.isPending) return;
    const withFailures = publications.filter((publication) => publication.counts.failed > 0);
    if (withFailures.length === 0) return;
    setNotice(null);
    retryMany.mutate(withFailures, {
      onSuccess: ({ requeued, refused }) => {
        if (requeued > 0) {
          notify.success(
            'Falhas reenviadas',
            requeued === 1 ? '1 entrega voltou para a fila.' : `${requeued} entregas voltaram para a fila.`,
          );
        }
        setNotice(describeRetryRefusals(refused, requeued));
      },
    });
  };

  const filterOptions: PillOption<TargetFilter>[] = (
    ['ALL', ...MAIN_GROUPS, ...(totals.other > 0 || filter === 'OTHER' ? (['OTHER'] as const) : [])] as const
  ).map((value) => ({ value, label: `${filterLabel(value)} (${countOf(totals, value)})` }));

  const newPublication = (
    <Button asChild variant={hasFailures ? 'secondary' : 'primary'} leftIcon={<Plus />}>
      <Link to={PATHS.publish}>Nova publicação</Link>
    </Button>
  );

  let content: ReactNode;
  if (notFound) {
    content = (
      <Card>
        <EmptyState
          icon={<SearchX />}
          title="Lote não encontrado"
          description="Este lote de publicações não existe ou pertence a outra área de trabalho. As publicações já enviadas continuam na Biblioteca."
          action={
            <>
              <Button asChild variant="primary">
                <Link to={PATHS.publish}>Nova publicação</Link>
              </Button>
              <Button asChild variant="secondary">
                <Link to={PATHS.library}>Ir para a Biblioteca</Link>
              </Button>
            </>
          }
        />
      </Card>
    );
  } else if (!batch.data) {
    content = batch.isError ? (
      <Card>
        <InlineAlert title="Não foi possível carregar o lote">
          {errorMessage(batch.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void batch.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      </Card>
    ) : (
      <LoadingBatch />
    );
  } else {
    content = (
      <>
        <Card as="section" aria-label="Resumo do lote" className="flex flex-col gap-4">
          <TargetCountsSummary variant="stats" counts={totals} label="Entregas do lote" />
          {totals.queue > 0 ? (
            <p data-part="live" className="micro-meta -mt-2 text-fg-secondary">
              {live
                ? 'Esta página se atualiza sozinha, ao vivo.'
                : 'Esta página se atualiza sozinha a cada poucos segundos.'}
            </p>
          ) : null}
          <PillSelector
            label="Filtrar entregas do lote"
            value={filter}
            onValueChange={setFilter}
            options={filterOptions}
            scrollable
          />
        </Card>

        {batch.isError ? (
          <InlineAlert tone="info" title="Não foi possível atualizar agora">
            {errorMessage(batch.error)} A página mostra a última leitura.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void batch.refetch()}>
              Atualizar agora
            </button>
          </InlineAlert>
        ) : null}

        {notice ? <ActionNoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}

        {shown.length === 0 && filter !== 'ALL' ? (
          <Card>
            <p className="body-text text-fg-muted">{EMPTY_FILTER_TEXT[filter]}</p>
          </Card>
        ) : (
          shown.map((publication) => (
            <PublicationCard
              key={publication.id}
              publication={publication}
              position={publications.indexOf(publication) + 1}
              total={publications.length}
              now={batch.dataUpdatedAt}
              filter={filter}
              hideRetryFailed={publications.length === 1}
            />
          ))
        )}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-cards">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="page-title text-fg">Acompanhar publicação</h1>
          <p className="body-text mt-1 max-w-prose-box text-fg-muted">
            {batch.data && !notFound
              ? `${pluralize(publications.length, 'vídeo', 'vídeos')} · ${pluralize(totals.total, 'entrega', 'entregas')}. ${INTRO}`
              : INTRO}
          </p>
        </div>
        {batch.data && !notFound ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={hasFailures ? 'primary' : 'secondary'}
              leftIcon={<RotateCcw />}
              disabled={!hasFailures}
              loading={retryMany.isPending}
              onClick={retryAll}
            >
              Reenviar falhas
            </Button>
            {newPublication}
          </div>
        ) : null}
      </div>
      {content}
    </div>
  );
}
