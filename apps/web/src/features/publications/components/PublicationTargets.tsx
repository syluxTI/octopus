import { appDay, type PublicationDetail, type PublicationTarget } from '@octopus/shared';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { Button, cn, ConfirmDialog, notify, PillSelector, pluralize, type PillOption } from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';
import { describeActionError, type ActionNotice } from '../action-errors';
import { useCancelPublication, useRetryFailed, useRetryTarget } from '../queries';
import {
  cancelableCount,
  COLLAPSE_ABOVE,
  countOf,
  countsText,
  countTargets,
  filterLabel,
  groupByBlock,
  MAIN_GROUPS,
  matchesFilter,
  type TargetFilter,
  type TargetGroup,
} from '../tracking';
import { ActionNoticeAlert } from './ActionNoticeAlert';
import { TargetRow } from './TargetRow';

export interface PublicationTargetsProps {
  publication: PublicationDetail;
  /** Momento da leitura (ex.: `dataUpdatedAt` da consulta): decide "hoje", "amanhã" e "ontem" em Brasília. */
  now: number;
  /**
   * Filtro controlado por quem usa (a página do lote tem um só para todas as publicações). Sem ele, a lista
   * mostra o próprio seletor: todas, na fila, publicado, com erro.
   */
  filter?: TargetFilter;
  onFilterChange?: (filter: TargetFilter) => void;
  /** Esconde "Reenviar falhas" (quando a página já oferece a mesma ação logo acima). */
  hideRetryFailed?: boolean;
  className?: string;
}

const EMPTY_TEXT: Record<TargetFilter, string> = {
  ALL: 'Esta publicação não tem entregas.',
  QUEUE: 'Nenhuma entrega na fila.',
  PUBLISHED: 'Nenhuma entrega publicada ainda.',
  ERROR: 'Nenhuma entrega com erro.',
  OTHER: 'Nenhuma entrega cancelada ou não enviada.',
};

interface GroupSectionProps {
  group: TargetGroup;
  /** Entregas do bloco que passam no filtro. */
  matching: PublicationTarget[];
  open: boolean;
  onToggle: (key: string, open: boolean) => void;
  children: (rows: PublicationTarget[]) => ReactNode;
}

/**
 * Um bloco de conexão dentro da lista. Recolhido, mostra só as entregas com erro (o motivo fica sempre à vista);
 * aberto, todas as que passam no filtro.
 */
function GroupSection({ group, matching, open, onToggle, children }: GroupSectionProps) {
  const titleId = useId();
  const listId = useId();
  const failed = matching.filter((target) => target.status === 'FAILED');
  const collapsible = matching.length > failed.length;
  const rows = open ? matching : failed;
  const summary = [pluralize(matching.length, 'entrega', 'entregas'), countsText(countTargets(matching))]
    .filter(Boolean)
    .join(' · ');

  return (
    <section aria-labelledby={titleId} data-block={group.key} data-open={collapsible ? open : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-inner bg-canvas px-3.5 py-2">
        <h3 id={titleId} className="card-label min-w-0 text-fg">
          {collapsible ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => onToggle(group.key, !open)}
              className="touch-target -my-1 inline-flex min-w-0 items-center gap-1.5 py-1 text-left"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-4 shrink-0 stroke-[1.75] transition-transform duration-(--duration-fast)',
                  open && 'rotate-90',
                )}
              />
              <span className="break-words">{group.name}</span>
            </button>
          ) : (
            <span className="break-words">{group.name}</span>
          )}
        </h3>
        <p className="micro-meta text-fg-muted">{summary}</p>
      </div>
      <ul id={listId} aria-label={`Entregas do bloco ${group.name}`} className="list-none px-1 empty:hidden">
        {children(rows)}
      </ul>
    </section>
  );
}

/**
 * Lista das entregas de UMA publicação (RF-14), com as ações: reenviar falhas e reenviar uma entrega (RF-15) e
 * cancelar o que ainda não saiu. As entregas ficam por bloco de conexão; em publicações grandes os blocos
 * começam recolhidos, mostrando só o que deu erro. Pensada para a página do lote e para a Biblioteca.
 */
