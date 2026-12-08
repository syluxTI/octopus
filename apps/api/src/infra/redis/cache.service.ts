import { Injectable, Logger } from '@nestjs/common';
import { escapeRedisGlob, REDIS_NAMESPACES } from './redis.keys.js';
import { RedisService } from './redis.service.js';

const SCAN_COUNT = 250;

/**
 * Cache em JSON sobre o Redis (chaves `${REDIS_PREFIX}:cache:<chave>`).
 *
 * É "melhor esforço": NUNCA lança por causa do Redis. Com o Redis fora do ar a leitura devolve `null`
 * (como se não houvesse cache), a gravação e a remoção viram um aviso no log e `wrap` chama o `loader`.
 * Por isso todo valor tem prazo (`ttlSeconds`): uma invalidação perdida se corrige sozinha.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(private readonly redis: RedisService) {}

  /** Valor guardado ou `null` (ausente, vencido, ilegível ou Redis indisponível). */
  async getJson<T>(key: string): Promise<T | null> {
    let raw: string | null;
    try {
      raw = await this.redis.client.get(this.fullKey(key));
    } catch (error) {
      this.warn('ler', key, error);
      return null;
    }
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  /** Guarda `value` (serializável em JSON) por `ttlSeconds`. `undefined` não é guardado. */
  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const raw = JSON.stringify(value);
    if (raw === undefined) return;
    try {
      await this.redis.client.set(this.fullKey(key), raw, 'EX', normalizeTtl(ttlSeconds));
    } catch (error) {
      this.warn('gravar', key, error);
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.client.unlink(...keys.map((key) => this.fullKey(key)));
    } catch (error) {
      this.warn('apagar', keys.join(', '), error);
    }
  }

  /**
   * Devolve o valor em cache ou, se não houver, chama `loader`, guarda o resultado por `ttlSeconds` e o devolve.
   * Resultados `null`/`undefined` não são guardados. Erros do `loader` sobem para quem chamou.
   */
  async wrap<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const cached = await this.getJson<T>(key);
    if (cached !== null) return cached;
    const fresh = await loader();
    if (fresh !== null && fresh !== undefined) await this.setJson(key, fresh, ttlSeconds);
    return fresh;
  }

  /**
   * Apaga todas as chaves de cache que começam com `prefix` (ex.: `dashboard:<workspaceId>:`).
   * Percorre com SCAN (nunca KEYS) e devolve quantas chaves apagou.
   */
  async invalidatePrefix(prefix: string): Promise<number> {
    if (prefix.length === 0) throw new Error('invalidatePrefix exige um prefixo');
    const match = `${escapeRedisGlob(this.fullKey(prefix))}*`;
    let removed = 0;
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.client.scan(cursor, 'MATCH', match, 'COUNT', SCAN_COUNT);
        cursor = next;
        if (keys.length > 0) removed += await this.redis.client.unlink(...keys);
      } while (cursor !== '0');
    } catch (error) {
      this.warn('invalidar', `${prefix}*`, error);
    }
    return removed;
  }

  private fullKey(key: string): string {
    return this.redis.key(REDIS_NAMESPACES.cache, key);
  }

  private warn(action: string, key: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`Cache indisponível ao ${action} "${key}": ${reason}`);
  }
}

function normalizeTtl(ttlSeconds: number): number {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 1)
    throw new Error('ttlSeconds deve ser de pelo menos 1 segundo');
  return Math.ceil(ttlSeconds);
}
