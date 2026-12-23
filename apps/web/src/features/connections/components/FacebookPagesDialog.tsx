import type { Block, Connection, FacebookPageOption } from '@octopus/shared';
import { Flag } from 'lucide-react';
import { useState } from 'react';
import {
  Avatar,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  InlineAlert,
  notify,
  pluralize,
  Skeleton,
} from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';
import {
  blockedReason,
  describeConflicts,
  initialSelection,
  limitFromError,
  parseConflictingPages,
  sameSelection,
  type PageBlockedReason,
} from '../facebook-pages';
import { goToOfficialLogin, INVALID_LOGIN_ADDRESS_MESSAGE, useLeavingForLogin } from '../official-login';
import { useFacebookPages, useReconnectConnection, useSelectFacebookPages } from '../queries';

export interface FacebookPagesTarget {
  block: Block;
  connection: Connection;
}

type SaveError =
  | { kind: 'conflict'; names: string[]; message: string }
  | { kind: 'expired' }
  | { kind: 'other'; message: string };

/**
 * O acesso da CONTA do Facebook venceu (CONNECTION_EXPIRED nas rotas de fanpages): as fanpages já escolhidas
 * continuam publicando com o token de cada uma, mas para alterar a lista é preciso reconectar.
 */
function ExpiredNotice({ connectionId }: { connectionId: string }) {
  const reconnect = useReconnectConnection();
  const [leaving, markLeaving] = useLeavingForLogin();
  const start = () => {
    if (reconnect.isPending || leaving) return;
    const failed = 'Não foi possível abrir o login do Facebook';
    reconnect.mutate(connectionId, {
      onSuccess: ({ authorizeUrl }) => {
        if (goToOfficialLogin(authorizeUrl)) markLeaving();
        else notify.error(failed, INVALID_LOGIN_ADDRESS_MESSAGE);
      },
      onError: (error) => notify.error(failed, errorMessage(error)),
    });
  };
  return (
    <InlineAlert title="Reconecte o Facebook para alterar as fanpages">
      <p>
        O acesso da conta do Facebook venceu, e sem ele não dá para listar nem trocar as fanpages. As fanpages já
        escolhidas continuam publicando.
      </p>
      <Button size="sm" variant="primary" className="mt-3" loading={reconnect.isPending || leaving} onClick={start}>
        Reconectar o Facebook
      </Button>
    </InlineAlert>
  );
}

function pageDescription(page: FacebookPageOption, reason: PageBlockedReason | null, max: number): string | undefined {
  const notes: string[] = [];
  if (page.category) notes.push(page.category);
  if (reason === 'OTHER_BLOCK' && page.inOtherBlock) {
    notes.push(`Já está no bloco ${page.inOtherBlock.name}: uma fanpage pertence a um único bloco.`);
  } else if (reason === 'NO_PERMISSION' || (reason === null && !page.canPublish)) {
    notes.push('Sem permissão para publicar: a conta precisa poder criar conteúdo nesta Página (peça a um administrador dela).');
  } else if (reason === 'LIMIT') {
    notes.push(`Limite de ${max} fanpages atingido.`);
  }
  return notes.length > 0 ? notes.join(' · ') : undefined;
}

