import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import { LocalStorageDriver } from './local-storage.driver.js';
import { resolveLocalStorageDir, StorageService } from './storage.service.js';
import {
  assertPartList,
  parseStorageKey,
  resolveRange,
  type StorageDriver,
  StorageError,
  type StorageErrorCode,
} from './storage.types.js';

async function read(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function codeOf(promise: Promise<unknown>): Promise<StorageErrorCode | 'sem erro'> {
  try {
    await promise;
    return 'sem erro';
  } catch (error) {
    if (error instanceof StorageError) return error.code;
    throw error;
  }
}

const md5 = (data: Buffer): string => createHash('md5').update(data).digest('hex');

describe('regras de chave, intervalo e partes (comuns aos drivers)', () => {
  it('aceita chaves no formato segmento/segmento/arquivo.ext', () => {
    expect(parseStorageKey('media/ws-1/0b0e6f0a-video.mp4')).toEqual(['media', 'ws-1', '0b0e6f0a-video.mp4']);
    expect(parseStorageKey('arquivo.bin')).toEqual(['arquivo.bin']);
  });

  it('recusa path traversal e formatos fora da regra', () => {
    const bad = [
      '',
      '/absoluto.mp4',
      '../fora.mp4',
      'a/../../fora.mp4',
      'a/./b.mp4',
      'a//b.mp4',
      'a/b/',
      'a\\b.mp4',
      'a/b\0.mp4',
      'com espaço.mp4',
      'acentuação.mp4',
      '..',
      `${'a'.repeat(600)}.mp4`,
    ];
    for (const key of bad) expect(() => parseStorageKey(key), key).toThrow(StorageError);
  });

  it('ajusta o intervalo ao tamanho do objeto e recusa o que não cabe', () => {
    expect(resolveRange({ start: 0 }, 10)).toEqual({ start: 0, end: 9 });
    expect(resolveRange({ start: 2, end: 5 }, 10)).toEqual({ start: 2, end: 5 });
    expect(resolveRange({ start: 8, end: 999 }, 10)).toEqual({ start: 8, end: 9 });
    expect(() => resolveRange({ start: 10 }, 10)).toThrow(StorageError);
    expect(() => resolveRange({ start: -1 }, 10)).toThrow(StorageError);
    expect(() => resolveRange({ start: 5, end: 4 }, 10)).toThrow(StorageError);
    expect(() => resolveRange({ start: 0 }, 0)).toThrow(StorageError);
  });

  it('lista de partes: não vazia, em ordem crescente, sem repetição e com etag', () => {
    expect(() =>
      assertPartList([
        { partNumber: 1, etag: 'a' },
        { partNumber: 2, etag: 'b' },
      ]),
    ).not.toThrow();
    expect(() => assertPartList([])).toThrow(StorageError);
    expect(() =>
      assertPartList([
        { partNumber: 2, etag: 'a' },
        { partNumber: 1, etag: 'b' },
      ]),
    ).toThrow(StorageError);
    expect(() =>
      assertPartList([
        { partNumber: 1, etag: 'a' },
        { partNumber: 1, etag: 'a' },
      ]),
    ).toThrow(StorageError);
    expect(() => assertPartList([{ partNumber: 0, etag: 'a' }])).toThrow(StorageError);
    expect(() => assertPartList([{ partNumber: 10_001, etag: 'a' }])).toThrow(StorageError);
    expect(() => assertPartList([{ partNumber: 1, etag: '' }])).toThrow(StorageError);
  });
});

describe('LocalStorageDriver (arquivos reais em pasta temporária)', () => {
  let root: string;
  let driver: LocalStorageDriver;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'octopus-test-storage-'));
    driver = new LocalStorageDriver(path.join(root, 'dados'));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('exige caminho absoluto', () => {
    expect(() => new LocalStorageDriver('relativo')).toThrow();
  });

  it('grava um Buffer, informa tamanho e tipo, lê de volta e apaga', async () => {
    const data = randomBytes(4_096);
    await driver.putObject('media/a/video.mp4', data, { contentType: 'video/mp4', size: data.length });

    expect(await driver.headObject('media/a/video.mp4')).toEqual({ size: 4_096, contentType: 'video/mp4' });
    const object = await driver.getObjectStream('media/a/video.mp4');
    expect(object).toMatchObject({ size: 4_096, totalSize: 4_096, contentType: 'video/mp4' });
    expect(object.contentRange).toBeUndefined();
    expect((await read(object.stream)).equals(data)).toBe(true);
    // O conteúdo fica dentro da raiz configurada.
    expect(
      (await readFile(path.join(root, 'dados', 'objects', 'media', 'a', 'video.mp4'))).equals(data),
    ).toBe(true);

    await driver.deleteObject('media/a/video.mp4');
    expect(await driver.headObject('media/a/video.mp4')).toBeNull();
    await expect(driver.deleteObject('media/a/video.mp4')).resolves.toBeUndefined(); // idempotente
  });

  it('grava a partir de um Readable e substitui o objeto anterior por inteiro', async () => {
    const first = randomBytes(300_000);
    await driver.putObject(
      'media/b/thumb.jpg',
      Readable.from([first.subarray(0, 100_000), first.subarray(100_000)]),
      {
        contentType: 'image/jpeg',
      },
    );
    expect((await read((await driver.getObjectStream('media/b/thumb.jpg')).stream)).equals(first)).toBe(true);

    await driver.putObject('media/b/thumb.jpg', Buffer.from('novo'), { contentType: 'image/png' });
    expect(await driver.headObject('media/b/thumb.jpg')).toEqual({ size: 4, contentType: 'image/png' });
  });

  it('tamanho informado diferente do recebido: recusa e não deixa objeto nem arquivo temporário', async () => {
    expect(
      await codeOf(
        driver.putObject('media/c/errado.bin', Buffer.from('12345'), { contentType: 'x/y', size: 9 }),
      ),
    ).toBe('SIZE_MISMATCH');
    expect(await driver.headObject('media/c/errado.bin')).toBeNull();
    expect(readdirSync(path.join(root, 'dados', 'tmp'))).toEqual([]);
  });

  it('leitura por intervalo: início e fim inclusive, Content-Range e tamanho do trecho', async () => {
    const data = Buffer.from('0123456789');
    await driver.putObject('media/d/dez.txt', data, { contentType: 'text/plain' });

    const middle = await driver.getObjectStream('media/d/dez.txt', { start: 2, end: 5 });
    expect(middle).toMatchObject({
      size: 4,
      totalSize: 10,
      contentRange: 'bytes 2-5/10',
      contentType: 'text/plain',
    });
    expect((await read(middle.stream)).toString()).toBe('2345');

    const tail = await driver.getObjectStream('media/d/dez.txt', { start: 7 });
    expect(tail.contentRange).toBe('bytes 7-9/10');
    expect((await read(tail.stream)).toString()).toBe('789');

    const clamped = await driver.getObjectStream('media/d/dez.txt', { start: 8, end: 500 });
    expect(clamped).toMatchObject({ size: 2, contentRange: 'bytes 8-9/10' });
    expect((await read(clamped.stream)).toString()).toBe('89');

    expect(await codeOf(driver.getObjectStream('media/d/dez.txt', { start: 10 }))).toBe('INVALID_RANGE');
  });

  it('objeto inexistente: head devolve null, leitura e download lançam NOT_FOUND', async () => {
    expect(await driver.headObject('nao/existe.mp4')).toBeNull();
    expect(await codeOf(driver.getObjectStream('nao/existe.mp4'))).toBe('NOT_FOUND');
    expect(await codeOf(driver.downloadToTempFile('nao/existe.mp4'))).toBe('NOT_FOUND');
  });

  it('não há URL assinada no driver local (quem serve é a API)', async () => {
    expect(await driver.getSignedReadUrl('media/a/video.mp4', 60)).toBeNull();
  });

  it('downloadToTempFile devolve o próprio arquivo e um cleanup que não apaga nada', async () => {
    await driver.putObject('media/e/original.mp4', Buffer.from('conteudo'), { contentType: 'video/mp4' });
    const temp = await driver.downloadToTempFile('media/e/original.mp4');
    expect(temp.path).toBe(path.join(root, 'dados', 'objects', 'media', 'e', 'original.mp4'));
    expect((await readFile(temp.path)).toString()).toBe('conteudo');
    await temp.cleanup();
    expect(await driver.headObject('media/e/original.mp4')).not.toBeNull();
  });

  it('path traversal: nenhuma operação aceita chave que saia da raiz', async () => {
    const outside = path.join(root, 'fora.txt');
    await writeFile(outside, 'intocado');
    const key = '../../fora.txt';
    const attempts: Promise<unknown>[] = [
      driver.putObject(key, Buffer.from('x'), { contentType: 'text/plain' }),
      driver.getObjectStream(key),
      driver.headObject(key),
      driver.deleteObject(key),
      driver.getSignedReadUrl(key, 60),
      driver.downloadToTempFile(key),
      driver.createMultipartUpload(key, 'text/plain'),
      driver.abortMultipartUpload(key, '00000000-0000-4000-8000-000000000000'),
    ];
    for (const attempt of attempts) expect(await codeOf(attempt)).toBe('INVALID_KEY');
    expect((await readFile(outside)).toString()).toBe('intocado');
  });

  describe('envio em partes', () => {
    it('grava as partes em pasta temporária e concatena na conclusão', async () => {
      const parts = [randomBytes(70_000), randomBytes(70_000), randomBytes(1_234)];
      const key = 'media/f/grande.mp4';
      const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
      expect(await driver.getPartUploadUrl(key, uploadId, 1, 600, 1_000)).toBeNull();

      // Fora de ordem e com reenvio da parte 2: vale o último conteúdo de cada número.
      const third = await driver.writePart(key, uploadId, 3, parts[2] as Buffer);
      await driver.writePart(key, uploadId, 2, Buffer.from('conteúdo descartado'));
      const first = await driver.writePart(key, uploadId, 1, Readable.from([parts[0] as Buffer]));
      const second = await driver.writePart(key, uploadId, 2, parts[1] as Buffer);
      expect(first.etag).toBe(md5(parts[0] as Buffer));
      expect(second.etag).toBe(md5(parts[1] as Buffer));

      // Antes de concluir o objeto não existe.
      expect(await driver.headObject(key)).toBeNull();
      expect(existsSync(path.join(root, 'dados', 'multipart', uploadId))).toBe(true);

      const done = await driver.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: first.etag },
        { partNumber: 2, etag: `"${second.etag}"` }, // o S3 devolve o ETag entre aspas
        { partNumber: 3, etag: third.etag },
      ]);
      const whole = Buffer.concat(parts);
      expect(done).toEqual({ size: whole.length });
      expect(await driver.headObject(key)).toEqual({ size: whole.length, contentType: 'video/mp4' });
      expect((await read((await driver.getObjectStream(key)).stream)).equals(whole)).toBe(true);
      // As partes temporárias foram removidas e o envio não pode ser reutilizado.
      expect(existsSync(path.join(root, 'dados', 'multipart', uploadId))).toBe(false);
      expect(await codeOf(driver.writePart(key, uploadId, 4, Buffer.from('x')))).toBe('INVALID_UPLOAD');
    });

    it('conclusão com etag errado, parte faltando ou lista fora de ordem falha e mantém o envio', async () => {
      const key = 'media/g/incompleto.mp4';
      const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
      const one = await driver.writePart(key, uploadId, 1, Buffer.from('parte um'));
      const two = await driver.writePart(key, uploadId, 2, Buffer.from('parte dois'));

      expect(
        await codeOf(
          driver.completeMultipartUpload(key, uploadId, [
            { partNumber: 1, etag: one.etag },
            { partNumber: 2, etag: md5(Buffer.from('outra coisa')) },
          ]),
        ),
      ).toBe('INVALID_PART');
      expect(
        await codeOf(
          driver.completeMultipartUpload(key, uploadId, [
            { partNumber: 1, etag: one.etag },
            { partNumber: 3, etag: two.etag },
          ]),
        ),
      ).toBe('INVALID_PART');
      expect(
        await codeOf(
          driver.completeMultipartUpload(key, uploadId, [
            { partNumber: 2, etag: two.etag },
            { partNumber: 1, etag: one.etag },
          ]),
        ),
      ).toBe('INVALID_PART');
      expect(await codeOf(driver.completeMultipartUpload(key, uploadId, []))).toBe('INVALID_PART');
      expect(await driver.headObject(key)).toBeNull();
      expect(readdirSync(path.join(root, 'dados', 'tmp'))).toEqual([]);

      // O envio continua válido: a conclusão correta funciona depois das tentativas erradas.
      expect(
        await driver.completeMultipartUpload(key, uploadId, [
          { partNumber: 1, etag: one.etag },
          { partNumber: 2, etag: two.etag },
        ]),
      ).toEqual({ size: Buffer.byteLength('parte umparte dois') });
    });

    it('lista as partes recebidas com número, etag e tamanho; reenvio conta uma vez', async () => {
      const key = 'media/l/listado.mp4';
      const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
      expect(await driver.listParts(key, uploadId)).toEqual([]);

      const third = Buffer.from('terceira parte');
      const first = randomBytes(70_000);
      await driver.writePart(key, uploadId, 3, third);
      await driver.writePart(key, uploadId, 1, Buffer.from('conteúdo descartado'));
      const sent = await driver.writePart(key, uploadId, 1, first);

      // Em ordem crescente, sem a parte 2 (ainda não enviada) e com o conteúdo do reenvio da parte 1.
      const listed = await driver.listParts(key, uploadId);
      expect(listed).toEqual([
        { partNumber: 1, etag: md5(first), size: first.length },
        { partNumber: 3, etag: md5(third), size: third.length },
      ]);
      expect(listed[0]?.etag).toBe(sent.etag);

      // O que a listagem devolve serve direto para concluir o envio.
      const second = await driver.writePart(key, uploadId, 2, Buffer.from('segunda'));
      const all = await driver.listParts(key, uploadId);
      expect(all.map((part) => part.partNumber)).toEqual([1, 2, 3]);
      expect(all[1]).toEqual({ partNumber: 2, etag: second.etag, size: 7 });
      const total = all.reduce((sum, part) => sum + part.size, 0);
      expect(await driver.completeMultipartUpload(key, uploadId, all)).toEqual({ size: total });

      // Envio concluído, abortado, de outra chave ou com identificador forjado: não há o que listar.
      expect(await codeOf(driver.listParts(key, uploadId))).toBe('INVALID_UPLOAD');
      const other = await driver.createMultipartUpload('media/l/outro.mp4', 'video/mp4');
      expect(await codeOf(driver.listParts(key, other.uploadId))).toBe('INVALID_UPLOAD');
      await driver.abortMultipartUpload('media/l/outro.mp4', other.uploadId);
      expect(await codeOf(driver.listParts('media/l/outro.mp4', other.uploadId))).toBe('INVALID_UPLOAD');
      expect(await codeOf(driver.listParts(key, '../../objects'))).toBe('INVALID_UPLOAD');
      expect(await codeOf(driver.listParts('../fora.mp4', uploadId))).toBe('INVALID_KEY');
    });

    it('abortar descarta as partes e é idempotente', async () => {
      const key = 'media/h/abortado.mp4';
      const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
      await driver.writePart(key, uploadId, 1, Buffer.from('x'));
      await driver.abortMultipartUpload(key, uploadId);
      expect(existsSync(path.join(root, 'dados', 'multipart', uploadId))).toBe(false);
      await expect(driver.abortMultipartUpload(key, uploadId)).resolves.toBeUndefined();
      expect(await codeOf(driver.writePart(key, uploadId, 1, Buffer.from('x')))).toBe('INVALID_UPLOAD');
      expect(await driver.headObject(key)).toBeNull();
    });

    it('recusa envio de outra chave, identificador forjado e número de parte inválido', async () => {
      const { uploadId } = await driver.createMultipartUpload('media/i/meu.mp4', 'video/mp4');
      expect(await codeOf(driver.writePart('media/i/outro.mp4', uploadId, 1, Buffer.from('x')))).toBe(
        'INVALID_UPLOAD',
      );
      expect(
        await codeOf(
          driver.completeMultipartUpload('media/i/outro.mp4', uploadId, [{ partNumber: 1, etag: 'a' }]),
        ),
      ).toBe('INVALID_UPLOAD');
      expect(await codeOf(driver.writePart('media/i/meu.mp4', '../../objects', 1, Buffer.from('x')))).toBe(
        'INVALID_UPLOAD',
      );
      expect(await codeOf(driver.abortMultipartUpload('media/i/meu.mp4', '../objects'))).toBe(
        'INVALID_UPLOAD',
      );
      expect(await codeOf(driver.writePart('media/i/meu.mp4', uploadId, 0, Buffer.from('x')))).toBe(
        'INVALID_PART',
      );
      expect(await codeOf(driver.writePart('media/i/meu.mp4', uploadId, 1.5, Buffer.from('x')))).toBe(
        'INVALID_PART',
      );
      await driver.abortMultipartUpload('media/i/meu.mp4', uploadId);
    });
  });
});

