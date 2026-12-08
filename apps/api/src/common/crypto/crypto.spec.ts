import { describe, expect, it } from 'vitest';
import { KeyedMutex } from './keyed-mutex.js';
import { deriveKey, hmacBase64Url, hmacHex, randomToken, safeEqual, sha256Hex } from './tokens.js';

describe('primitivas da base de acesso', () => {
  it('randomToken gera valores distintos, seguros para cookie', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => randomToken()));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('chaves derivadas mudam com o segredo e com o propósito', () => {
    const csrf = deriveKey('segredo-a', 'csrf');
    expect(csrf).toHaveLength(32);
    expect(deriveKey('segredo-a', 'csrf').equals(csrf)).toBe(true);
    expect(deriveKey('segredo-a', 'login-email').equals(csrf)).toBe(false);
    expect(deriveKey('segredo-b', 'csrf').equals(csrf)).toBe(false);
    expect(hmacBase64Url(csrf, 'sessao-1')).not.toBe(hmacBase64Url(csrf, 'sessao-2'));
    expect(hmacHex(csrf, 'a@b.c')).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('safeEqual compara sem depender do tamanho', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('KeyedMutex', () => {
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  it('tarefas da mesma chave rodam uma de cada vez, em ordem; chaves diferentes não se esperam', async () => {
    const mutex = new KeyedMutex();
    const events: string[] = [];
    const task = (name: string, ms: number) => async (): Promise<string> => {
      events.push(`início ${name}`);
      await sleep(ms);
      events.push(`fim ${name}`);
      return name;
    };
    const results = await Promise.all([
      mutex.run('a', task('a1', 30)),
      mutex.run('a', task('a2', 1)),
      mutex.run('b', task('b1', 5)),
    ]);
    expect(results).toEqual(['a1', 'a2', 'b1']);
    expect(events.indexOf('fim a1')).toBeLessThan(events.indexOf('início a2'));
    expect(events.indexOf('início b1')).toBeLessThan(events.indexOf('fim a1'));
  });

  it('uma tarefa que falha não trava nem contamina as seguintes', async () => {
    const mutex = new KeyedMutex();
    const failed = mutex.run('a', () => Promise.reject(new Error('falhou')));
    const next = mutex.run('a', () => Promise.resolve('ok'));
    await expect(failed).rejects.toThrow('falhou');
    await expect(next).resolves.toBe('ok');
    await expect(mutex.run('a', () => Promise.resolve('de novo'))).resolves.toBe('de novo');
  });
});
