import { describe, expect, it } from 'vitest';
import { type RateScriptReply, toRateResult } from './rate-counter.service.js';
import { escapeRedisGlob, joinRedisKey, REDIS_NAMESPACES } from './redis.keys.js';

describe('chaves do Redis', () => {
  it('toda chave começa com o prefixo do ambiente e junta as partes com ":"', () => {
    expect(joinRedisKey('octopus', 'cache', 'dashboard', 'abc')).toBe('octopus:cache:dashboard:abc');
    expect(joinRedisKey('test-x', 'realtime')).toBe('test-x:realtime');
    // Partes já compostas são mantidas como vieram.
    expect(joinRedisKey('octopus', REDIS_NAMESPACES.lock, 'scheduler:publicar')).toBe(
      'octopus:lock:scheduler:publicar',
    );
  });

  it('cada serviço tem o seu espaço de nomes', () => {
    const spaces = Object.values(REDIS_NAMESPACES);
    expect(new Set(spaces).size).toBe(spaces.length);
    expect(spaces).toEqual(expect.arrayContaining(['cache', 'lock', 'rate', 'tmp']));
  });

  it('recusa chave sem nome, parte vazia, espaços, quebras de linha e chave longa demais', () => {
    expect(() => joinRedisKey('octopus')).toThrow();
    expect(() => joinRedisKey('octopus', 'cache', '')).toThrow();
    expect(() => joinRedisKey('octopus', 'com espaço')).toThrow();
    expect(() => joinRedisKey('octopus', 'linha\nnova')).toThrow();
    expect(() => joinRedisKey('octopus', 'x'.repeat(600))).toThrow();
  });

  it('escapa os curingas do padrão do SCAN', () => {
    expect(escapeRedisGlob('dashboard:*')).toBe('dashboard:\\*');
    expect(escapeRedisGlob('a?b[c]d\\e')).toBe('a\\?b\\[c\\]d\\\\e');
    expect(escapeRedisGlob('sem-curinga:123')).toBe('sem-curinga:123');
  });
});

describe('contador de chamadas: interpretação da resposta do script', () => {
  const NOW = 1_800_000_000_000;
  const reply = (counted: number, count: number, oldestAt: number): RateScriptReply => [
    counted,
    count,
    oldestAt,
    NOW,
  ];

  it('hit contado: permitido, desconta do restante e a vaga reabre quando a chamada mais antiga sai da janela', () => {
    const result = toRateResult('hit', 5, 60, reply(1, 3, NOW - 20_000));
    expect(result).toEqual({ allowed: true, remaining: 2, resetAt: new Date(NOW + 40_000) });
  });

  it('hit recusado: não permitido, restante zero e resetAt = hora de tentar de novo', () => {
    const result = toRateResult('hit', 5, 60, reply(0, 5, NOW - 59_000));
    expect(result).toEqual({ allowed: false, remaining: 0, resetAt: new Date(NOW + 1_000) });
  });

  it('a última vaga é permitida e deixa o restante em zero', () => {
    expect(toRateResult('hit', 2, 10, reply(1, 2, NOW - 5_000))).toMatchObject({
      allowed: true,
      remaining: 0,
    });
  });

  it('peek: permitido enquanto houver vaga, sem depender de ter contado', () => {
    expect(toRateResult('peek', 5, 60, reply(0, 4, NOW - 1_000))).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(toRateResult('peek', 5, 60, reply(0, 5, NOW - 1_000))).toMatchObject({
      allowed: false,
      remaining: 0,
    });
  });

  it('janela vazia: tudo disponível e resetAt = agora', () => {
    expect(toRateResult('peek', 3, 60, reply(0, 0, -1))).toEqual({
      allowed: true,
      remaining: 3,
      resetAt: new Date(NOW),
    });
  });

  it('o restante nunca fica negativo (limite reduzido com a janela já cheia)', () => {
    expect(toRateResult('hit', 2, 60, reply(0, 7, NOW - 1_000)).remaining).toBe(0);
  });

  it('aceita janela fracionária', () => {
    expect(toRateResult('hit', 1, 0.5, reply(1, 1, NOW)).resetAt).toEqual(new Date(NOW + 500));
  });
});
