import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { REDIS_NAMESPACES } from './redis.keys.js';
import { RedisService } from './redis.service.js';

export interface RateResult {
  /** `hit`: a chamada coube no limite e foi contada. `peek`: uma chamada agora caberia. */
  allowed: boolean;
  /** Quantas chamadas ainda cabem na janela (já descontada esta, quando contada). */
  remaining: number;
  /**
   * Quando a chamada mais antiga da janela deixa de contar, isto é, quando abre a próxima vaga
   * (com `allowed: false`, é a hora de tentar de novo). Com a janela vazia, é o instante atual.
   */
  resetAt: Date;
}

/**
 * Janela deslizante exata: um ZSET por chave guarda o instante de cada chamada contada.
 * Usa o relógio do Redis (TIME), então API e worker em máquinas diferentes enxergam a mesma janela.
 *   KEYS[1] chave · ARGV[1] janela em ms · ARGV[2] limite · ARGV[3] "1" conta a chamada / "0" só consulta
 *   ARGV[4] identificador único da chamada
 * Devolve { contada (0/1), chamadas na janela, instante da mais antiga em ms (ou -1), agora em ms }.
 */
const RATE_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
local counted = 0
if ARGV[3] == '1' and count < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[1], window)
  count = count + 1
  counted = 1
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local oldestAt = -1
if oldest[2] then oldestAt = tonumber(oldest[2]) end
return { counted, count, oldestAt, now }`;

/** Resposta do script: [contada, chamadas na janela, instante da mais antiga (ms) ou -1, agora (ms)]. */
export type RateScriptReply = [counted: number, count: number, oldestAt: number, now: number];

/** Converte a resposta do script em `RateResult` (função pura, testada à parte). */
export function toRateResult(
  mode: 'hit' | 'peek',
  limit: number,
  windowSeconds: number,
  reply: RateScriptReply,
): RateResult {
  const [counted, count, oldestAt, now] = reply;
  return {
    allowed: mode === 'hit' ? counted === 1 : count < limit,
    remaining: Math.max(0, limit - count),
    resetAt: new Date(oldestAt < 0 ? now : oldestAt + windowSeconds * 1000),
  };
}

/**
 * Contadores de limite de chamadas (chaves `${REDIS_PREFIX}:rate:<chave>`), em JANELA DESLIZANTE: nunca mais
 * que `limit` chamadas em qualquer intervalo de `windowSeconds`. É o modelo dos limites das redes
 * ("N publicações a cada 24 horas corridas").
 *
 * Chamadas recusadas NÃO são contadas: insistir enquanto o limite está estourado não adia a liberação.
 * Erros de conexão com o Redis sobem para quem chamou.
 */
@Injectable()
export class RateCounterService {
  constructor(private readonly redis: RedisService) {}

  /** Conta uma chamada se couber no limite. */
  async hit(key: string, limit: number, windowSeconds: number): Promise<RateResult> {
    return this.run('hit', key, limit, windowSeconds);
  }

  /** Consulta a situação sem contar nada. */
  async peek(key: string, limit: number, windowSeconds: number): Promise<RateResult> {
    return this.run('peek', key, limit, windowSeconds);
  }

  /** Zera o contador (ex.: a rede informou que o limite foi liberado). */
  async reset(key: string): Promise<void> {
    await this.redis.client.unlink(this.fullKey(key));
  }

  private async run(
    mode: 'hit' | 'peek',
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateResult> {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('limit deve ser um inteiro maior que zero');
    if (!Number.isFinite(windowSeconds) || windowSeconds <= 0)
      throw new Error('windowSeconds deve ser maior que zero');
    const reply = (await this.redis.client.eval(
      RATE_SCRIPT,
      1,
      this.fullKey(key),
      Math.ceil(windowSeconds * 1000),
      limit,
      mode === 'hit' ? '1' : '0',
      randomUUID(),
    )) as RateScriptReply;
    return toRateResult(mode, limit, windowSeconds, reply);
  }

  private fullKey(key: string): string {
    return this.redis.key(REDIS_NAMESPACES.rate, key);
  }
}
