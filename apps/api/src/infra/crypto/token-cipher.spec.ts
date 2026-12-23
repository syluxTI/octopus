import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import { parseTokenKeys, TokenCipher, TokenCipherError } from './token-cipher.js';

const key = (): string => randomBytes(32).toString('base64');
const K1 = `k1:${key()}`;
const K2 = `k2:${key()}`;

function cipherWith(keys: string): TokenCipher {
  return new TokenCipher(
    new AppConfig(
      loadEnv({ DATABASE_URL: 'postgresql://octopus:octopus@127.0.0.1:1/x', TOKEN_ENCRYPTION_KEYS: keys }),
    ),
  );
}

/** Captura o erro lançado para conferir o código. */
function errorOf(fn: () => unknown): TokenCipherError {
  try {
    fn();
  } catch (error) {
    if (error instanceof TokenCipherError) return error;
    throw error;
  }
  throw new Error('era esperado um TokenCipherError');
}

describe('parseTokenKeys', () => {
  it('lê uma ou várias chaves, na ordem', () => {
    const keys = parseTokenKeys(`${K1}, ${K2}`);
    expect(keys.map((item) => item.id)).toEqual(['k1', 'k2']);
    expect(keys.every((item) => item.key.length === 32)).toBe(true);
  });

  it('recusa chave com tamanho errado, id inválido, id repetido e lista vazia', () => {
    expect(errorOf(() => parseTokenKeys(`k1:${randomBytes(16).toString('base64')}`)).code).toBe(
      'INVALID_KEYS',
    );
    expect(errorOf(() => parseTokenKeys(`k.1:${key()}`)).code).toBe('INVALID_KEYS');
    expect(errorOf(() => parseTokenKeys(`:${key()}`)).code).toBe('INVALID_KEYS');
    expect(errorOf(() => parseTokenKeys('sem-separador')).code).toBe('INVALID_KEYS');
    expect(errorOf(() => parseTokenKeys(`${K1},k1:${key()}`)).code).toBe('INVALID_KEYS');
    expect(errorOf(() => parseTokenKeys('')).code).toBe('INVALID_KEYS');
  });

  it('a mensagem de erro não revela o material da chave', () => {
    const secret = randomBytes(16).toString('base64');
    expect(errorOf(() => parseTokenKeys(`k1:${secret}`)).message).not.toContain(secret);
  });
});

