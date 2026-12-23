import {
  appDay,
  CSRF_HEADER,
  type Profile,
  type PublicationDetail,
  type RealtimeEvent,
} from '@octopus/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { WS_HOME } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { libraryPublications, listResponse, profilesOf } from './fixtures';

/** Apoio dos testes da Biblioteca: API de mentira (msw) com estado, que filtra e pagina como a de verdade. */

export interface LibraryApiState {
  /** O histórico, do mais recente para o mais antigo. Mude entre as chamadas para simular o servidor mudando. */
  publications: PublicationDetail[];
  profiles: Profile[];
  /** Parâmetros de cada GET /publications, na ordem das chamadas. */
  listCalls: URLSearchParams[];
  /** Ids pedidos em GET /publications/:id. */
  detailCalls: string[];
  /** Quando definido, GET /publications responde com este erro. */
  listError: { status: number; code: string; message: string } | null;
}

function matches(publication: PublicationDetail, query: URLSearchParams): boolean {
  const search = query.get('search')?.toLowerCase();
  if (
    search &&
    !publication.baseText.toLowerCase().includes(search) &&
    !publication.media.originalName.toLowerCase().includes(search)
  ) {
    return false;
  }
  const status = query.get('status');
  if (status && publication.status !== status) return false;
  const day = appDay(publication.createdAt);
  const from = query.get('from');
  if (from && day < from) return false;
  const to = query.get('to');
  if (to && day > to) return false;
  const destination = query.get('destination');
  const profileId = query.get('profileId');
  if (destination || profileId) {
    return publication.targets.some(
      (target) =>
        (!destination || target.destination === destination) && (!profileId || target.profile.id === profileId),
    );
  }
  return true;
}

export function mockLibraryApi(publications: PublicationDetail[] = libraryPublications()): LibraryApiState {
  const state: LibraryApiState = {
    publications,
    profiles: profilesOf(publications),
    listCalls: [],
    detailCalls: [],
    listError: null,
  };
  server.use(
    http.get(`*${API}/publications`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      state.listCalls.push(query);
      if (state.listError) {
        return apiError(state.listError.status, state.listError.code, state.listError.message);
      }
      const page = Number(query.get('page') ?? 1);
      const pageSize = Number(query.get('pageSize') ?? 20);
      const found = state.publications.filter((publication) => matches(publication, query));
      return HttpResponse.json(
        listResponse(found.slice((page - 1) * pageSize, page * pageSize), page, pageSize, found.length),
      );
    }),
    http.get(`*${API}/publications/:id`, ({ params }) => {
      const id = String(params['id']);
      state.detailCalls.push(id);
      const found = state.publications.find((publication) => publication.id === id);
      return found ? HttpResponse.json(found) : apiError(404, 'NOT_FOUND', 'Publicação não encontrada.');
    }),
    http.get(`*${API}/profiles`, () => HttpResponse.json({ items: state.profiles })),
  );
  return state;
}

/** Troca uma publicação do "servidor" (pelo id). */
export function replacePublication(state: LibraryApiState, next: PublicationDetail): void {
  state.publications = state.publications.map((publication) =>
    publication.id === next.id ? next : publication,
  );
}

/** Abre a Biblioteca como CLIENT (em `route`) e espera a primeira leitura da lista terminar. */
export async function openLibrary(
  options: { route?: string; publications?: PublicationDetail[] } = {},
): Promise<{ app: RenderedApp; state: LibraryApiState }> {
  const state = mockLibraryApi(options.publications ?? libraryPublications());
  const app = renderApp({ route: options.route ?? '/biblioteca', session: 'CLIENT' });
  // Sem depender de papéis: com o detalhe aberto pelo endereço, a página fica fora da árvore acessível.
  await waitForList();
  return { app, state };
}

/** Espera a lista (ou um estado vazio) aparecer: a contagem de resultados só tem texto com a leitura pronta. */
export async function waitForList(): Promise<void> {
  await waitFor(() => expect(resultCount()).not.toBe(''), { timeout: 3000 });
}

export const resultCount = (): string =>
  document.querySelector<HTMLElement>('[data-part="result-count"]')?.textContent ?? '';

/** Cartão de uma publicação na lista (pelo nome do arquivo). */
export const libraryItem = (name: string): HTMLElement =>
  within(screen.getByRole('list', { name: 'Publicações' })).getByRole('article', { name });

/** Nomes dos arquivos na lista, na ordem em que aparecem. */
export const listedNames = (): string[] =>
  within(screen.getByRole('list', { name: 'Publicações' }))
    .getAllByRole('article')
    .map((card) => within(card).getByRole('heading', { level: 2 }).textContent ?? '');

/** Parâmetros da última chamada a GET /publications. */
export function lastListQuery(state: LibraryApiState): Record<string, string> {
  const last = state.listCalls.at(-1);
  if (!last) throw new Error('GET /publications ainda não foi chamado');
  return Object.fromEntries(last.entries());
}

/** O painel de detalhe aberto (diálogo com o nome do arquivo). */
export const detailPanel = (name: string): Promise<HTMLElement> => screen.findByRole('dialog', { name });

export interface CapturedPatch {
  id: string;
  body: unknown;
  csrf: string | null;
}

/** Registra as chamadas a PATCH /publications/:id e responde com `reply`. */
export function capturePatch(reply: (call: CapturedPatch) => Response | Promise<Response>): CapturedPatch[] {
  const calls: CapturedPatch[] = [];
  server.use(
    http.patch(`*${API}/publications/:id`, async ({ request, params }) => {
      const call: CapturedPatch = {
        id: String(params['id']),
        body: (await request.json()) as unknown,
        csrf: request.headers.get(CSRF_HEADER),
      };
      calls.push(call);
      return reply(call);
    }),
  );
  return calls;
}

/** O servidor avisou que a situação geral de uma publicação mudou. */
export function emitPublicationUpdated(publication: PublicationDetail): void {
  const event: RealtimeEvent = {
    type: 'publication.updated',
    workspaceId: WS_HOME.id,
    at: new Date().toISOString(),
    publicationId: publication.id,
  };
  act(() => FakeEventSource.last().emit(event.type, event));
}
