import { NETWORK_LABELS, NETWORKS, type Block, type Connection } from '@octopus/shared';
import { Link2, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PATHS } from '@/app/paths';
import { Button, Card, ConfirmDialog, EmptyState, InlineAlert, notify, pluralize, Skeleton } from '@/design-system';
import { useSession } from '@/features/auth/session';
import { errorMessage } from '@/lib/api';
import { useAppConfig } from '@/lib/use-app-config';
import { BlockCard } from '../components/BlockCard';
import { BlockNameDialog, type BlockNameTarget } from '../components/BlockNameDialog';
import { ConnectionsSummary } from '../components/ConnectionsSummary';
import { FacebookPagesDialog, type FacebookPagesTarget } from '../components/FacebookPagesDialog';
import { blockDomId, connectionOf } from '../connection-view';
import {
  oauthErrorNotice,
  oauthSuccessNotice,
  parseOAuthReturn,
  withoutOAuthReturn,
  type OAuthReturn,
} from '../oauth-return';
import { useBlocks, useDeleteBlock, useDisconnectConnection } from '../queries';

/** Um diálogo por vez. Os de confirmação guardam o bloco/conta como estavam ao abrir (o texto não muda no meio). */
type PageDialog =
  | { kind: 'name'; target: BlockNameTarget }
  | { kind: 'delete-block'; block: Block }
  | { kind: 'disconnect'; block: Block; connection: Connection }
  | { kind: 'pages'; target: FacebookPagesTarget };

