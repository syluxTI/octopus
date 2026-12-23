import {
  dashboardQuerySchema,
  topVideosQuerySchema,
  type Block,
  type DashboardSummary,
  type DashboardTimeseries,
  type Period,
  type RealtimeEvent,
  type TopVideo,
} from '@octopus/shared';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { vi } from 'vitest';
import { mockConnectionsApi } from '@/features/connections/test-support';
import { FakeEventSource } from '@/test/fake-event-source';
import { WS_HOME } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import {
  previousPeriodOf,
  summaryFixture,
  timeseriesFixture,
  topVideosFixture,
  topVideosResponse,
} from './fixtures';

/** Apoio dos testes do Dashboard: API de mentira (msw) com estado, abertura da tela e atalhos de busca. */

/** "Agora" dos testes: 02/12/2026 às 12:00 em Brasília. Só o relógio (Date) é fixado; os temporizadores são reais. */
export const NOW = new Date('2026-12-02T15:00:00.000Z');
export function freezeNow(now: Date = NOW): void {
  vi.useFakeTimers({ toFake: ['Date'], now });
}

export type TestUser = ReturnType<typeof userEvent.setup>;
export const setupUser = (): TestUser => userEvent.setup({ pointerEventsCheck: 0 });

export type DashboardRoute = 'summary' | 'timeseries' | 'topVideos';

export interface DashboardApiOptions {
  /** Resumo devolvido (o período e o período anterior acompanham o que a tela pedir). */
  summary?: DashboardSummary;
  /** Série diária; por padrão, um item por dia do período pedido. */
  timeseries?: (period: Period) => DashboardTimeseries;
  topVideos?: TopVideo[];
  /** Blocos de GET /blocks (padrão: o cenário de Conexões, com o Instagram expirado). */
  blocks?: Block[];
}

export interface DashboardApiState {
  summary: DashboardSummary;
  topVideos: TopVideo[];
  /** Rotas que respondem 500 enquanto estiverem aqui. */
  failing: Set<DashboardRoute>;
  /** Consulta (query string) de cada chamada recebida, na ordem. */
  calls: Record<DashboardRoute, URLSearchParams[]>;
}

const DEFAULT_PERIOD_ERROR = 'a tela deve sempre mandar o período explícito (from e to)';

function periodOf(params: URLSearchParams): Period {
  const from = params.get('from');
  const to = params.get('to');
  if (!from || !to) throw new Error(DEFAULT_PERIOD_ERROR);
  return { from, to };
}

/**
 * Monta as três rotas do Dashboard e GET /blocks. As respostas seguem o que foi pedido: o período volta igual,
 * o filtro de rede reduz `byDestination` a um destino e a ordenação dos vídeos obedece `sort` — e a consulta é
 * validada pelo schema do contrato, para um parâmetro errado quebrar o teste.
 */
export function mockDashboardApi(options: DashboardApiOptions = {}): DashboardApiState {
  mockConnectionsApi(options.blocks ? { blocks: options.blocks } : {});
  const state: DashboardApiState = {
    summary: options.summary ?? summaryFixture(),
    topVideos: options.topVideos ?? topVideosFixture(),
    failing: new Set(),
    calls: { summary: [], timeseries: [], topVideos: [] },
  };
  const failure = () => apiError(500, 'INTERNAL_ERROR', 'Erro interno. Tente de novo em instantes.');
  const record = (route: DashboardRoute, request: Request): URLSearchParams => {
    const params = new URL(request.url).searchParams;
    const schema = route === 'topVideos' ? topVideosQuerySchema : dashboardQuerySchema;
    const parsed = schema.safeParse(Object.fromEntries(params));
    if (!parsed.success) throw new Error(`consulta inválida em ${route}: ${params.toString()}`);
    state.calls[route].push(params);
    return params;
  };

  server.use(
    http.get(`*${API}/dashboard/summary`, ({ request }) => {
      const params = record('summary', request);
      if (state.failing.has('summary')) return failure();
      const period = periodOf(params);
      const destination = params.get('destination');
      return HttpResponse.json({
        ...state.summary,
        period,
        previousPeriod: previousPeriodOf(period),
        byDestination: destination
          ? state.summary.byDestination.filter((item) => item.destination === destination)
          : state.summary.byDestination,
      } satisfies DashboardSummary);
    }),
    http.get(`*${API}/dashboard/timeseries`, ({ request }) => {
      const params = record('timeseries', request);
      if (state.failing.has('timeseries')) return failure();
      return HttpResponse.json((options.timeseries ?? timeseriesFixture)(periodOf(params)));
    }),
    http.get(`*${API}/dashboard/top-videos`, ({ request }) => {
      const params = record('topVideos', request);
      if (state.failing.has('topVideos')) return failure();
      const sort = params.get('sort') === 'engagements' ? 'engagements' : 'views';
      const items = [...state.topVideos].sort((a, b) => b[sort] - a[sort]);
      return HttpResponse.json(topVideosResponse(items, periodOf(params)));
    }),
  );
  return state;
}

