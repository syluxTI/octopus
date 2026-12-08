import { describe, expect, it, vi } from 'vitest';
import { BurstGate } from './burst-gate';

/** Requisição de mentira: o teste decide quando cada uma responde. */
function setup(minGapMs = 0) {
  const pending: { resolve: (value: string) => void; reject: (reason: unknown) => void }[] = [];
  const superseded: string[] = [];
  let clock = 1_000;
  const load = vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  const gate = new BurstGate<string>({
    load,
    minGapMs,
    onSuperseded: (data) => superseded.push(data),
    now: () => clock,
  });
  return {
    gate,
    load,
    superseded,
    respond: (index: number, value: string) => pending[index]?.resolve(value),
    fail: (index: number, reason: unknown) => pending[index]?.reject(reason),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const live = () => new AbortController();

describe('BurstGate — leituras em rajada', () => {
  it('parado, começa a requisição na hora e entrega a resposta', async () => {
    const { gate, load, respond, superseded } = setup();
    const result = gate.request(live().signal);
    expect(load).toHaveBeenCalledTimes(1);
    respond(0, 'a');
    await expect(result).resolves.toBe('a');
    expect(superseded).toEqual([]);
  });

  it('com uma requisição em andamento, todos os pedidos seguintes compartilham UMA requisição na espera', async () => {
    const { gate, load, respond } = setup();
    const first = gate.request(live().signal);
    const second = gate.request(live().signal);
    const third = gate.request(live().signal);
    const fourth = gate.request(live().signal);
    expect(second).toBe(third);
    expect(third).toBe(fourth);
    // a da espera só começa depois que a atual termina
    await flush();
    expect(load).toHaveBeenCalledTimes(1);

    respond(0, 'a');
    await expect(first).resolves.toBe('a');
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    respond(1, 'b');
    await expect(second).resolves.toBe('b');
    await expect(fourth).resolves.toBe('b');
  });

  it('quem pede depois que a da espera começou ganha uma nova (enxerga o que mudou depois)', async () => {
    const { gate, load, respond } = setup();
    void gate.request(live().signal);
    const second = gate.request(live().signal);
    respond(0, 'a');
    await flush();
    expect(load).toHaveBeenCalledTimes(2);

    const third = gate.request(live().signal);
    expect(third).not.toBe(second);
    respond(1, 'b');
    await flush();
    expect(load).toHaveBeenCalledTimes(3);
    respond(2, 'c');
    await expect(third).resolves.toBe('c');
  });

  it('respeita o intervalo mínimo entre o início de duas requisições', async () => {
    const { gate, load, respond, advance } = setup(40);
    const first = gate.request(live().signal);
    respond(0, 'a');
    await first;

    // parado, mas a última começou há menos de 40 ms: espera o que falta
    advance(10);
    const second = gate.request(live().signal);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    advance(40);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    respond(1, 'b');
    await expect(second).resolves.toBe('b');

    // passado o intervalo, começa na hora
    advance(100);
    void gate.request(live().signal);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('aproveita a resposta que todos deixaram de esperar porque outra leitura já foi pedida', async () => {
    const { gate, respond, superseded } = setup();
    const abandoned = new AbortController();
    void gate.request(abandoned.signal).catch(() => undefined);
    // chega um evento: o pedido anterior é cancelado e outro entra na espera
    abandoned.abort();
    const next = gate.request(live().signal);

    respond(0, 'a');
    await flush();
    expect(superseded).toEqual(['a']);
    respond(1, 'b');
    await expect(next).resolves.toBe('b');
    // a última resposta chega a quem pediu: não é "aproveitada" de novo
    expect(superseded).toEqual(['a']);
  });

  it('não aproveita a resposta de quem só desistiu (sem outra leitura pedida)', async () => {
    const { gate, respond, superseded } = setup();
    const abandoned = new AbortController();
    void gate.request(abandoned.signal).catch(() => undefined);
    abandoned.abort();
    respond(0, 'a');
    await flush();
    expect(superseded).toEqual([]);
  });

  it('depois de uma gravação, a requisição que já estava em andamento não volta a tela para trás', async () => {
    const { gate, respond, superseded } = setup();
    const abandoned = new AbortController();
    void gate.request(abandoned.signal).catch(() => undefined);
    gate.markRunningStale();
    abandoned.abort();
    const next = gate.request(live().signal);

    respond(0, 'antiga');
    await flush();
    expect(superseded).toEqual([]);
    respond(1, 'nova');
    await expect(next).resolves.toBe('nova');
  });

  it('se ninguém mais espera quando chega a vez, a requisição da espera nem sai', async () => {
    const { gate, load, respond } = setup();
    void gate.request(live().signal);
    const waiting = new AbortController();
    const queued = gate.request(waiting.signal);
    waiting.abort();
    respond(0, 'a');
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(load).toHaveBeenCalledTimes(1);

    // e o portão continua funcionando
    const again = gate.request(live().signal);
    expect(load).toHaveBeenCalledTimes(2);
    respond(1, 'b');
    await expect(again).resolves.toBe('b');
  });

  it('uma falha chega a quem pediu e não trava as próximas leituras', async () => {
    const { gate, load, fail, respond } = setup();
    const first = gate.request(live().signal);
    const second = gate.request(live().signal);
    fail(0, new Error('fora do ar'));
    await expect(first).rejects.toThrow('fora do ar');
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    respond(1, 'b');
    await expect(second).resolves.toBe('b');
  });
});
