import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from './query-keys';
import {
  invalidateAllAfterReconnect,
  invalidateDomains,
  INVALIDATION_WINDOW_MS,
  REALTIME_INVALIDATIONS,
} from './realtime-invalidation';
import { REALTIME_EVENT_TYPES } from './realtime';

/** Uma consulta do domínio com leitura controlada pelo teste. */
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pending: (() => void)[] = [];
  let reads = 0;
  const queryFn = () => {
    reads += 1;
    return new Promise<number>((resolve) => pending.push(() => resolve(reads)));
  };
  const finish = async () => {
    for (const resolve of pending.splice(0)) resolve();
    await vi.advanceTimersByTimeAsync(0);
  };
  // Consulta ativa, como em uma tela montada (só as ativas são refeitas).
  const observer = new QueryObserver(client, { queryKey: ['publications', 'detail', '1'], queryFn });
  const unsubscribe = observer.subscribe(() => undefined);
  return { client, finish, reads: () => reads, unsubscribe };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('invalidateDomains', () => {
  it('o primeiro evento manda refazer na hora', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    invalidateDomains(client, ['publications']);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('uma rajada de eventos do mesmo domínio vira uma releitura na hora e uma no fim da janela', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    for (let index = 0; index < 50; index += 1) invalidateDomains(client, ['publications']);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(INVALIDATION_WINDOW_MS);
    expect(spy).toHaveBeenCalledTimes(2);
    // sem eventos novos, nada mais acontece
    vi.advanceTimersByTime(INVALIDATION_WINDOW_MS * 5);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('cada domínio tem a sua janela', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    invalidateDomains(client, ['publications']);
    invalidateDomains(client, ['publications', 'dashboard']);
    // dashboard ainda não tinha sido refeito: vai na hora; publications espera a janela
    expect(spy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(INVALIDATION_WINDOW_MS);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('não cancela a leitura em andamento: espera terminar e só então refaz', async () => {
    const { client, finish, reads } = setup();
    await finish();
    expect(reads()).toBe(1);

    invalidateDomains(client, ['publications']); // refaz na hora (leitura 2, ainda em andamento)
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(2);
    invalidateDomains(client, ['publications']); // chegou durante a janela
    await vi.advanceTimersByTimeAsync(INVALIDATION_WINDOW_MS * 3);
    expect(reads()).toBe(2); // a leitura lenta não foi cancelada nem repetida

    await finish();
    await vi.advanceTimersByTimeAsync(INVALIDATION_WINDOW_MS);
    expect(reads()).toBe(3); // a mudança que chegou no meio não se perdeu
    await finish();
    await vi.advanceTimersByTimeAsync(INVALIDATION_WINDOW_MS * 3);
    expect(reads()).toBe(3);
  });

  it('ao reconectar refaz tudo de uma vez e descarta o que estava agendado', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    invalidateDomains(client, ['publications']);
    invalidateDomains(client, ['publications']);
    invalidateAllAfterReconnect(client);
    expect(spy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(INVALIDATION_WINDOW_MS * 2);
    expect(spy).toHaveBeenCalledTimes(2);
    // e o próximo evento volta a refazer na hora
    invalidateDomains(client, ['publications']);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe('comment.updated', () => {
  it('refaz o domínio comments (lista, contagem do selo e preferências) e mais nada', () => {
    expect(REALTIME_INVALIDATIONS['comment.updated']).toEqual(['comments']);
    expect(REALTIME_EVENT_TYPES).toContain('comment.updated');
    for (const key of [queryKeys.comments.list(), queryKeys.comments.summary(), queryKeys.comments.settings()]) {
      expect(key[0]).toBe('comments');
    }

    const client = new QueryClient();
    client.setQueryData(queryKeys.comments.summary(), { pending: 1 });
    client.setQueryData(queryKeys.comments.list({ page: 1 }), { items: [] });
    client.setQueryData(queryKeys.publications.list(), { items: [] });
    invalidateDomains(client, REALTIME_INVALIDATIONS['comment.updated']);
    expect(client.getQueryState(queryKeys.comments.summary())?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.comments.list({ page: 1 }))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.publications.list())?.isInvalidated).toBe(false);
  });
});