export function PublicationTargets({
  publication,
  now,
  filter,
  onFilterChange,
  hideRetryFailed = false,
  className,
}: PublicationTargetsProps) {
  const retryFailed = useRetryFailed();
  const retryTarget = useRetryTarget();
  const cancel = useCancelPublication();

  const [ownFilter, setOwnFilter] = useState<TargetFilter>('ALL');
  const activeFilter = filter ?? ownFilter;
  const changeFilter = onFilterChange ?? setOwnFilter;

  // Publicação pequena: tudo aberto. Grande: blocos recolhidos, e a escolha de quem usa vale por bloco.
  const [defaultOpen, setDefaultOpen] = useState(() => publication.targets.length <= COLLAPSE_ABOVE);
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<ActionNotice | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | undefined>(undefined);

  const { counts, mode, targets } = publication;
  const publicationId = publication.id;
  const name = publication.media.originalName;
  const today = appDay(now);
  // Legenda sugerida do TikTok: a entrega que ficou como rascunho oferece copiá-la (D15).
  const tiktokCaption = publication.texts.find((text) => text.destination === 'TIKTOK_VIDEO')?.body.trim() || null;
  const groups = useMemo(() => groupByBlock(targets), [targets]);
  const visible = useMemo(
    () =>
      groups.flatMap((group) => {
        const matching = group.targets.filter((target) => matchesFilter(target, activeFilter));
        return matching.length > 0 ? [{ group, matching }] : [];
      }),
    [groups, activeFilter],
  );

  const failed = counts.failed;
  const cancelable = cancelableCount(publication);
  const publishing = targets.filter((target) => target.status === 'PUBLISHING').length;
  const busy = retryFailed.isPending || retryTarget.isPending || cancel.isPending;
  const retryingId = retryTarget.isPending ? retryTarget.variables.targetId : null;

  const isOpen = (key: string): boolean => openOverrides[key] ?? defaultOpen;
  const toggleGroup = useCallback(
    (key: string, open: boolean) => setOpenOverrides((current) => ({ ...current, [key]: open })),
    [],
  );
  const collapsibleGroups = visible.filter(({ matching }) =>
    matching.some((target) => target.status !== 'FAILED'),
  );
  const allOpen = collapsibleGroups.every(({ group }) => isOpen(group.key));
  const toggleAll = () => {
    setDefaultOpen(!allOpen);
    setOpenOverrides({});
  };

  const filterOptions: PillOption<TargetFilter>[] = (
    [
      'ALL',
      ...MAIN_GROUPS,
      ...(counts.other > 0 || activeFilter === 'OTHER' ? (['OTHER'] as const) : []),
    ] as const
  ).map((value) => ({ value, label: `${filterLabel(value)} (${countOf(counts, value)})` }));

  const retryAllFailed = () => {
    if (busy) return;
    setNotice(null);
    const requeued = failed;
    retryFailed.mutate(publicationId, {
      onSuccess: () =>
        notify.success(
          'Falhas reenviadas',
          requeued === 1 ? '1 entrega voltou para a fila.' : `${requeued} entregas voltaram para a fila.`,
        ),
      onError: (error) => setNotice(describeActionError(error, 'retry-failed', targets)),
    });
  };

  const { mutate: mutateRetryTarget } = retryTarget;
  const retryOne = useCallback(
    (target: PublicationTarget) => {
      setNotice(null);
      mutateRetryTarget(
        { publicationId, targetId: target.id },
        {
          onSuccess: () => notify.success('Entrega reenviada', `${target.profile.name} voltou para a fila.`),
          onError: (error) => setNotice(describeActionError(error, 'retry-target', [target])),
        },
      );
    },
    [mutateRetryTarget, publicationId],
  );

  const askCancel = () => {
    setCancelError(undefined);
    setCancelOpen(true);
  };
  const confirmCancel = () => {
    if (cancel.isPending) return;
    // Tudo saiu enquanto o diálogo estava aberto: não há o que pedir à API.
    if (cancelable === 0) {
      setCancelOpen(false);
      return;
    }
    setCancelError(undefined);
    setNotice(null);
    const canceled = cancelable;
    cancel.mutate(publicationId, {
      onSuccess: () => {
        notify.success(
          'Entregas canceladas',
          canceled === 1
            ? '1 entrega não será mais enviada.'
            : `${canceled} entregas não serão mais enviadas.`,
        );
        setCancelOpen(false);
      },
      onError: (error) => {
        // A situação mudou (nada mais a cancelar): o diálogo perdeu o sentido; o aviso fica na lista.
        if (isApiError(error) && error.code === 'PUBLICATION_INVALID_STATE') {
          setCancelOpen(false);
          setNotice(describeActionError(error, 'cancel', targets));
        } else {
          setCancelError(errorMessage(error));
        }
      },
    });
  };

  return (
    <div data-publication-targets={publicationId} className={cn('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {filter === undefined ? (
          <PillSelector
            label={`Filtrar as entregas de ${name}`}
            value={activeFilter}
            onValueChange={changeFilter}
            options={filterOptions}
            size="xs"
            scrollable
          />
        ) : (
          <span />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {collapsibleGroups.length > 1 ? (
            <Button size="sm" variant="ghost" onClick={toggleAll}>
              {allOpen ? 'Recolher blocos' : 'Expandir blocos'}
            </Button>
          ) : null}
          {hideRetryFailed ? null : (
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<RotateCcw />}
              aria-label={`Reenviar falhas de ${name}`}
              disabled={failed === 0 || (busy && !retryFailed.isPending)}
              loading={retryFailed.isPending}
              onClick={retryAllFailed}
            >
              Reenviar falhas
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Cancelar o que ainda não saiu de ${name}`}
            disabled={cancelable === 0 || busy}
            onClick={askCancel}
          >
            Cancelar o que não saiu
          </Button>
        </div>
      </div>

      {notice ? <ActionNoticeAlert notice={notice} onDismiss={() => setNotice(null)} /> : null}

      {visible.length === 0 ? (
        <p className="body-text py-2 text-fg-muted">{EMPTY_TEXT[activeFilter]}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {visible.map(({ group, matching }) => (
            <GroupSection
              key={group.key}
              group={group}
              matching={matching}
              open={isOpen(group.key)}
              onToggle={toggleGroup}
            >
              {(rows) =>
                rows.map((target) => (
                  <TargetRow
                    key={target.id}
                    target={target}
                    mode={mode}
                    today={today}
                    retrying={retryingId === target.id}
                    busy={busy}
                    onRetry={retryOne}
                    tiktokCaption={tiktokCaption}
                    staggerMinutes={publication.staggerMinutes ?? 0}
                  />
                ))
              }
            </GroupSection>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancelar o que ainda não saiu?"
        description={
          cancelable === 0 ? (
            <p>Não há mais entregas para cancelar: tudo já saiu.</p>
          ) : (
            <>
              <p>
                {cancelable === 1
                  ? '1 entrega que ainda não saiu será cancelada.'
                  : `${cancelable} entregas que ainda não saíram serão canceladas.`}{' '}
                O que já foi publicado continua no ar.
              </p>
              {publishing > 0 ? (
                <p className="mt-2">
                  {publishing === 1
                    ? '1 entrega já está sendo publicada e não pode mais ser cancelada.'
                    : `${publishing} entregas já estão sendo publicadas e não podem mais ser canceladas.`}
                </p>
              ) : null}
            </>
          )
        }
        confirmLabel={
          cancelable === 0 ? 'Fechar' : `Cancelar ${pluralize(cancelable, 'entrega', 'entregas')}`
        }
        cancelLabel="Voltar"
        tone={cancelable === 0 ? 'default' : 'danger'}
        loading={cancel.isPending}
        error={cancelError}
        onConfirm={confirmCancel}
      />
    </div>
  );
}
