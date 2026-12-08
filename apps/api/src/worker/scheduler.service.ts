import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { LockService } from '../infra/redis/lock.service.js';

export interface ScheduledJob {
  /** Nome único (letras minúsculas, números, "-", "." e ":"). Vira o nome da trava: `scheduler:<name>`. */
  name: string;
  /** De quanto em quanto tempo o job roda (uma vez por intervalo, somadas TODAS as instâncias do worker). */
  intervalSeconds: number;
  /**
   * Prazo da trava enquanto o job roda (renovada sozinha durante a execução). É o tempo que as outras
   * instâncias esperam para assumir se esta morrer no meio. Padrão: 30 s.
   */
  lockTtlSeconds?: number;
  run: () => Promise<void>;
}

export interface ScheduledJobHandle {
  readonly name: string;
  /** Para o job e espera a execução em andamento terminar. Idempotente. */
  stop(): Promise<void>;
}

interface JobState {
  job: ScheduledJob;
  intervalMs: number;
  lockTtlMs: number;
  timers: Set<NodeJS.Timeout>;
  running: Promise<void> | undefined;
  stopped: boolean;
  lockFailing: boolean;
}

const JOB_NAME_PATTERN = /^[a-z0-9][a-z0-9.:-]{0,63}$/;
const DEFAULT_LOCK_TTL_SECONDS = 30;
/** Espera máxima, no encerramento, pela execução em andamento de cada job. */
const STOP_TIMEOUT_MS = 20_000;

/**
 * Agendador do worker: executa jobs periódicos (colocar entregas vencidas na fila, coletar métricas, renovar
 * tokens...). Só age quando `config.runsWorker`; em processos só de API, `registerJob` apenas guarda o job.
 *
 * Garantias:
 *  - UMA instância por vez: cada execução pega a trava distribuída `scheduler:<name>` (renovada enquanto roda).
 *  - UMA execução por intervalo entre todas as instâncias: ao terminar, a trava é mantida até o fim do
 *    intervalo, então com vários workers o job não roda mais vezes do que o configurado.
 *  - Nunca sobrepõe: um tique que chega com a execução anterior em andamento é ignorado.
 *  - Erros de `run` (e do Redis) vão para o log e não derrubam o processo; o próximo tique tenta de novo.
 *  - No encerramento, para de agendar e espera a execução em andamento.
 *
 * O primeiro tique acontece logo após a subida (sem esperar um intervalo inteiro).
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private readonly jobs = new Map<string, JobState>();
  private started = false;
  private destroyed = false;

  constructor(
    private readonly config: AppConfig,
    private readonly locks: LockService,
  ) {}

  registerJob(job: ScheduledJob): ScheduledJobHandle {
    if (!JOB_NAME_PATTERN.test(job.name)) throw new Error(`Nome de job inválido: "${job.name}"`);
    if (this.jobs.has(job.name)) throw new Error(`Job "${job.name}" já registrado`);
    if (!Number.isFinite(job.intervalSeconds) || job.intervalSeconds <= 0) {
      throw new Error(`Job "${job.name}": intervalSeconds deve ser maior que zero`);
    }
    const lockTtlSeconds = job.lockTtlSeconds ?? DEFAULT_LOCK_TTL_SECONDS;
    if (!Number.isFinite(lockTtlSeconds) || lockTtlSeconds <= 0) {
      throw new Error(`Job "${job.name}": lockTtlSeconds deve ser maior que zero`);
    }
    const state: JobState = {
      job,
      intervalMs: Math.round(job.intervalSeconds * 1000),
      lockTtlMs: Math.round(lockTtlSeconds * 1000),
      timers: new Set(),
      running: undefined,
      stopped: false,
      lockFailing: false,
    };
    this.jobs.set(job.name, state);
    if (this.started) this.arm(state);
    return { name: job.name, stop: () => this.stopJob(state) };
  }

  /** Nomes dos jobs registrados (diagnóstico e testes). */
  get jobNames(): string[] {
    return [...this.jobs.keys()];
  }

  onApplicationBootstrap(): void {
    if (!this.config.runsWorker || this.destroyed) return;
    this.started = true;
    for (const state of this.jobs.values()) this.arm(state);
    if (this.jobs.size > 0) this.logger.log(`Agendador no ar: ${this.jobNames.join(', ')}`);
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.started = false;
    await Promise.all([...this.jobs.values()].map((state) => this.stopJob(state)));
  }

  private arm(state: JobState): void {
    if (state.stopped || state.timers.size > 0) return;
    const first = setTimeout(() => {
      state.timers.delete(first);
      this.tick(state);
    }, 0);
    const recurring = setInterval(() => this.tick(state), state.intervalMs);
    for (const timer of [first, recurring]) {
      timer.unref();
      state.timers.add(timer);
    }
  }

  private tick(state: JobState): void {
    if (state.stopped || state.running) return;
    const running = this.execute(state).finally(() => {
      if (state.running === running) state.running = undefined;
    });
    state.running = running;
  }

  private async execute(state: JobState): Promise<void> {
    const { job, intervalMs, lockTtlMs } = state;
    const lockName = `scheduler:${job.name}`;
    const startedAt = Date.now();

    let token: string | null;
    try {
      token = await this.locks.acquire(lockName, lockTtlMs);
    } catch (error) {
      if (!state.lockFailing) {
        state.lockFailing = true;
        this.logger.error(
          `Job "${job.name}" não rodou: trava indisponível (${describe(error)}). Seguirá tentando.`,
        );
      }
      return;
    }
    if (state.lockFailing) {
      state.lockFailing = false;
      this.logger.log(`Job "${job.name}": trava disponível de novo.`);
    }
    if (token === null) return; // outra instância rodou (ou está rodando) neste intervalo

    const heldToken = token;
    const renew = setInterval(
      () => {
        this.locks.extend(lockName, heldToken, lockTtlMs).catch(() => undefined);
      },
      Math.max(Math.floor(lockTtlMs / 3), 100),
    );
    renew.unref();

    try {
      await job.run();
    } catch (error) {
      this.logger.error(
        `Job "${job.name}" falhou: ${describe(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    } finally {
      clearInterval(renew);
      // Segura a trava até pouco antes do próximo tique desta instância: nenhuma outra roda neste intervalo.
      const margin = Math.min(1_000, intervalMs * 0.2);
      const leaseMs = Math.floor(intervalMs - (Date.now() - startedAt) - margin);
      try {
        if (leaseMs > 0) await this.locks.extend(lockName, heldToken, leaseMs);
        else await this.locks.release(lockName, heldToken);
      } catch (error) {
        this.logger.warn(
          `Job "${job.name}": falha ao devolver a trava (${describe(error)}). Ela vence sozinha.`,
        );
      }
    }
  }

  private async stopJob(state: JobState): Promise<void> {
    state.stopped = true;
    for (const timer of state.timers) clearTimeout(timer); // clearTimeout também cancela setInterval
    state.timers.clear();
    if (this.jobs.get(state.job.name) === state) this.jobs.delete(state.job.name);
    const { running } = state;
    if (!running) return;
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      running.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!finished) this.logger.warn(`Job "${state.job.name}" ainda em execução no encerramento.`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
