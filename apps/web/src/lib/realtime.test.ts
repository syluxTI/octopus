import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { WS_HOME } from '@/test/fixtures';
import { defaultBackoff, RealtimeClient, STREAM_PATH, type RealtimeClientOptions } from './realtime';
import { resetSelectedWorkspaceCache, setSelectedWorkspaceId } from './workspace';

const AT = '2026-12-02T20:00:00.000Z';
const PUBLICATION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const publicationUpdated = { type: 'publication.updated', workspaceId: WS_HOME.id, at: AT, publicationId: PUBLICATION_ID };
const metricsUpdated = { type: 'metrics.updated', workspaceId: WS_HOME.id, at: AT };

function make(options: RealtimeClientOptions = {}) {
  const client = new RealtimeClient({ createSource: FakeEventSource.create, backoff: () => 1000, ...options });
  return { client, source: () => FakeEventSource.last() };
}

beforeEach(() => FakeEventSource.reset());
afterEach(() => {
  vi.useRealTimers();
  setSelectedWorkspaceId(null);
  resetSelectedWorkspaceCache();
});

describe('RealtimeClient', () => {
  it('conecta em GET /api/v1/stream e entrega eventos válidos a quem assinou o tipo', () => {
    const { client, source } = make();
    const onPublication = vi.fn();
    const onMetrics = vi.fn();
    const onAny = vi.fn();
    client.subscribe('publication.updated', onPublication);
    client.subscribe('metrics.updated', onMetrics);
    client.subscribeAll(onAny);
    client.start();
    expect(source().url).toBe(STREAM_PATH);
    expect(STREAM_PATH).toBe('/api/v1/stream');
    source().open();
    source().emit('publication.updated', publicationUpdated);
    expect(onPublication).toHaveBeenCalledWith(publicationUpdated);
    expect(onMetrics).not.toHaveBeenCalled();
    expect(onAny).toHaveBeenCalledTimes(1);
  });

  it('ignora JSON quebrado e evento fora do contrato', () => {
    const { client, source } = make();
    const handler = vi.fn();
    client.subscribeAll(handler);
    client.start();
    source().open();
    source().emit('metrics.updated', '{nao-json');
    source().emit('metrics.updated', { type: 'metrics.updated', workspaceId: 'não-é-uuid', at: AT });
    source().emit('publication.updated', { type: 'publication.updated', workspaceId: WS_HOME.id, at: AT });
    expect(handler).not.toHaveBeenCalled();
    source().emit('metrics.updated', metricsUpdated);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('cancelar a assinatura para de entregar', () => {
    const { client, source } = make();
    const handler = vi.fn();
    const unsubscribe = client.subscribe('metrics.updated', handler);
    client.start();
    source().open();
    unsubscribe();
    source().emit('metrics.updated', metricsUpdated);
    expect(handler).not.toHaveBeenCalled();
  });

  it('informa o estado da conexão e não chama onReconnect na primeira abertura', () => {
    const onReconnect = vi.fn();
    const onStatusChange = vi.fn();
    const { client, source } = make({ onReconnect, onStatusChange });
    expect(client.status).toBe('idle');
    client.start();
    expect(client.status).toBe('connecting');
    source().open();
    expect(client.status).toBe('open');
    expect(onStatusChange.mock.calls.map(([status]) => status as string)).toEqual(['connecting', 'open']);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('queda passageira: o navegador reconecta sozinho e onReconnect manda refazer as consultas', () => {
    const onReconnect = vi.fn();
    const { client, source } = make({ onReconnect });
    client.start();
    source().open();
    source().fail(false);
    expect(client.status).toBe('reconnecting');
    expect(FakeEventSource.instances).toHaveLength(1);
    source().open();
    expect(client.status).toBe('open');
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it('quando o navegador desiste, abre outra conexão depois da espera', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const backoff = vi.fn((attempt: number) => 1000 * (attempt + 1));
    const { client, source } = make({ onReconnect, backoff });
    client.start();
    source().open();
    source().fail(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[0]?.closed).toBe(true);

    // segunda falha seguida: espera maior
    source().fail(true);
    expect(backoff.mock.calls.map(([attempt]) => attempt)).toEqual([0, 1]);
    vi.advanceTimersByTime(2000);
    expect(FakeEventSource.instances).toHaveLength(3);
    source().open();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    // abriu: a contagem de tentativas recomeça
    source().fail(true);
    expect(backoff).toHaveBeenLastCalledWith(0);
  });

  it('falha antes da primeira abertura também tenta de novo, sem chamar onReconnect', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const { client, source } = make({ onReconnect });
    client.start();
    source().fail(true);
    vi.advanceTimersByTime(1000);
    expect(FakeEventSource.instances).toHaveLength(2);
    source().open();
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('nudge reabre na hora uma conexão encerrada e não mexe em uma conexão viva', () => {
    vi.useFakeTimers();
    const { client, source } = make();
    client.start();
    source().open();
    client.nudge();
    expect(FakeEventSource.instances).toHaveLength(1);
    source().fail(true);
    client.nudge();
    expect(FakeEventSource.instances).toHaveLength(2);
    // a espera agendada foi cancelada: não abre uma terceira
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('suspend fecha a conexão ao sair da página; nudge reabre e manda refazer as consultas', () => {
    const onReconnect = vi.fn();
    const onStatusChange = vi.fn();
    const { client, source } = make({ onReconnect, onStatusChange });
    client.start();
    const first = source();
    first.open();
    client.suspend();
    expect(first.closed).toBe(true);
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting');
    // sair de novo sem ter voltado não abre nem fecha nada
    client.suspend();
    expect(FakeEventSource.instances).toHaveLength(1);
    client.nudge();
    expect(FakeEventSource.instances).toHaveLength(2);
    source().open();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onStatusChange).toHaveBeenLastCalledWith('open');
  });

  it('suspend cancela a nova tentativa agendada e não faz nada com o cliente parado', () => {
    vi.useFakeTimers();
    const { client, source } = make();
    client.suspend();
    expect(FakeEventSource.instances).toHaveLength(0);
    client.start();
    source().open();
    source().fail(true);
    client.suspend();
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('stop fecha a conexão, cancela a espera e ignora eventos atrasados', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const { client, source } = make({ onReconnect });
    const handler = vi.fn();
    client.subscribeAll(handler);
    client.start();
    source().open();
    source().fail(true);
    client.stop();
    expect(source().closed).toBe(true);
    expect(client.status).toBe('idle');
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    client.nudge();
    expect(FakeEventSource.instances).toHaveLength(1);

    // começar de novo é uma conexão nova, não uma "reconexão"
    client.start();
    source().open();
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('start duas vezes mantém uma única conexão', () => {
    const { client } = make();
    client.start();
    client.start();
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('RealtimeClient e a área de trabalho escolhida pelo ADMIN', () => {
  const OTHER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  it('abre o fluxo informando a área escolhida na consulta (o EventSource não envia cabeçalhos)', () => {
    setSelectedWorkspaceId(OTHER);
    const { client, source } = make();
    client.start();
    expect(source().url).toBe(`${STREAM_PATH}?workspace=${OTHER}`);
  });

  it('syncWorkspace reabre só quando a área mudou, sem pedir para refazer as consultas', () => {
    const onReconnect = vi.fn();
    const { client, source } = make({ onReconnect });
    client.start();
    source().open();
    const first = source();

    client.syncWorkspace();
    expect(FakeEventSource.instances).toHaveLength(1);

    setSelectedWorkspaceId(OTHER);
    client.syncWorkspace();
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(first.closed).toBe(true);
    expect(source().url).toBe(`${STREAM_PATH}?workspace=${OTHER}`);
    source().open();
    expect(onReconnect).not.toHaveBeenCalled();

    setSelectedWorkspaceId(null);
    client.syncWorkspace();
    expect(source().url).toBe(STREAM_PATH);
  });

  it('syncWorkspace não abre nada com o cliente parado', () => {
    const { client } = make();
    setSelectedWorkspaceId(OTHER);
    client.syncWorkspace();
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});

describe('defaultBackoff', () => {
  it('cresce de 1s até o teto de 30s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(defaultBackoff)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});
