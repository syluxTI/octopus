import { Injectable } from '@nestjs/common';
import { REDIS_NAMESPACES } from './redis.keys.js';
import { RedisService } from './redis.service.js';

/**
 * Guarda-volumes de vida curta (chaves `${REDIS_PREFIX}:tmp:<chave>`): valores que só podem ser usados UMA vez,
 * como o `state` do OAuth. `take` lê e apaga na mesma operação (GETDEL): duas requisições simultâneas com a
 * mesma chave nunca recebem o mesmo valor. Erros de conexão com o Redis sobem para quem chamou.
 */
@Injectable()
export class EphemeralStore {
  constructor(private readonly redis: RedisService) {}

  /** Guarda `value` (serializável em JSON) por `ttlSeconds`, substituindo o que houver na chave. */
  async put(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds < 1)
      throw new Error('ttlSeconds deve ser de pelo menos 1 segundo');
    const raw = JSON.stringify(value);
    if (raw === undefined) throw new Error('Valor não serializável em JSON');
    await this.redis.client.set(this.fullKey(key), raw, 'EX', Math.ceil(ttlSeconds));
  }

  /** Lê e apaga de forma atômica. `null` = não existe, venceu ou já foi retirado. */
  async take<T>(key: string): Promise<T | null> {
    const raw = await this.redis.client.getdel(this.fullKey(key));
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private fullKey(key: string): string {
    return this.redis.key(REDIS_NAMESPACES.ephemeral, key);
  }
}
