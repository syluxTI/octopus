import {
  COMMENT_PENDING_STATUSES,
  CSRF_HEADER,
  type Comment,
  type CommentSettings,
  type CommentStatus,
  type Profile,
} from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect } from 'vitest';
import { commentSettingsFixture, commentSummaryFixture, configFixture } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import {
  AURORA_INSTAGRAM,
  AURORA_YOUTUBE,
  CENTRO_FACEBOOK,
  commentListResponse,
  everyStatusComments,
  fullProfile,
  type CommentProfile,
} from './fixtures';

/** Apoio dos testes de Comentários: API de mentira (msw) com estado, que filtra, pagina e muda de situação. */

export type ActionKind = 'suggest' | 'reply' | 'ignore' | 'restore';
export interface ApiFailure {
  status: number;
  code: string;
  message: string;
  extra?: Record<string, unknown>;
}

export interface CommentsApiState {
  /** Do mais recente para o mais antigo. Mude entre as chamadas para simular o servidor mudando. */
  comments: Comment[];
  settings: CommentSettings;
  profiles: Profile[];
  lastSyncAt: string | null;
  profilesWithoutPermission: CommentProfile[];
  aiEnabled: boolean;
  /** Parâmetros de cada GET /comments, na ordem das chamadas. */
  listCalls: URLSearchParams[];
  summaryCalls: number;
  syncCalls: number;
  /** Cada POST /comments/:id/<ação>. */
  actions: { id: string; kind: ActionKind; body: unknown; csrf: string | null }[];
  /** Corpo de cada PUT /comments/settings. */
  settingsPuts: unknown[];
  listError: ApiFailure | null;
  syncError: ApiFailure | null;
  settingsError: ApiFailure | null;
  /** Falha da próxima ação daquele tipo (continua até ser apagada). */
  actionErrors: Partial<Record<ActionKind, ApiFailure>>;
}

const fail = (failure: ApiFailure) => apiError(failure.status, failure.code, failure.message, failure.extra);

function matches(comment: Comment, query: URLSearchParams): boolean {
  const status = query.get('status');
  if (status === 'PENDING' && !COMMENT_PENDING_STATUSES.includes(comment.status)) return false;
  if (status && status !== 'PENDING' && comment.status !== status) return false;
  const network = query.get('network');
  if (network && comment.network !== network) return false;
  const profileId = query.get('profileId');
  if (profileId && comment.profile.id !== profileId) return false;
  const search = query.get('search')?.toLowerCase();
  if (search && !comment.text.toLowerCase().includes(search) && !comment.authorName.toLowerCase().includes(search)) {
    return false;
  }
  return true;
}

function countByStatus(comments: Comment[]): Record<CommentStatus, number> {
  const counts = { NEW: 0, SUGGESTED: 0, SENDING: 0, REPLIED: 0, IGNORED: 0, BLOCKED: 0, FAILED: 0 };
  for (const comment of comments) counts[comment.status] += 1;
  return counts;
}

/** O que cada ação faz com o comentário, como no contrato. */
function applyAction(comment: Comment, kind: ActionKind, body: unknown, round: number): Comment {
  switch (kind) {
    case 'suggest':
      return { ...comment, status: 'SUGGESTED', suggestion: `Sugestão nova ${round}` };
    case 'reply':
      return { ...comment, status: 'SENDING', replyText: (body as { text: string }).text, errorMessage: null };
    case 'ignore':
      return { ...comment, status: 'IGNORED' };
    case 'restore':
      return { ...comment, status: comment.suggestion ? 'SUGGESTED' : 'NEW', blockedTerm: null, errorMessage: null };
  }
}

