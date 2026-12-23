import { appDay } from '@octopus/shared';
import { Clapperboard, Plus, SearchX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PATHS } from '@/app/paths';
import { Button, Card, cn, EmptyState, InlineAlert, Pagination, Skeleton } from '@/design-system';
import { errorMessage } from '@/lib/api';
import { LibraryDetailPanel } from '../components/LibraryDetailPanel';
import { LibraryFilters } from '../components/LibraryFilters';
import { LibraryItem } from '../components/LibraryItem';
import {
  activeFilterCount,
  EMPTY_FILTERS,
  parseLibraryView,
  withFilters,
  withItem,
  withPage,
  type LibraryFilters as Filters,
} from '../library-url';
import { resultCountText } from '../library-view';
import { LIBRARY_PAGE_SIZE, useLibraryList, useLibraryProfiles } from '../queries';
import { useSearchText } from '../use-search-text';

const INTRO =
  'Tudo o que já foi enviado pelo Octopus: em que perfis cada vídeo foi publicado ou agendado, com o link de cada post.';

const GRID = 'grid gap-cards lg:grid-cols-2 2xl:grid-cols-3';

function LoadingList() {
  return (
    <div aria-busy="true" className={GRID}>
      <span role="status" className="sr-only">
        Carregando a Biblioteca
      </span>
      {[0, 1, 2, 3].map((card) => (
        <Card key={card} className="flex items-start gap-4">
          <Skeleton shape="block" className="aspect-[9/16] h-auto w-20 rounded-tick sm:w-24" />
          <div className="min-w-0 flex-1">
            <Skeleton className="w-40 max-w-full" />
            <Skeleton className="mt-2.5 h-3.5" />
            <Skeleton className="mt-1.5 h-3.5 w-2/3" />
            <Skeleton className="mt-4 h-5.5 w-28" />
            <Skeleton className="mt-3 h-3 w-48 max-w-full" />
          </div>
        </Card>
      ))}
    </div>
  );
}

/** O detalhe foi aberto por um toque na lista (e não por um link de fora): fechar é voltar no histórico. */
function openedFromList(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'fromLibrary' in state && state.fromLibrary === true;
}

/**
 * /biblioteca — histórico de tudo o que foi enviado (RF-22), com busca e filtros por texto, data, situação,
 * rede e perfil (RF-24), o detalhe de cada publicação com as entregas e os links dos posts (RF-23) e o atalho
 * para reutilizar um vídeo (RF-25). Busca, filtros, página e item aberto ficam no endereço (library-url.ts).
 * A lista se atualiza sozinha pelos eventos do tempo real.
 */
export default function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const view = useMemo(() => parseLibraryView(searchParams), [searchParams]);
  const { search, status, from, to, destination, profileId, page, itemId } = view;
  const filters = useMemo<Filters>(
    () => ({ search, status, from, to, destination, profileId }),
    [search, status, from, to, destination, profileId],
  );

  const list = useLibraryList(filters, page);
  const profiles = useLibraryProfiles();
  // "Hoje" antes da primeira leitura da lista (depois vale o momento da leitura).
  const [openedAt] = useState(() => Date.now());

  // ── Endereço ───────────────────────────────────────────────────────────────
  // Filtros substituem a entrada do histórico (voltar não desfaz tecla por tecla); página e detalhe criam uma.
  const changeFilters = useCallback(
    (patch: Partial<Filters>) =>
      setSearchParams((current) => withFilters(current, patch), { replace: true, preventScrollReset: true }),
    [setSearchParams],
  );
  const commitSearch = useCallback((next: string) => changeFilters({ search: next }), [changeFilters]);
  const searchField = useSearchText(search, commitSearch);

  const clearFilters = () => {
    searchField.setText('');
    changeFilters(EMPTY_FILTERS);
  };
  const changePage = (next: number) => setSearchParams((current) => withPage(current, next));
  const closeDetail = () => {
    if (openedFromList(location.state)) void navigate(-1);
    else setSearchParams((current) => withItem(current, null), { replace: true, preventScrollReset: true });
  };

  // A página do endereço passou do fim (link antigo, ou a lista encolheu): vai para a última que existe.
  const lastPage = list.data && !list.isPlaceholderData ? list.data.totalPages : null;
  useEffect(() => {
    if (lastPage !== null && page > lastPage) {
      setSearchParams((current) => withPage(current, lastPage), { replace: true });
    }
  }, [lastPage, page, setSearchParams]);

  const filtered = activeFilterCount(filters) > 0;
  const canClear = filtered || searchField.text.trim() !== '';
  const data = list.data;

  let content: ReactNode;
  if (!data) {
    content = list.isError ? (
      <Card>
        <InlineAlert title="Não foi possível carregar a Biblioteca">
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
    content = (
      <Card>
        {filtered ? (
          <EmptyState
            icon={<SearchX />}
            title="Nada encontrado com estes filtros"
            description="Nenhuma publicação combina com a busca e os filtros escolhidos. Mude ou limpe os filtros para ver o histórico inteiro."
            action={
              <Button variant="primary" onClick={clearFilters}>
                Limpar filtros
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Clapperboard />}
            title="Ainda não há publicações"
            description="Quando você publicar ou agendar um vídeo, ele aparece aqui com os perfis em que saiu e o link de cada post."
            action={
              <Button asChild variant="primary">
                <Link to={PATHS.publish}>Publicar o primeiro vídeo</Link>
              </Button>
            }
          />
        )}
      </Card>
    );
  } else {
    content = (
      <>
        {list.isError ? (
          <InlineAlert tone="info" title="Não foi possível atualizar agora">
            {errorMessage(list.error)} A lista mostra a última leitura.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>
              Atualizar agora
            </button>
          </InlineAlert>
        ) : null}
        <ul
          aria-label="Publicações"
          aria-busy={list.isPlaceholderData}
          className={cn(
            GRID,
            'list-none transition-opacity duration-(--duration-fast)',
            list.isPlaceholderData && 'opacity-60',
          )}
        >
          {data.items.map((publication) => (
            <li key={publication.id} className="min-w-0">
              <LibraryItem
                publication={publication}
                now={list.dataUpdatedAt}
                detailSearch={withItem(searchParams, publication.id).toString()}
                selected={publication.id === itemId}
              />
            </li>
          ))}
        </ul>
        {data.totalPages > 1 ? (
          <Pagination
            label="Páginas da Biblioteca"
            page={data.page}
            totalPages={data.totalPages}
            total={data.total}
            pageSize={data.pageSize || LIBRARY_PAGE_SIZE}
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
          <h1 className="page-title text-fg">Biblioteca</h1>
          <p className="body-text mt-1 max-w-prose-box text-fg-muted">{INTRO}</p>
        </div>
        <Button asChild variant="primary" leftIcon={<Plus />}>
          <Link to={PATHS.publish}>Nova publicação</Link>
        </Button>
      </div>

      <LibraryFilters
        filters={filters}
        onChange={changeFilters}
        searchText={searchField.text}
        onSearchTextChange={searchField.setText}
        profiles={profiles.data?.items}
        today={appDay(list.dataUpdatedAt || openedAt)}
      />

      <div className="flex min-h-pill-sm flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1">
        <p role="status" data-part="result-count" className="card-label text-fg">
          {data && !list.isPlaceholderData ? resultCountText(data.total, filtered) : ''}
        </p>
        {canClear ? (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            Limpar filtros
          </Button>
        ) : null}
      </div>

      {content}

      <LibraryDetailPanel itemId={itemId} onClose={closeDetail} />
    </div>
  );
}
