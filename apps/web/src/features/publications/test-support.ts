import {
  CSRF_HEADER,
  type PublicationBatchResponse,
  type PublicationDetail,
  type PublicationTarget,
  type RealtimeEvent,
} from '@octopus/shared';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { vi } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { WS_HOME } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { BATCH_ID, batchFixture } from './fixtures';
import { countTargets } from './tracking';

/** Apoio dos testes do acompanhamento: API de mentira (msw) com estado, tempo real de mentira e atalhos. */

/** "Agora" dos testes: 02/12/2026 às 12:00 em Brasília. Só o relógio (Date) é fixado; os temporizadores são reais. */
export const NOW = new Date('2026-12-02T15:00:00.000Z');
export function freezeNow(): void {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
}

export type TestUser = ReturnType<typeof userEvent.setup>;
export const setupUser = (): TestUser => userEvent.setup({ pointerEventsCheck: 0 });

export const batchRoute = (batchId = BATCH_ID): string => `/publicar/lote/${batchId}`;

export interface BatchApiState {
  /** Mude entre as chamadas para conferir que a tela relê o lote; null = 404. */
  batch: PublicationBatchResponse | null;
  /** Quantas vezes GET /publications/batches/:batchId foi chamado. */
  calls: number;
}

export function mockBatchApi(batch: PublicationBatchResponse | null = batchFixture()): BatchApiState {
  const state: BatchApiState = { batch, calls: 0 };
  server.use(
    http.get(`*${API}/publications/batches/:batchId`, () => {
      state.calls += 1;
      return state.batch
        ? HttpResponse.json(state.batch)
        : apiError(404, 'NOT_FOUND', 'Lote de publicações não encontrado.');
    }),
  );
  return state;
}

/** Abre /publicar/lote/<id> como CLIENT e espera o lote aparecer. */
export async function openBatch(
  batch: PublicationBatchResponse = batchFixture(),
): Promise<{ app: RenderedApp; state: BatchApiState }> {
  const state = mockBatchApi(batch);
  const app = renderApp({ route: batchRoute(), session: 'CLIENT' });
  await screen.findByRole('region', { name: 'Resumo do lote' });
  return { app, state };
}

// ── Tempo real de mentira ────────────────────────────────────────────────────
/** Troca o EventSource do navegador pelo dublê; chame antes de abrir a tela (e `vi.unstubAllGlobals()` no fim). */
export function installFakeRealtime(): void {
  FakeEventSource.reset();
  vi.stubGlobal('EventSource', FakeEventSource);
}

/** A conexão do tempo real abriu. */
export function openRealtime(): void {
  act(() => FakeEventSource.last().open());
}

/** O servidor avisou que uma entrega mudou. */
export function emitTargetUpdated(publication: PublicationDetail, target: PublicationTarget): void {
  const event: RealtimeEvent = {
    type: 'target.updated',
    workspaceId: WS_HOME.id,
    at: new Date().toISOString(),
    publicationId: publication.id,
    targetId: target.id,
    profileId: target.profile.id,
    destination: target.destination,
    status: target.status,
  };
  act(() => FakeEventSource.last().emit(event.type, event));
}

// ── Dados ────────────────────────────────────────────────────────────────────
/** A mesma publicação com algumas entregas alteradas (contadores refeitos). */
export function withTargets(
  publication: PublicationDetail,
  changes: Record<string, Partial<PublicationTarget>>,
  overrides: Partial<PublicationDetail> = {},
): PublicationDetail {
  const targets = publication.targets.map((target) => ({ ...target, ...changes[target.id] }));
  return { ...publication, targets, counts: countTargets(targets), ...overrides };
}

// ── Atalhos de busca ─────────────────────────────────────────────────────────
/** Cartão da publicação (região com o nome do arquivo). */
export const publicationCard = (name: string): HTMLElement => screen.getByRole('region', { name });

/** Linha de uma entrega, pelo id. */
export function targetRow(targetId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-target="${targetId}"]`);
  if (!row) throw new Error(`a entrega ${targetId} não está na tela`);
  return row;
}
export const queryTargetRow = (targetId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-target="${targetId}"]`);
export const visibleTargetIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-target]')].map((row) => row.dataset['target'] ?? '');

/** Número de um grupo ("QUEUE", "PUBLISHED", "ERROR", "OTHER") dentro de um resumo de contagem. */
export function statOf(container: HTMLElement, group: string): HTMLElement {
  const cell = container.querySelector<HTMLElement>(`[data-stat="${group}"]`);
  if (!cell) throw new Error(`o grupo "${group}" não está no resumo`);
  return within(cell).getByRole('definition');
}

export interface CapturedCall {
  body: unknown;
  csrf: string | null;
  url: string;
}

/** Registra as chamadas a uma rota POST e responde com `reply`. */
export function capturePost(
  path: string,
  reply: (call: CapturedCall) => Response | Promise<Response>,
): CapturedCall[] {
  const calls: CapturedCall[] = [];
  server.use(
    http.post(`*${API}${path}`, async ({ request }) => {
      const text = await request.text();
      const call: CapturedCall = {
        body: text ? (JSON.parse(text) as unknown) : undefined,
        csrf: request.headers.get(CSRF_HEADER),
        url: new URL(request.url).pathname,
      };
      calls.push(call);
      return reply(call);
    }),
  );
  return calls;
}

export const where = (app: RenderedApp): string =>
  `${app.router.state.location.pathname}${app.router.state.location.search}`;