describe('TokenCipher', () => {
  it('cifra e decifra, inclusive texto vazio, acentos e tokens longos', () => {
    const cipher = cipherWith(K1);
    for (const plain of ['', 'EAAB-token-de-acesso', 'ação ✓ 日本語', 'x'.repeat(8_192)]) {
      expect(cipher.decrypt(cipher.encrypt(plain))).toBe(plain);
    }
  });

  it('envelope v1.<idDaChave>.<iv>.<cifrado>.<tag> em base64url, com IV de 12 bytes e tag de 16', () => {
    const envelope = cipherWith(K1).encrypt('segredo');
    const parts = envelope.split('.');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe('k1');
    expect(Buffer.from(parts[2] as string, 'base64url')).toHaveLength(12);
    expect(Buffer.from(parts[4] as string, 'base64url')).toHaveLength(16);
    expect(envelope).toMatch(/^v1\.k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(envelope).not.toContain('segredo');
  });

  it('IV aleatório: o mesmo texto gera envelopes diferentes', () => {
    const cipher = cipherWith(K1);
    const envelopes = new Set(Array.from({ length: 50 }, () => cipher.encrypt('mesmo texto')));
    expect(envelopes.size).toBe(50);
  });

  it('troca de chave: a primeira cifra, todas decifram, e needsRotation aponta os envelopes antigos', () => {
    const before = cipherWith(K1);
    const old = before.encrypt('token antigo');
    expect(before.needsRotation(old)).toBe(false);

    const after = cipherWith(`${K2},${K1}`);
    expect(after.primaryKeyId).toBe('k2');
    expect(after.decrypt(old)).toBe('token antigo');
    expect(after.needsRotation(old)).toBe(true);

    const rotated = after.encrypt(after.decrypt(old));
    expect(rotated.startsWith('v1.k2.')).toBe(true);
    expect(after.needsRotation(rotated)).toBe(false);
    expect(after.decrypt(rotated)).toBe('token antigo');
  });

  it('chave ausente: erro claro UNKNOWN_KEY com o id da chave', () => {
    const envelope = cipherWith(K1).encrypt('x');
    const error = errorOf(() => cipherWith(K2).decrypt(envelope));
    expect(error.code).toBe('UNKNOWN_KEY');
    expect(error.message).toContain('"k1"');
  });

  it('conteúdo adulterado (cifrado, tag, IV ou id da chave) é recusado com TAMPERED', () => {
    const cipher = cipherWith(`${K1},${K2}`);
    const envelope = cipher.encrypt('conteúdo íntegro');
    const [version, keyId, iv, data, tag] = envelope.split('.') as [string, string, string, string, string];
    const flip = (text: string): string => {
      const bytes = Buffer.from(text, 'base64url');
      bytes[0] = (bytes[0] as number) ^ 0x01;
      return bytes.toString('base64url');
    };
    const tampered = [
      [version, keyId, iv, flip(data), tag],
      [version, keyId, iv, data, flip(tag)],
      [version, keyId, flip(iv), data, tag],
      [version, 'k2', iv, data, tag], // mesma lista de chaves, mas o cabeçalho foi trocado
    ];
    for (const parts of tampered) {
      expect(errorOf(() => cipher.decrypt(parts.join('.'))).code).toBe('TAMPERED');
    }
  });

  it('a mesma chave com outro id não decifra (o id faz parte do dado autenticado)', () => {
    const material = key();
    const envelope = cipherWith(`a:${material}`).encrypt('x');
    const renamed = envelope.replace('v1.a.', 'v1.b.');
    expect(errorOf(() => cipherWith(`b:${material}`).decrypt(renamed)).code).toBe('TAMPERED');
  });

  it('formato inválido é recusado com MALFORMED', () => {
    const cipher = cipherWith(K1);
    const good = cipher.encrypt('x');
    const [, keyId, iv, data, tag] = good.split('.') as [string, string, string, string, string];
    const bad = [
      '',
      'texto qualquer',
      `v2.${keyId}.${iv}.${data}.${tag}`,
      `v1.${keyId}.${iv}.${data}`,
      `v1.${keyId}.${iv}.${data}.${tag}.extra`,
      `v1.${keyId}.AAAA.${data}.${tag}`, // IV curto
      `v1.${keyId}.${iv}.${data}.AAAA`, // tag curta
      `v1.${keyId}.${iv}.da+dos/.${tag}`, // base64 comum em vez de base64url
      `v1.k 1.${iv}.${data}.${tag}`,
    ];
    for (const envelope of bad) {
      expect(errorOf(() => cipher.decrypt(envelope)).code).toBe('MALFORMED');
      expect(errorOf(() => cipher.needsRotation(envelope)).code).toBe('MALFORMED');
    }
  });

  it('as mensagens de erro nunca contêm o texto em claro', () => {
    const cipher = cipherWith(K1);
    const plain = 'token-super-secreto-123';
    const envelope = cipher.encrypt(plain);
    const errors = [
      errorOf(() => cipherWith(K2).decrypt(envelope)),
      errorOf(() => cipher.decrypt(envelope.slice(0, -2) + 'AA')),
      errorOf(() => cipher.decrypt(plain)),
    ];
    for (const error of errors) expect(`${error.message} ${String(error.stack)}`).not.toContain(plain);
  });

  it('funciona com a chave de desenvolvimento padrão do ambiente', () => {
    const cipher = new TokenCipher(
      new AppConfig(loadEnv({ DATABASE_URL: 'postgresql://p:p@127.0.0.1:1/x' })),
    );
    expect(cipher.primaryKeyId).toBe('dev');
    expect(cipher.decrypt(cipher.encrypt('ok'))).toBe('ok');
  });
});
