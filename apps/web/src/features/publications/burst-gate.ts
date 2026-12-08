/**
 * Leituras em rajada. Cada evento do tempo real refaz as consultas de `publications`, e o TanStack Query cancela
 * a leitura em andamento a cada novo pedido. Num lote grande chegam dezenas de eventos por segundo: sem cuidado,
 * a tela dispararia uma requisição por evento e só mostraria a resposta quando a rajada acabasse.
 *
 * Este portão mantém, para UMA consulta:
 *  - no máximo uma requisição em andamento e uma na espera; quem pede nesse meio-tempo compartilha a da espera
 *    (ela começa depois da atual, então já enxerga tudo o que mudou até ali);
 *  - um intervalo mínimo entre o início de duas requisições;
 *  - a resposta de uma requisição que todos deixaram de esperar porque outra já foi pedida (`onSuperseded`):
 *    a tela continua andando durante a rajada em vez de congelar até o fim dela.
 */
export interface BurstGateOptions<T> {
  /** Faz a requisição. */
  load: () => Promise<T>;
  /** Intervalo mínimo (ms) entre o início de duas requisições. */
  minGapMs: number;
  /** Resposta que ninguém mais esperava, mas que é mais nova do que a tela mostra. */
  onSuperseded: (data: T) => void;
  /** Relógio (só para testes). */
  now?: () => number;
}

interface Run {
  /** Sinais de cancelamento de quem espera esta requisição. */
  waiters: AbortSignal[];
  /** Começou antes de uma gravação: se ninguém a espera mais, a resposta é descartada. */
  stale: boolean;
}

const settle = (): void => undefined;

export class BurstGate<T> {
  private running: Run | null = null;
  /** A última requisição iniciada (terminada ou não): a da espera começa depois dela. */
  private lastStarted: Promise<unknown> = Promise.resolve();
  private queued: { run: Run; promise: Promise<T> } | null = null;
  private startedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: BurstGateOptions<T>) {}

  /** Pede uma leitura. `signal` é o cancelamento de QUEM pede; a requisição em si nunca é interrompida. */
  request(signal: AbortSignal): Promise<T> {
    if (this.queued) {
      this.queued.run.waiters.push(signal);
      return this.queued.promise;
    }
    const run: Run = { waiters: [signal], stale: false };
    if (!this.running && this.gapLeft() <= 0) return this.start(run);
    const promise = this.lastStarted
      .then(settle, settle)
      .then(() => {
        const wait = this.gapLeft();
        return wait > 0 ? new Promise<void>((resolve) => setTimeout(resolve, wait)) : undefined;
      })
      .then(() => this.start(run));
    this.queued = { run, promise };
    return promise;
  }

  /**
   * Chame depois de gravar na consulta uma resposta mais nova (ex.: o retorno de uma ação): a requisição que já
   * estava em andamento não pode voltar a tela para a situação anterior.
   */
  markRunningStale(): void {
    if (this.running) this.running.stale = true;
  }

  /** Relógio monotônico: mede intervalo, não hora do dia. */
  private now(): number {
    return this.options.now ? this.options.now() : performance.now();
  }

  private gapLeft(): number {
    return this.startedAt + this.options.minGapMs - this.now();
  }

  private start(run: Run): Promise<T> {
    if (this.queued?.run === run) this.queued = null;
    // Ninguém espera mais (a tela fechou enquanto aguardava a vez): não há por que ir ao servidor.
    if (run.waiters.every((signal) => signal.aborted)) {
      return Promise.reject(new DOMException('Leitura dispensada', 'AbortError'));
    }
    this.running = run;
    this.startedAt = this.now();
    const promise = this.options
      .load()
      .then((data) => {
        const superseded = this.queued !== null && run.waiters.every((signal) => signal.aborted);
        if (superseded && !run.stale) this.options.onSuperseded(data);
        return data;
      })
      .finally(() => {
        if (this.running === run) this.running = null;
      });
    this.lastStarted = promise;
    return promise;
  }
}