export function mockCommentsApi(comments: Comment[] = everyStatusComments()): CommentsApiState {
  const state: CommentsApiState = {
    comments,
    settings: commentSettingsFixture(),
    profiles: [fullProfile(AURORA_INSTAGRAM), fullProfile(CENTRO_FACEBOOK), fullProfile(AURORA_YOUTUBE)],
    lastSyncAt: '2026-12-22T14:30:00.000Z',
    profilesWithoutPermission: [],
    aiEnabled: true,
    listCalls: [],
    summaryCalls: 0,
    syncCalls: 0,
    actions: [],
    settingsPuts: [],
    listError: null,
    syncError: null,
    settingsError: null,
    actionErrors: {},
  };
  server.use(
    http.get(`*${API}/config`, () => HttpResponse.json(configFixture({ aiEnabled: state.aiEnabled }))),
    http.get(`*${API}/profiles`, () => HttpResponse.json({ items: state.profiles })),
    http.get(`*${API}/comments`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      state.listCalls.push(query);
      if (state.listError) return fail(state.listError);
      const page = Number(query.get('page') ?? 1);
      const pageSize = Number(query.get('pageSize') ?? 20);
      const found = state.comments.filter((comment) => matches(comment, query));
      return HttpResponse.json(
        commentListResponse(found.slice((page - 1) * pageSize, page * pageSize), page, pageSize, found.length),
      );
    }),
    http.get(`*${API}/comments/summary`, () => {
      state.summaryCalls += 1;
      return HttpResponse.json(
        commentSummaryFixture({
          byStatus: countByStatus(state.comments),
          lastSyncAt: state.lastSyncAt,
          profilesWithoutPermission: state.profilesWithoutPermission,
        }),
      );
    }),
    http.get(`*${API}/comments/settings`, () =>
      state.settingsError ? fail(state.settingsError) : HttpResponse.json(state.settings),
    ),
    http.put(`*${API}/comments/settings`, async ({ request }) => {
      const body = (await request.json()) as Omit<CommentSettings, 'updatedAt'>;
      state.settingsPuts.push(body);
      if (state.settingsError) return fail(state.settingsError);
      state.settings = { ...body, updatedAt: '2026-12-22T15:00:00.000Z' };
      return HttpResponse.json(state.settings);
    }),
    http.post(`*${API}/comments/sync`, () => {
      state.syncCalls += 1;
      if (state.syncError) return fail(state.syncError);
      return HttpResponse.json({ queued: 4 }, { status: 202 });
    }),
    http.post(`*${API}/comments/:id/:kind`, async ({ request, params }) => {
      const kind = String(params['kind']) as ActionKind;
      const id = String(params['id']);
      const raw = await request.text();
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      state.actions.push({ id, kind, body, csrf: request.headers.get(CSRF_HEADER) });
      const failure = state.actionErrors[kind];
      if (failure) return fail(failure);
      const current = state.comments.find((comment) => comment.id === id);
      if (!current) return apiError(404, 'NOT_FOUND', 'Comentário não encontrado.');
      const next = applyAction(current, kind, body, state.actions.length);
      state.comments = state.comments.map((comment) => (comment.id === id ? next : comment));
      return HttpResponse.json(next);
    }),
  );
  return state;
}

export const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });

export const where = (app: RenderedApp): string =>
  `${app.router.state.location.pathname}${app.router.state.location.search}${app.router.state.location.hash}`;

export const resultCount = (): string =>
  document.querySelector<HTMLElement>('[data-part="result-count"]')?.textContent ?? '';

/** Espera a lista (ou um estado vazio) aparecer: a contagem de resultados só tem texto com a leitura pronta. */
export async function waitForList(): Promise<void> {
  await waitFor(() => expect(resultCount()).not.toBe(''), { timeout: 3000 });
}

/** Abre /comentarios no app completo (casca, guardas e rotas reais), já com a lista na tela. */
export async function openComments(
  options: { route?: string; comments?: Comment[]; prepare?: (state: CommentsApiState) => void } = {},
): Promise<{ app: RenderedApp; state: CommentsApiState }> {
  const state = mockCommentsApi(options.comments ?? everyStatusComments());
  options.prepare?.(state);
  const app = renderApp({ route: options.route ?? '/comentarios', session: 'CLIENT' });
  await waitForList();
  return { app, state };
}

/** Cartão de um comentário (pelo nome de quem comentou). */
export const commentCard = (author: string): HTMLElement =>
  within(screen.getByRole('list', { name: 'Comentários' })).getByRole('article', { name: `Comentário de ${author}` });

/** Quem comentou, na ordem em que os cartões aparecem. */
export const listedAuthors = (): string[] =>
  within(screen.getByRole('list', { name: 'Comentários' }))
    .getAllByRole('article')
    .map((card) => (within(card).getByRole('heading', { level: 2 }).textContent ?? '').replace('Comentário de ', ''));

export const pillOf = (card: HTMLElement): string => card.querySelector('[data-tone]')?.textContent ?? '';

/** Parâmetros da última chamada a GET /comments. */
export function lastListQuery(state: CommentsApiState): Record<string, string> {
  const last = state.listCalls.at(-1);
  if (!last) throw new Error('GET /comments ainda não foi chamado');
  return Object.fromEntries(last.entries());
}

/** Escolhe uma opção em uma lista suspensa (Radix Select). */
export async function chooseOption(user: ReturnType<typeof setupUser>, field: string, option: string): Promise<void> {
  await user.click(screen.getByRole('combobox', { name: field }));
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
}