function LoadingBlocks() {
  return (
    <div aria-busy="true" className="grid gap-cards lg:grid-cols-2">
      <span role="status" className="sr-only">
        Carregando as conexões
      </span>
      {[0, 1].map((card) => (
        <Card key={card}>
          <Skeleton className="h-6 w-40" />
          <Skeleton className="mt-2 h-3.5 w-56" />
          <div className="mt-6 flex flex-col gap-5">
            {NETWORKS.map((network) => (
              <div key={network} className="flex items-center gap-3">
                <Skeleton shape="circle" />
                <div className="min-w-0 flex-1">
                  <Skeleton className="w-28" />
                  <Skeleton className="mt-1.5 h-3 w-3/4" />
                </div>
                <Skeleton className="h-pill-sm w-24" />
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}

/**
 * /conexoes — blocos de conexão (RF-16), login oficial das redes (RF-19), fanpages (RF-17, RN-02), situação de
 * cada conexão (RF-20), reconectar e desconectar (RF-21). Tudo vem de contracts/connections.ts.
 */
export default function ConnectionsPage() {
  const blocks = useBlocks();
  const config = useAppConfig();
  const { isAdmin } = useSession();
  const deleteBlock = useDeleteBlock();
  const disconnect = useDisconnectConnection();
  const [searchParams, setSearchParams] = useSearchParams();
  // Retorno do login oficial: lido uma vez, ao abrir a página; a URL é limpa em seguida.
  const [oauthReturn, setOauthReturn] = useState<OAuthReturn | null>(() => parseOAuthReturn(searchParams));
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const items = useMemo(
    () => [...(blocks.data?.items ?? [])].sort((a, b) => a.position - b.position),
    [blocks.data],
  );
  const ready = blocks.data !== undefined && !config.isPending;
  const networksConfigured = config.data?.networksConfigured ?? null;

  // ── Retorno do login oficial ───────────────────────────────────────────────
  const returnBlock = oauthReturn?.blockId ? items.find((block) => block.id === oauthReturn.blockId) : undefined;
  // Facebook conectado com sucesso: o próximo passo é escolher as fanpages, então o diálogo abre sozinho.
  const facebookAfterLogin =
    oauthReturn?.ok && oauthReturn.network === 'FACEBOOK' && returnBlock ? connectionOf(returnBlock, 'FACEBOOK') : undefined;
  const autoPagesTarget: FacebookPagesTarget | null =
    ready && returnBlock && facebookAfterLogin ? { block: returnBlock, connection: facebookAfterLogin } : null;
  const opensPagesAfterLogin = autoPagesTarget !== null;

  const announced = useRef(false);
  useEffect(() => {
    if (!oauthReturn || announced.current) return;
    announced.current = true;
    if (oauthReturn.ok) {
      const notice = oauthSuccessNotice(oauthReturn.network);
      notify.success(notice.title, notice.message);
    }
    // Sem novo item no histórico: voltar no navegador não repete o aviso.
    setSearchParams((current) => withoutOAuthReturn(current), { replace: true });
  }, [oauthReturn, setSearchParams]);

  const returnBlockId = oauthReturn?.blockId ?? null;
  const broughtIntoView = useRef(false);
  useEffect(() => {
    if (!ready || !returnBlockId || broughtIntoView.current) return;
    const card = document.getElementById(blockDomId(returnBlockId));
    if (!card) return;
    broughtIntoView.current = true;
    card.scrollIntoView({ block: 'center' });
    // Com o diálogo de fanpages abrindo, o foco é dele.
    if (!opensPagesAfterLogin) card.focus({ preventScroll: true });
  }, [ready, returnBlockId, opensPagesAfterLogin]);

  // ── Diálogos ───────────────────────────────────────────────────────────────
  const openDialog = (next: PageDialog) => {
    setActionError(undefined);
    setDialog(next);
  };
  const closeDialog = () => setDialog(null);

  const pagesTarget = dialog?.kind === 'pages' ? dialog.target : dialog === null ? autoPagesTarget : null;
  const closePages = () => {
    closeDialog();
    if (oauthReturn?.ok) setOauthReturn(null);
  };

  const confirmDeleteBlock = () => {
    if (dialog?.kind !== 'delete-block' || deleteBlock.isPending) return;
    const { block } = dialog;
    setActionError(undefined);
    deleteBlock.mutate(block.id, {
      onSuccess: () => {
        notify.success('Bloco apagado', block.name);
        closeDialog();
      },
      onError: (error) => setActionError(errorMessage(error)),
    });
  };

  const confirmDisconnect = () => {
    if (dialog?.kind !== 'disconnect' || disconnect.isPending) return;
    const { block, connection } = dialog;
    setActionError(undefined);
    disconnect.mutate(connection.id, {
      onSuccess: () => {
        notify.success(
          `${NETWORK_LABELS[connection.network]} desconectado`,
          `A conta ${connection.displayName} saiu do bloco ${block.name}.`,
        );
        closeDialog();
      },
      onError: (error) => setActionError(errorMessage(error)),
    });
  };

  const openCreate = () => openDialog({ kind: 'name', target: { mode: 'create' } });
  const deleting = dialog?.kind === 'delete-block' ? dialog.block : null;
  const disconnecting = dialog?.kind === 'disconnect' ? dialog : null;
  const failedLogin =
    oauthReturn && !oauthReturn.ok ? oauthErrorNotice(oauthReturn.code, oauthReturn.network, isAdmin) : null;
  // Rede sem aplicativo: o ADMIN ganha o atalho para cadastrar as chaves.
  const canFixInIntegrations = isAdmin && oauthReturn?.ok === false && oauthReturn.code === 'PROVIDER_NOT_CONFIGURED';
  const isEmpty = ready && items.length === 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="page-title text-fg">Conexões</h1>
          <p className="body-text mt-1 max-w-prose-box text-fg-muted">
            Organize as contas em blocos e conecte cada rede pelo login oficial dela. O Octopus nunca vê nem guarda a
            sua senha.
          </p>
        </div>
        {isEmpty ? null : (
          <Button variant="primary" leftIcon={<Plus />} onClick={openCreate}>
            Novo bloco
          </Button>
        )}
      </div>

      {failedLogin ? (
        <InlineAlert title={returnBlock ? `${failedLogin.title} ao bloco ${returnBlock.name}` : failedLogin.title}>
          {failedLogin.message}{' '}
          {canFixInIntegrations ? (
            <>
              <Link to={PATHS.settingsIntegrations} className="font-semibold underline">
                Abrir Integrações
              </Link>{' '}
            </>
          ) : null}
          <button type="button" className="font-semibold underline" onClick={() => setOauthReturn(null)}>
            Fechar aviso
          </button>
        </InlineAlert>
      ) : null}

      {config.data?.simulation ? (
        <InlineAlert tone="info" title="Modo de simulação">
          O login das redes é imitado pelo servidor: as contas conectadas aqui são fictícias e nada é publicado de
          verdade.
        </InlineAlert>
      ) : null}

      {!blocks.data && blocks.isError ? (
        <Card>
          <InlineAlert title="Não foi possível carregar as conexões">
            {errorMessage(blocks.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void blocks.refetch()}>
              Tentar de novo
            </button>
          </InlineAlert>
        </Card>
      ) : !blocks.data || !ready ? (
        <LoadingBlocks />
      ) : isEmpty ? (
        <Card>
          <EmptyState
            icon={<Link2 />}
            title="Nenhum bloco de conexão ainda"
            description="Um bloco reúne uma conta de cada rede: Facebook (com até 5 fanpages), Instagram, TikTok e YouTube. Crie o primeiro para começar a conectar."
            action={
              <Button variant="primary" leftIcon={<Plus />} onClick={openCreate}>
                Criar o primeiro bloco
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <ConnectionsSummary totals={blocks.data.totals} />
          <div className="grid items-start gap-cards lg:grid-cols-2">
            {items.map((block) => (
              <BlockCard
                key={block.id}
                block={block}
                networksConfigured={networksConfigured}
                now={blocks.dataUpdatedAt}
                onRename={(target) => openDialog({ kind: 'name', target: { mode: 'rename', block: target } })}
                onDelete={(target) => openDialog({ kind: 'delete-block', block: target })}
                onChoosePages={(target, connection) => openDialog({ kind: 'pages', target: { block: target, connection } })}
                onDisconnect={(target, connection) => openDialog({ kind: 'disconnect', block: target, connection })}
              />
            ))}
          </div>
        </>
      )}

      <BlockNameDialog target={dialog?.kind === 'name' ? dialog.target : null} onClose={closeDialog} />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => (next ? undefined : closeDialog())}
        title={`Apagar o bloco ${deleting?.name ?? ''}?`}
        description={
          <>
            <p>
              As contas conectadas neste bloco são desconectadas e os perfis dele saem da seleção de destinos. O
              histórico de publicações e as métricas são preservados.
            </p>
            {deleting && deleting.connections.length > 0 ? (
              <p className="mt-2">
                Este bloco tem {pluralize(deleting.connections.length, 'conta conectada', 'contas conectadas')}.
              </p>
            ) : null}
          </>
        }
        confirmLabel="Apagar bloco"
        tone="danger"
        loading={deleteBlock.isPending}
        error={actionError}
        onConfirm={confirmDeleteBlock}
      />

      <ConfirmDialog
        open={disconnecting !== null}
        onOpenChange={(next) => (next ? undefined : closeDialog())}
        title={disconnecting ? `Desconectar o ${NETWORK_LABELS[disconnecting.connection.network]}?` : ''}
        description={
          disconnecting
            ? `A conta ${disconnecting.connection.displayName} sai do bloco ${disconnecting.block.name}: o Octopus apaga o acesso guardado e os perfis dela deixam de aparecer na seleção de destinos. O histórico de publicações e as métricas são preservados; se você conectar a mesma conta de novo, os perfis voltam.`
            : ''
        }
        confirmLabel="Desconectar"
        tone="danger"
        loading={disconnect.isPending}
        error={actionError}
        onConfirm={confirmDisconnect}
      />

      <FacebookPagesDialog target={pagesTarget} onClose={closePages} />
    </div>
  );
}
