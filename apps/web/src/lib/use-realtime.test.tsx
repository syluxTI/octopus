import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { WS_HOME, WS_OTHER } from '@/test/fixtures';
import { queryKeys } from './query-keys';
import { RealtimeProvider } from './RealtimeProvider';
import { REALTIME_INVALIDATIONS } from './realtime-invalidation';
import { REALTIME_EVENT_TYPES } from './realtime';
import { useRealtime, useRealtimeEvent, useRealtimeStatus, type UseRealtimeOptions } from './use-realtime';

const AT = '2026-12-02T20:00:00.000Z';
const ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const event = {
  target: {
    type: 'target.updated',
    workspaceId: WS_HOME.id,
    at: AT,
    publicationId: ID,
    targetId: ID,
    profileId: ID,
    destination: 'INSTAGRAM_REELS',
    status: 'PUBLISHED',
  },
  publication: { type: 'publication.updated', workspaceId: WS_HOME.id, at: AT, publicationId: ID },
  connection: { type: 'connection.updated', workspaceId: WS_HOME.id, at: AT, blockId: null, network: 'TIKTOK' },
  media: { type: 'media.updated', workspaceId: WS_HOME.id, at: AT, mediaAssetId: ID },
  metrics: { type: 'metrics.updated', workspaceId: WS_HOME.id, at: AT },
} as const;

/** Uma consulta já carregada de cada domínio, para ver quais ficam "vencidas". */
const KEYS = {
  session: queryKeys.session(),
  config: queryKeys.config(),
  me: queryKeys.me.account(),
  users: queryKeys.users.list(),
  workspaces: queryKeys.workspaces.list(),
  blocks: queryKeys.blocks.list(),
  connections: queryKeys.connections.detail(ID),
  profiles: queryKeys.profiles.list(),
  media: queryKeys.media.detail(ID),
  publications: queryKeys.publications.list(),
  dashboard: queryKeys.dashboard.summary(),
} as const;
type Domain = keyof typeof KEYS;

function setup(options: UseRealtimeOptions = {}) {
  const queryClient = new QueryClient();
  for (const key of Object.values(KEYS)) queryClient.setQueryData(key, { ok: true });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = renderHook((props: UseRealtimeOptions) => useRealtime({ createSource: FakeEventSource.create, ...props }), {
    wrapper,
    initialProps: options,
  });
  const invalidated = (): Domain[] =>
    (Object.keys(KEYS) as Domain[]).filter((domain) => queryClient.getQueryState(KEYS[domain])?.isInvalidated);
  return { ...hook, queryClient, invalidated };
}

beforeEach(() => FakeEventSource.reset());

describe('useRealtime', () => {
  it('abre uma conexão e informa o estado', () => {
    const { result } = setup();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(result.current.status).toBe('connecting');
    act(() => FakeEventSource.last().open());
    expect(result.current.status).toBe('open');
  });

  it('sem sessão (enabled: false) não conecta', () => {
    setup({ enabled: false });
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it.each([
    ['target.updated', event.target, ['publications']],
    ['publication.updated', event.publication, ['publications', 'dashboard']],
    ['connection.updated', event.connection, ['blocks', 'connections', 'profiles']],
    ['media.updated', event.media, ['media', 'publications']],
    ['metrics.updated', event.metrics, ['dashboard']],
  ] as const)('%s refaz só as consultas dos domínios afetados', (type, payload, domains) => {
    const { invalidated } = setup({ workspaceId: WS_HOME.id });
    act(() => FakeEventSource.last().open());
    expect(invalidated()).toEqual([]);
    act(() => FakeEventSource.last().emit(type, payload));
    expect(invalidated().sort()).toEqual([...domains].sort());
  });

  it('todo tipo de evento do contrato tem consultas associadas', () => {
    expect(Object.keys(REALTIME_INVALIDATIONS).sort()).toEqual([...REALTIME_EVENT_TYPES].sort());
    for (const type of REALTIME_EVENT_TYPES) expect(REALTIME_INVALIDATIONS[type].length).toBeGreaterThan(0);
  });

  it('ignora eventos de outra área de trabalho', () => {
    const { invalidated, rerender } = setup({ workspaceId: WS_OTHER.id });
    act(() => FakeEventSource.last().open());
    act(() => FakeEventSource.last().emit('metrics.updated', event.metrics));
    expect(invalidated()).toEqual([]);

    // o ADMIN trocou de área: a mesma conexão passa a aceitar os eventos dela
    rerender({ workspaceId: WS_HOME.id });
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => FakeEventSource.last().emit('metrics.updated', event.metrics));
    expect(invalidated()).toEqual(['dashboard']);
  });

  it('ao reconectar refaz todas as consultas, menos sessão e configuração', () => {
    const { invalidated } = setup();
    act(() => FakeEventSource.last().open());
    act(() => FakeEventSource.last().fail(false));
    expect(invalidated()).toEqual([]);
    act(() => FakeEventSource.last().open());
    expect(invalidated().sort()).toEqual(
      ['blocks', 'connections', 'dashboard', 'me', 'media', 'profiles', 'publications', 'users', 'workspaces'].sort(),
    );
  });

  it('quando a aba volta ao primeiro plano ou a rede volta, reabre a conexão encerrada', () => {
    vi.useFakeTimers();
    try {
      setup({ backoff: () => 60_000 });
      act(() => FakeEventSource.last().open());
      act(() => FakeEventSource.last().fail(true));
      expect(FakeEventSource.instances).toHaveLength(1);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(FakeEventSource.instances).toHaveLength(2);
      act(() => FakeEventSource.last().fail(true));
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(FakeEventSource.instances).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ao sair da página fecha a conexão; se o navegador devolver a mesma página, reabre', () => {
    setup();
    const first = FakeEventSource.last();
    act(() => first.open());
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(first.closed).toBe(true);
    // carga comum (não veio do cache de voltar/avançar): nada a reabrir por aqui
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.last().closed).toBe(false);
  });

  it('fecha a conexão ao desmontar', () => {
    const { unmount } = setup();
    const source = FakeEventSource.last();
    unmount();
    expect(source.closed).toBe(true);
  });
});

describe('RealtimeProvider + useRealtimeEvent', () => {
  function Probe({ onEvent }: { onEvent: (id: string) => void }) {
    useRealtimeEvent('media.updated', (received) => onEvent(received.mediaAssetId));
    return <output>{useRealtimeStatus()}</output>;
  }

  it('entrega o evento à tela e expõe o estado da conexão', () => {
    const onEvent = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RealtimeProvider workspaceId={WS_HOME.id} createSource={FakeEventSource.create}>
          <Probe onEvent={onEvent} />
        </RealtimeProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('connecting');
    act(() => FakeEventSource.last().open());
    expect(screen.getByRole('status')).toHaveTextContent('open');
    act(() => FakeEventSource.last().emit('media.updated', event.media));
    act(() => FakeEventSource.last().emit('media.updated', { ...event.media, workspaceId: WS_OTHER.id }));
    act(() => FakeEventSource.last().emit('metrics.updated', event.metrics));
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(ID);
  });

  it('fora do provedor não faz nada', () => {
    const onEvent = vi.fn();
    render(<Probe onEvent={onEvent} />);
    expect(screen.getByRole('status')).toHaveTextContent('idle');
  });
});
