import { CSRF_HEADER, NETWORKS, type AppConfigResponse, type Block, type Role } from '@octopus/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { vi } from 'vitest';
import { configFixture, workspacesFixture } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, server } from '@/test/server';
import { blockListFixture, blocksFixture } from './fixtures';
import { externalNavigation } from './official-login';

/** Apoio dos testes da aba Conexões: API de mentira (msw) com estado, abertura da tela e atalhos de busca. */

/** "Agora" dos testes: 02/12/2026 às 12:00 em Brasília. Só o relógio (Date) é fixado; os temporizadores são reais. */
export const NOW = new Date('2026-12-02T15:00:00.000Z');
export function freezeNow(): void {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
}

export type TestUser = ReturnType<typeof userEvent.setup>;
export const setupUser = (): TestUser => userEvent.setup({ pointerEventsCheck: 0 });

export interface ConnectionsApiOptions {
  /** Blocos devolvidos por GET /blocks (padrão: o cenário de `blocksFixture`). */
  blocks?: Block[];
  /** GET /config (padrão: as quatro redes configuradas, sem simulação). */
  config?: Partial<AppConfigResponse>;
}

export interface ConnectionsApiState {
  /** Mude entre as chamadas para conferir que a tela relê a lista. */
  blocks: Block[];
  /** Quantas vezes GET /blocks foi chamado. */
  calls: number;
}

export function mockConnectionsApi(options: ConnectionsApiOptions = {}): ConnectionsApiState {
  const state: ConnectionsApiState = { blocks: options.blocks ?? blocksFixture(), calls: 0 };
  server.use(
    http.get(`*${API}/config`, () =>
      HttpResponse.json(configFixture({ networksConfigured: [...NETWORKS], ...options.config })),
    ),
    http.get(`*${API}/blocks`, () => {
      state.calls += 1;
      return HttpResponse.json(blockListFixture(state.blocks));
    }),
  );
  return state;
}

/** Abre /conexoes (ou a rota dada) como CLIENT (ou com o perfil dado) e espera a lista carregar. */
export async function openConnections(
  options: ConnectionsApiOptions & { route?: string; session?: Role } = {},
): Promise<{ app: RenderedApp; state: ConnectionsApiState }> {
  const state = mockConnectionsApi(options);
  const session = options.session ?? 'CLIENT';
  // A casca do ADMIN lista as áreas de trabalho (seletor de área).
  if (session === 'ADMIN') server.use(http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)));
  const app = renderApp({ route: options.route ?? '/conexoes', session });
  // A rota é carregada sob demanda: com a máquina ocupada, o primeiro teste do arquivo pode passar de 1 s.
  await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 3000 });
  const first = state.blocks[0];
  if (first) await screen.findByRole('region', { name: first.name });
  else await screen.findByRole('heading', { level: 2, name: 'Nenhum bloco de conexão ainda' });
  return { app, state };
}

/** Cartão do bloco (região com o nome dele). */
export const blockCard = (name: string): HTMLElement => screen.getByRole('region', { name });
/** Linha de uma rede dentro do bloco. */
export const networkRow = (blockName: string, network: string): HTMLElement =>
  within(blockCard(blockName)).getByRole('group', { name: network });

export interface CapturedCall {
  body: unknown;
  csrf: string | null;
  url: string;
}

/** Registra as chamadas a uma rota que altera dados e responde com `reply`. */
export function capture(
  method: 'post' | 'put' | 'patch' | 'delete',
  path: string,
  reply: (body: unknown) => Response | Promise<Response>,
): CapturedCall[] {
  const calls: CapturedCall[] = [];
  server.use(
    http[method](`*${API}${path}`, async ({ request }) => {
      const text = await request.text();
      const body: unknown = text ? JSON.parse(text) : undefined;
      calls.push({ body, csrf: request.headers.get(CSRF_HEADER), url: new URL(request.url).pathname });
      return reply(body);
    }),
  );
  return calls;
}

/**
 * Espiona a ida ao login oficial da rede sem navegar de verdade. O jsdom não deixa redefinir
 * `window.location.assign`; o app chama-o por `externalNavigation.assign`, que é o que se espiona aqui.
 */
export function spyOnLocationAssign() {
  return vi.spyOn(externalNavigation, 'assign').mockImplementation(() => undefined);
}

/** Abre o menu de ações e escolhe um item. */
export async function chooseMenuItem(user: TestUser, trigger: HTMLElement, item: string): Promise<void> {
  await user.click(trigger);
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

export const where = (app: RenderedApp): string =>
  `${app.router.state.location.pathname}${app.router.state.location.search}`;