function OpenFacebookPagesDialog({ target, onClose }: { target: FacebookPagesTarget; onClose: () => void }) {
  const { block, connection } = target;
  const pages = useFacebookPages(connection.id);
  const save = useSelectFacebookPages();
  // null = a pessoa ainda não mexeu: vale o que a API diz que está escolhido.
  const [selection, setSelection] = useState<string[] | null>(null);
  const [saveError, setSaveError] = useState<SaveError | null>(null);

  const items = pages.data?.items ?? [];
  const max = pages.data?.max ?? 0;
  const saved = initialSelection(items);
  const selected = selection ?? saved;
  const limitReached = selected.length >= max;
  const expired =
    saveError?.kind === 'expired' || (pages.isError && isApiError(pages.error) && pages.error.code === 'CONNECTION_EXPIRED');

  const toggle = (externalId: string, checked: boolean) => {
    if (save.isPending) return;
    if (checked && (limitReached || selected.includes(externalId))) return;
    setSelection(checked ? [...selected, externalId] : selected.filter((id) => id !== externalId));
  };

  const submit = () => {
    if (save.isPending || !pages.data) return;
    if (sameSelection(selected, saved)) {
      onClose();
      return;
    }
    setSaveError(null);
    // Na ordem em que o Facebook lista as Páginas.
    const pageIds = items.map((page) => page.externalId).filter((id) => selected.includes(id));
    save.mutate(
      { connectionId: connection.id, pageIds },
      {
        onSuccess: () => {
          notify.success(
            'Fanpages salvas',
            pageIds.length === 0
              ? `Nenhuma fanpage no bloco ${block.name}.`
              : `${pluralize(pageIds.length, 'fanpage', 'fanpages')} no bloco ${block.name}.`,
          );
          onClose();
        },
        onError: (error) => {
          if (isApiError(error) && error.code === 'PAGE_IN_ANOTHER_BLOCK') {
            const conflicts = parseConflictingPages(error.meta);
            const taken = new Set(conflicts.map((conflict) => conflict.externalId));
            setSaveError({ kind: 'conflict', names: describeConflicts(conflicts), message: error.message });
            // As fanpages em conflito saem da escolha e a lista é relida (agora elas vêm com o bloco dono).
            setSelection(selected.filter((id) => !taken.has(id)));
            void pages.refetch();
            return;
          }
          if (isApiError(error) && error.code === 'CONNECTION_EXPIRED') {
            setSaveError({ kind: 'expired' });
            return;
          }
          if (isApiError(error) && error.code === 'TOO_MANY_PAGES') {
            setSaveError({
              kind: 'other',
              message: `Escolha no máximo ${limitFromError(error.meta, max)} fanpages: desmarque alguma e salve de novo.`,
            });
            return;
          }
          setSaveError({ kind: 'other', message: errorMessage(error) });
        },
      },
    );
  };

  const canSave = pages.isSuccess && !expired;
  return (
    <Dialog
      open
      onOpenChange={(next) => (next || save.isPending ? undefined : onClose())}
      title="Fanpages do Facebook"
      description={`Bloco ${block.name} · conta ${connection.displayName}. Escolha as fanpages que recebem as publicações deste bloco.`}
      footer={
        canSave ? (
          <>
            <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
              Cancelar
            </Button>
            <Button variant="primary" loading={save.isPending} onClick={submit}>
              Salvar fanpages
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            Fechar
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {expired ? <ExpiredNotice connectionId={connection.id} /> : null}

        {saveError?.kind === 'conflict' ? (
          <InlineAlert title="Fanpage em outro bloco">
            {saveError.names.length > 0
              ? `Nada foi salvo: ${saveError.names.join(', ')} já ${saveError.names.length === 1 ? 'pertence' : 'pertencem'} a outro bloco. Cada fanpage fica em um único bloco.`
              : saveError.message}
          </InlineAlert>
        ) : null}
        {saveError?.kind === 'other' ? <InlineAlert>{saveError.message}</InlineAlert> : null}

        {pages.isPending ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            <span className="sr-only" role="status">
              Carregando as fanpages
            </span>
            {[0, 1, 2].map((index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton shape="circle" className="size-5" />
                <Skeleton shape="circle" className="size-pill-xs" />
                <Skeleton className="max-w-56" />
              </div>
            ))}
          </div>
        ) : pages.isError ? (
          expired ? null : (
            <InlineAlert title="Não foi possível carregar as fanpages">
              {errorMessage(pages.error)}{' '}
              <button type="button" className="font-semibold underline" onClick={() => void pages.refetch()}>
                Tentar de novo
              </button>
            </InlineAlert>
          )
        ) : items.length === 0 ? (
          <EmptyState
            as="h3"
            icon={<Flag />}
            title="Nenhuma fanpage encontrada"
            description={`A conta ${connection.displayName} não administra nenhuma Página do Facebook, ou nenhuma foi liberada no login. Reconecte o Facebook e marque as Páginas que o Octopus pode usar.`}
            className="py-6"
          />
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="micro-meta text-fg-muted">
                {limitReached
                  ? 'Limite atingido: desmarque uma fanpage para escolher outra.'
                  : `Escolha até ${max} fanpages. Uma fanpage pertence a um único bloco.`}
              </p>
              <p role="status" className="card-label tabular shrink-0 text-fg">
                <span data-part="counter">
                  {selected.length} de {max}
                </span>
                <span className="sr-only"> fanpages escolhidas</span>
              </p>
            </div>
            <ul aria-label="Fanpages da conta" className="flex list-none flex-col divide-y divide-line">
              {items.map((page) => {
                const checked = selected.includes(page.externalId);
                const reason = blockedReason(page, checked, limitReached);
                return (
                  <li key={page.externalId} data-page={page.externalId} data-blocked={reason ?? undefined} className="py-1">
                    <Checkbox
                      checked={checked}
                      disabled={reason !== null || save.isPending}
                      onCheckedChange={(next) => toggle(page.externalId, next)}
                      label={
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Avatar size="sm" name={page.name} src={page.avatarUrl} decorative />
                          <span className="min-w-0 break-words">{page.name}</span>
                        </span>
                      }
                      description={pageDescription(page, reason, max)}
                    />
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}

export interface FacebookPagesDialogProps {
  /** null = fechado. */
  target: FacebookPagesTarget | null;
  onClose: () => void;
}

/** Diálogo de escolha das fanpages do bloco (RF-17, RN-02): GET e PUT /connections/:id/facebook-pages. */
export function FacebookPagesDialog({ target, onClose }: FacebookPagesDialogProps) {
  return target ? <OpenFacebookPagesDialog key={target.connection.id} target={target} onClose={onClose} /> : null;
}
