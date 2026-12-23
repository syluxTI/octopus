import { NETWORK_LABELS } from '@octopus/shared';
import { MessageCircle, MessageCircleOff, RefreshCw, SearchX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { COMMENT_SETTINGS_PATH, PATHS } from '@/app/paths';
import {
  Button,
  Card,
  cn,
  EmptyState,
  formatRelativeDateTime,
  InlineAlert,
  notify,
  Pagination,
  pluralize,
  Skeleton,
} from '@/design-system';
import { errorMessage } from '@/lib/api';
import { useAppConfig } from '@/lib/use-app-config';
import { describeCommentError } from '../comment-errors';
import {
  COMMENT_BOX_LABELS,
  EMPTY_COMMENT_FILTERS,
  hasNarrowingFilters,
  parseCommentsView,
  withCommentFilters,
  withCommentPage,
  type CommentBox,
  type CommentFilters as Filters,
} from '../comments-url';
import { CommentCard } from '../components/CommentCard';
import { CommentFilters } from '../components/CommentFilters';
import {
  COMMENTS_PAGE_SIZE,
  useCommentList,
  useCommentProfiles,
  useCommentSettings,
  useCommentSummary,
  useSyncComments,
} from '../queries';
import { useSearchText } from '../use-search-text';

const INTRO =
  'Os comentários das suas publicações no Instagram, no Facebook e no YouTube, com uma resposta sugerida. Nada é respondido sem você aprovar.';

const GRID = 'grid gap-cards xl:grid-cols-2';

function LoadingList() {
  return (
    <div aria-busy="true" className={GRID}>
      <span role="status" className="sr-only">
        Carregando os comentários
      </span>
      {[0, 1, 2, 3].map((card) => (
        <Card key={card} className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="w-44 max-w-full" />
            <Skeleton className="h-5.5 w-24" />
          </div>
          <div className="flex items-start gap-3">
            <Skeleton shape="circle" />
            <div className="min-w-0 flex-1">
              <Skeleton className="w-32" />
              <Skeleton className="mt-2.5 h-3.5" />
              <Skeleton className="mt-1.5 h-3.5 w-2/3" />
            </div>
          </div>
          <Skeleton shape="block" className="h-24" />
        </Card>
      ))}
    </div>
  );
}

/** O que dizer quando a caixa escolhida está vazia (sem filtros de rede, perfil ou busca). */
const EMPTY_BOX: Record<CommentBox, { title: string; description: string }> = {
  pending: {
    title: 'Nenhum comentário esperando por você',
    description: 'Quando alguém comentar em uma publicação, o comentário aparece aqui com a resposta sugerida.',
  },
  replied: { title: 'Nenhum comentário respondido ainda', description: 'As respostas aprovadas e publicadas ficam aqui.' },
  ignored: { title: 'Nenhum comentário ignorado', description: 'Os comentários que você decidir não responder ficam aqui.' },
  blocked: {
    title: 'Nenhum comentário bloqueado',
    description: 'Comentários com um termo da lista de bloqueio ficam aqui, sem sugestão automática.',
  },
  all: {
    title: 'Ainda não há comentários',
    description: 'Os comentários das publicações feitas pelo Octopus aparecem aqui depois da primeira coleta.',
  },
};

function resultText(total: number, box: CommentBox, narrowed: boolean): string {
  const count = pluralize(total, 'comentário', 'comentários');
  if (box === 'all') return narrowed ? `${count} com estes filtros` : count;
  const where = `em ${COMMENT_BOX_LABELS[box].toLowerCase()}`;
  return narrowed ? `${count} ${where}, com estes filtros` : `${count} ${where}`;
}

/**
 * /comentarios — aba Comentários (Onda 6, modo "sugerir e aprovar"): os comentários coletados das publicações, a
 * sugestão da IA em uma caixa editável e as ações Aprovar e responder, Gerar outra sugestão, Ignorar e Voltar para
 * pendentes. Caixa, filtros, busca e página ficam no endereço (comments-url.ts). A lista e a contagem se atualizam
 * sozinhas pelo evento `comment.updated`.
 */
export default function CommentsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = useMemo(() => parseCommentsView(searchParams), [searchParams]);
  const { box, network, profileId, search, page } = view;
  const filters = useMemo<Filters>(() => ({ box, network, profileId, search }), [box, network, profileId, search]);

  const list = useCommentList(filters, page);
  const summary = useCommentSummary();
  const settings = useCommentSettings();
  const profiles = useCommentProfiles();
  const config = useAppConfig();
  const sync = useSyncComments();
  const [openedAt] = useState(() => Date.now());

  // ── Endereço ───────────────────────────────────────────────────────────────
  const changeFilters = useCallback(
    (patch: Partial<Filters>) =>
      setSearchParams((current) => withCommentFilters(current, patch), { replace: true, preventScrollReset: true }),
    [setSearchParams],
  );
  const commitSearch = useCallback((next: string) => changeFilters({ search: next }), [changeFilters]);
  const searchField = useSearchText(search, commitSearch);
  const clearFilters = () => {
    searchField.setText('');
    changeFilters({ ...EMPTY_COMMENT_FILTERS, box });
  };
  const changePage = (next: number) => setSearchParams((current) => withCommentPage(current, next));

  // A página do endereço passou do fim (link antigo, ou a caixa esvaziou ao responder): vai para a última que existe.
  const lastPage = list.data && !list.isPlaceholderData ? Math.max(1, list.data.totalPages) : null;
  useEffect(() => {
    if (lastPage !== null && page > lastPage) {
      setSearchParams((current) => withCommentPage(current, lastPage), { replace: true });
    }
  }, [lastPage, page, setSearchParams]);

  const syncNow = () =>
    sync.mutate(undefined, {
      onSuccess: ({ queued }) =>
        queued > 0
          ? notify.success(
              'Coleta pedida',
              `${pluralize(queued, 'publicação', 'publicações')} na fila. Os comentários novos aparecem em instantes.`,
            )
          : notify.success('Nada para coletar agora', 'Não há publicações no ar com comentários a buscar.'),
      onError: (error) => notify.error('Não foi possível atualizar', describeCommentError(error).message),
    });

  const narrowed = hasNarrowingFilters(filters);
  const canClear = narrowed || searchField.text.trim() !== '';
  const data = list.data;
  const now = list.dataUpdatedAt || openedAt;
  const collecting = settings.data?.enabled ?? null;
  const aiEnabled = config.data?.aiEnabled ?? true;
  const withoutPermission = summary.data?.profilesWithoutPermission ?? [];
  const sending = summary.data?.byStatus.SENDING ?? 0;

  let content: ReactNode;
  if (!data) {
    content = list.isError ? (
      <Card>
        <InlineAlert title="Não foi possível carregar os comentários">
          {errorMessage(list.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      </Card>
    ) : (
      <LoadingList />
    );
  } else if (data.total === 0 && !list.isPlaceholderData) {
    content = narrowed ? (
      <Card>
        <EmptyState
          icon={<SearchX />}
          title="Nada encontrado com estes filtros"
          description="Nenhum comentário combina com a busca e os filtros escolhidos."
          action={
            <Button variant="primary" onClick={clearFilters}>
              Limpar filtros
            </Button>
          }
        />
      </Card>
    ) : collecting === false && (box === 'pending' || box === 'all') ? null : (
      // (Com a coleta desligada, o cartão do topo já explica por que as caixas de entrada estão vazias.)
      <Card>
        <EmptyState icon={<MessageCircle />} title={EMPTY_BOX[box].title} description={EMPTY_BOX[box].description} />
      </Card>
    );
  } else {
    content = (
      <>
        {list.isError ? (
          <InlineAlert tone="info" title="Não foi possível atualizar agora">
            {errorMessage(list.error)} A lista mostra a última leitura.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>
              Atualizar a lista
            </button>
          </InlineAlert>
        ) : null}
        <ul
          aria-label="Comentários"
          aria-busy={list.isPlaceholderData}
          className={cn(
            GRID,
            'list-none transition-opacity duration-(--duration-fast)',
            list.isPlaceholderData && 'opacity-60',
          )}
        >
          {data.items.map((comment) => (
            <li key={comment.id} className="min-w-0">
              <CommentCard comment={comment} aiEnabled={aiEnabled} now={now} />
            </li>
          ))}
        </ul>
        {data.totalPages > 1 ? (
          <Pagination
            label="Páginas de comentários"
            page={data.page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={data.pageSize || COMMENTS_PAGE_SIZE}
            onPageChange={changePage}
            disabled={list.isPlaceholderData}
          />
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-cards">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="page-title text-fg">Comentários</h1>
          <p className="body-text mt-1 max-w-prose-box text-fg-muted">{INTRO}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p data-part="last-sync" className="micro-meta text-fg-secondary">
            {summary.data
              ? summary.data.lastSyncAt
                ? `Última coleta: ${formatRelativeDateTime(summary.data.lastSyncAt, summary.dataUpdatedAt || openedAt)}`
                : 'Ainda não houve coleta'
              : ''}
          </p>
          <Button
            leftIcon={<RefreshCw />}
            loading={sync.isPending}
            disabled={collecting === false}
            onClick={syncNow}
          >
            Atualizar agora
          </Button>
        </div>
      </div>

      {collecting === false ? (
        <Card as="section" aria-label="Coleta de comentários desligada" className="flex flex-wrap items-center gap-4">
          <span
            aria-hidden="true"
            className="inline-grid size-circle shrink-0 place-items-center rounded-pill border border-line text-fg [&_svg]:size-4 [&_svg]:stroke-[1.5]"
          >
            <MessageCircleOff />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="section-title text-fg">A coleta de comentários está desligada</h2>
            <p className="body-text mt-1 text-fg-muted">
              Enquanto estiver desligada, o Octopus não busca comentários novos nesta área de trabalho. Ligue nas
              preferências de comentários; nenhuma resposta sai sem a sua aprovação.
            </p>
          </div>
          <Button asChild variant="primary">
            <Link to={COMMENT_SETTINGS_PATH}>Ligar a coleta</Link>
          </Button>
        </Card>
      ) : null}

      {withoutPermission.length > 0 ? (
        <InlineAlert title="Perfis sem permissão de comentários">
          {withoutPermission.length === 1 ? 'Este perfil foi conectado' : 'Estes perfis foram conectados'} antes de o
          Octopus pedir a permissão de comentários:{' '}
          <strong>
            {withoutPermission.map((profile) => `${profile.name} (${NETWORK_LABELS[profile.network]})`).join(', ')}
          </strong>
          . Reconecte a conta para ler e responder os comentários.{' '}
          <Link to={PATHS.connections} className="font-semibold underline">
            Abrir Conexões
          </Link>
        </InlineAlert>
      ) : null}

      {config.data && !config.data.aiEnabled ? (
        <InlineAlert tone="info" title="Sugestões automáticas desligadas">
          Não há chave da IA configurada: os comentários chegam sem resposta sugerida. Escreva a resposta e aprove
          normalmente.
        </InlineAlert>
      ) : null}

      {settings.isError ? (
        <InlineAlert tone="info" title="Não foi possível ler as preferências de comentários">
          {errorMessage(settings.error)}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void settings.refetch()}>
            Tentar de novo
          </button>
        </InlineAlert>
      ) : null}

      <CommentFilters
        filters={filters}
        onChange={changeFilters}
        searchText={searchField.text}
        onSearchTextChange={searchField.setText}
        profiles={profiles.data?.items}
        summary={summary.data}
      />

      <div className="flex min-h-pill-sm flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1">
        <p role="status" data-part="result-count" className="card-label text-fg">
          {data && !list.isPlaceholderData ? resultText(data.total, box, narrowed) : ''}
          {sending > 0 ? (
            <span data-part="sending-count" className="micro-meta ml-2 text-fg-secondary">
              · {pluralize(sending, 'resposta sendo enviada', 'respostas sendo enviadas')}
            </span>
          ) : null}
        </p>
        {canClear ? (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            Limpar filtros
          </Button>
        ) : null}
      </div>

      {content}
    </div>
  );
}