/** Abre /dashboard (com a consulta dada) como CLIENT e espera o título. */
export async function openDashboard(
  options: DashboardApiOptions & { search?: string; state?: DashboardApiState } = {},
): Promise<{ app: RenderedApp; state: DashboardApiState }> {
  const state = options.state ?? mockDashboardApi(options);
  const app = renderApp({ route: `/dashboard${options.search ?? ''}`, session: 'CLIENT' });
  // A rota é carregada sob demanda: com a máquina ocupada, o primeiro teste do arquivo pode passar de 1 s.
  await screen.findByRole('heading', { level: 1, name: 'Dashboard' }, { timeout: 3000 });
  return { app, state };
}

/** Abre o Dashboard e espera os números do resumo, a série diária e os vídeos chegarem. */
export async function openLoadedDashboard(
  options: DashboardApiOptions & { search?: string } = {},
): Promise<{ app: RenderedApp; state: DashboardApiState }> {
  const opened = await openDashboard(options);
  await screen.findByText(/^Atualizado|^Ainda sem coleta/);
  await screen.findByRole('table', { name: /por dia$/ });
  return opened;
}

// ── Tempo real de mentira ────────────────────────────────────────────────────
/** Troca o EventSource do navegador pelo dublê; chame antes de abrir a tela (e `vi.unstubAllGlobals()` no fim). */
export function installFakeRealtime(): void {
  FakeEventSource.reset();
  vi.stubGlobal('EventSource', FakeEventSource);
}

/** A conexão abriu e o servidor avisou que chegaram métricas novas. */
export function emitMetricsUpdated(): void {
  const event: RealtimeEvent = { type: 'metrics.updated', workspaceId: WS_HOME.id, at: new Date().toISOString() };
  act(() => FakeEventSource.last().emit(event.type, event));
}

// ── Atalhos de busca ─────────────────────────────────────────────────────────
export const where = (app: RenderedApp): string =>
  `${app.router.state.location.pathname}${app.router.state.location.search}`;

/** Última consulta recebida por uma rota, como objeto simples. */
export function lastCall(state: DashboardApiState, route: DashboardRoute): Record<string, string> {
  const params = state.calls[route].at(-1);
  if (!params) throw new Error(`a rota ${route} não foi chamada`);
  return Object.fromEntries(params);
}

/** Cartão de indicador (article com o rótulo como nome). */
export const kpiCard = (label: string): HTMLElement => screen.getByRole('article', { name: label });

/** Número mostrado por um KpiValue dentro do elemento, como um texto só ("137,0 mil"); null se não há número. */
export function numberIn(scope: Element): string | null {
  return scope.querySelector('[data-part="integer"]')?.parentElement?.previousElementSibling?.textContent ?? null;
}

/** Seção com título (ex.: "Visualizações", "Evolução diária"). */
export const section = (name: string): HTMLElement => screen.getByRole('region', { name });

/** Item do detalhamento dos engajamentos (likes, comments, shares, saves). */
export function engagementPart(metric: string): HTMLElement {
  const item = document.querySelector<HTMLElement>(`[data-metric="${metric}"]`);
  if (!item) throw new Error(`"${metric}" não está no detalhamento`);
  return item;
}

/** Comparação mostrada dentro de um elemento: "up", "down", "same" ou "none". */
export function trendOf(scope: HTMLElement): string | null {
  return scope.querySelector('[data-part="delta"]')?.getAttribute('data-trend') ?? null;
}

/** Escolhe uma opção em um seletor suspenso (Radix Select). */
export async function choose(user: TestUser, name: string, option: string): Promise<void> {
  await user.click(screen.getByRole('combobox', { name }));
  await user.click(await screen.findByRole('option', { name: option }));
}

/** Pílulas de um seletor em pílulas (radiogroup). */
export const pill = (group: string, name: string): HTMLElement =>
  within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name });
