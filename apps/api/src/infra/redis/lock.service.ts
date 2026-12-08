import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { REDIS_NAMESPACES } from './redis.keys.js';
import { RedisService } from './redis.service.js';

/** Apaga a trava só se ela ainda for de quem a pegou (compara o token e apaga, de forma atômica). */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/** Renova o prazo da trava só se ela ainda for de quem a pegou. */
const EXTEND_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;

export interface WithLockOptions {
  /**
   * Renova a trava a cada `ttlMs / 3` enquanto `fn` roda (use quando `fn` pode demorar mais que `ttlMs`).
   * Se o processo morrer, a trava vence sozinha em até `ttlMs`.
   */
  autoExtend?: boolean;
}

/**
 * Travas distribuídas no Redis (chaves `${REDIS_PREFIX}:lock:<nome>`): `SET NX PX` com token aleatório.
 * Exclusão mútua entre processos (agendador, renovação de token de uma conta...). Erros de conexão com o
 * Redis SOBEM: sem Redis não há como garantir exclusividade, e quem chama decide o que fazer.
 */
@Injectable()
export class LockService {
  private readonly logger = new Logger(LockService.name);

  constructor(private readonly redis: RedisService) {}

  /** Tenta pegar a trava por `ttlMs`. Devolve o token (guarde para liberar) ou `null` se já está com outro. */
  async acquire(name: string, ttlMs: number): Promise<string | null> {
    const token = randomUUID();
    const reply = await this.redis.client.set(this.fullKey(name), token, 'PX', normalizeTtl(ttlMs), 'NX');
    return reply === 'OK' ? token : null;
  }

  /** Libera a trava se o token ainda for o dono. `false` = já tinha vencido ou está com outro. */
  async release(name: string, token: string): Promise<boolean> {
    const reply = await this.redis.client.eval(RELEASE_SCRIPT, 1, this.fullKey(name), token);
    return reply === 1;
  }

  /** Redefine o prazo da trava para `ttlMs` a partir de agora, se o token ainda for o dono. */
  async extend(name: string, token: string, ttlMs: number): Promise<boolean> {
    const reply = await this.redis.client.eval(
      EXTEND_SCRIPT,
      1,
      this.fullKey(name),
      token,
      normalizeTtl(ttlMs),
    );
    return reply === 1;
  }

  /**
   * Executa `fn` com a trava e a libera ao final (mesmo com erro). Devolve o resultado de `fn` ou `undefined`
   * quando a trava está com outro (nesse caso `fn` NÃO é chamada).
   */
  async withLock<T>(
    name: string,
    ttlMs: number,
    fn: () => Promise<T>,
    options: WithLockOptions = {},
  ): Promise<T | undefined> {
    const token = await this.acquire(name, ttlMs);
    if (token === null) return undefined;

    let timer: NodeJS.Timeout | undefined;
    if (options.autoExtend) {
      timer = setInterval(
        () => {
          this.extend(name, token, ttlMs).then(
            (ok) => {
              if (!ok) this.logger.warn(`A trava "${name}" foi perdida durante a execução.`);
            },
            (error: unknown) => {
              this.logger.warn(`Falha ao renovar a trava "${name}": ${describe(error)}`);
            },
          );
        },
        Math.max(Math.floor(ttlMs / 3), 100),
      );
      timer.unref();
    }

    try {
      return await fn();
    } finally {
      if (timer) clearInterval(timer);
      try {
        await this.release(name, token);
      } catch (error) {
        // A trava vence sozinha em até ttlMs; o resultado de `fn` não pode se perder por isso.
        this.logger.warn(`Falha ao liberar a trava "${name}": ${describe(error)}`);
      }
    }
  }

  private fullKey(name: string): string {
    return this.redis.key(REDIS_NAMESPACES.lock, name);
  }
}

function normalizeTtl(ttlMs: number): number {
  if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new Error('ttlMs deve ser de pelo menos 1 milissegundo');
  return Math.ceil(ttlMs);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
