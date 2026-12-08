import { describe, expect, it } from 'vitest';
import { sanitizeMeta, sanitizeMetaObject } from './audit-sanitize.js';

describe('saneamento do meta da auditoria', () => {
  it('descarta chaves sensíveis em qualquer profundidade', () => {
    const result = sanitizeMetaObject({
      reason: 'ok',
      password: 'segredo',
      newPassword: 'segredo',
      senhaInicial: 'segredo',
      accessToken: 'segredo',
      refresh_token: 'segredo',
      csrfToken: 'segredo',
      passwordHash: 'segredo',
      authorization: 'Bearer segredo',
      cookie: 'segredo',
      client_secret: 'segredo',
      clientSecret: 'segredo',
      secretEnc: 'segredo',
      apiKey: 'segredo',
      api_key: 'segredo',
      code: 'segredo',
      state: 'segredo',
      nested: { token: 'segredo', kept: 1, deeper: [{ secret: 'segredo', kept: true }] },
    });
    expect(result).toEqual({ reason: 'ok', nested: { kept: 1, deeper: [{ kept: true }] } });
    expect(JSON.stringify(result)).not.toContain('segredo');
  });

  it('normaliza tipos e limita tamanho e profundidade', () => {
    const date = new Date('2026-12-02T20:00:00.000Z');
    expect(sanitizeMeta({ at: date, big: 10n, nan: Number.NaN, gone: undefined, none: null })).toEqual({
      at: '2026-12-02T20:00:00.000Z',
      big: '10',
      nan: null,
      none: null,
    });
    const long = sanitizeMeta('x'.repeat(600)) as string;
    expect(long).toHaveLength(501);
    expect(sanitizeMeta({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({
      a: { b: { c: { d: '[omitido]' } } },
    });
    expect(sanitizeMeta(() => 1)).toBe('[omitido]');
  });

  it('sem nada aproveitável devolve null (coluna fica vazia)', () => {
    expect(sanitizeMetaObject(undefined)).toBeNull();
    expect(sanitizeMetaObject({})).toBeNull();
    expect(sanitizeMetaObject({ password: 'x', token: 'y' })).toBeNull();
  });
});
