/**
 * Montagem de chaves e canais do Redis. Toda chave do Octopus começa com `${REDIS_PREFIX}:` e, em seguida, o
 * espaço do serviço que a criou (cache, lock, rate, tmp), o que impede colisões entre os serviços e permite
 * apagar tudo de um ambiente/teste pelo prefixo.
 */

/** Espaços de nomes usados pelos serviços de infra/redis. */
export const REDIS_NAMESPACES = {
  cache: 'cache',
  lock: 'lock',
  rate: 'rate',
  ephemeral: 'tmp',
} as const;
export type RedisNamespace = (typeof REDIS_NAMESPACES)[keyof typeof REDIS_NAMESPACES];

/** Canal (pub/sub) dos eventos de tempo real, sem o prefixo. */
export const REALTIME_CHANNEL_NAME = 'realtime';

const MAX_KEY_LENGTH = 512;

/** Junta as partes com ":" e recusa partes vazias ou com espaços/quebras de linha (erro de programação). */
export function joinRedisKey(prefix: string, ...parts: string[]): string {
  if (parts.length === 0) throw new Error('Chave do Redis sem nome');
  for (const part of parts) {
    if (typeof part !== 'string' || part.length === 0) throw new Error('Chave do Redis com parte vazia');
    if (/[\s\0]/.test(part)) throw new Error('Chave do Redis não pode conter espaços nem quebras de linha');
  }
  const key = [prefix, ...parts].join(':');
  if (key.length > MAX_KEY_LENGTH) throw new Error(`Chave do Redis longa demais (${key.length} caracteres)`);
  return key;
}

/** Escapa os curingas do padrão glob do Redis (MATCH do SCAN): `*`, `?`, `[`, `]` e `\`. */
export function escapeRedisGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, (char) => `\\${char}`);
}