describe('StorageService', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'octopus-test-storage-svc-'));
    await mkdir(root, { recursive: true });
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const config = (overrides: Record<string, string>): AppConfig =>
    new AppConfig(loadEnv({ DATABASE_URL: 'postgresql://p:p@127.0.0.1:1/x', ...overrides }));

  it('pasta relativa é resolvida a partir da raiz do repositório; absoluta é mantida', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
    expect(existsSync(path.join(repoRoot, 'package-lock.json'))).toBe(true);
    expect(resolveLocalStorageDir('.storage')).toBe(path.join(repoRoot, '.storage'));
    expect(resolveLocalStorageDir('/var/dados/octopus')).toBe(path.normalize('/var/dados/octopus')); // no Windows, com "\\"
  });

  it('STORAGE_DRIVER=local: usa a pasta configurada e expõe a interface completa do driver', async () => {
    const service: StorageDriver & { driverName: string } = new StorageService(
      config({ STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: root }),
    );
    expect(service.driverName).toBe('local');

    await service.putObject('a/b.txt', Buffer.from('oi'), { contentType: 'text/plain' });
    expect(await service.headObject('a/b.txt')).toEqual({ size: 2, contentType: 'text/plain' });
    expect((await read((await service.getObjectStream('a/b.txt', { start: 1 })).stream)).toString()).toBe(
      'i',
    );
    expect(await service.getSignedReadUrl('a/b.txt', 60)).toBeNull();
    const temp = await service.downloadToTempFile('a/b.txt');
    expect(temp.path.startsWith(root)).toBe(true);
    await temp.cleanup();

    const { uploadId } = await service.createMultipartUpload('a/c.bin', 'application/octet-stream');
    expect(await service.getPartUploadUrl('a/c.bin', uploadId, 1, 60, 1_000)).toBeNull();
    const part = await service.writePart('a/c.bin', uploadId, 1, Buffer.from('xyz'));
    expect(await service.listParts('a/c.bin', uploadId)).toEqual([
      { partNumber: 1, etag: part.etag, size: 3 },
    ]);
    expect(
      await service.completeMultipartUpload('a/c.bin', uploadId, [{ partNumber: 1, etag: part.etag }]),
    ).toEqual({
      size: 3,
    });
    const aborted = await service.createMultipartUpload('a/d.bin', 'application/octet-stream');
    await service.abortMultipartUpload('a/d.bin', aborted.uploadId);

    await service.deleteObject('a/b.txt');
    expect(await service.headObject('a/b.txt')).toBeNull();
  });

  it('STORAGE_DRIVER=s3: monta o driver S3 com as variáveis do ambiente (sem acessar a rede)', async () => {
    const service = new StorageService(
      config({
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'http://127.0.0.1:1',
        S3_BUCKET: 'videos',
        S3_ACCESS_KEY_ID: 'chave',
        S3_SECRET_ACCESS_KEY: 'segredo',
        S3_FORCE_PATH_STYLE: 'true',
      }),
    );
    expect(service.driverName).toBe('s3');
    const url = await service.getSignedReadUrl('media/a/video.mp4', 300);
    expect(url).toContain('http://127.0.0.1:1/videos/media/a/video.mp4?');
    expect(url).toContain('X-Amz-Expires=300');
    expect(url).not.toContain('segredo');
  });
});
