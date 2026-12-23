import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetBucketCorsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  type S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { browserUploadCorsRule, createS3Client, S3StorageDriver } from './s3-storage.driver.js';
import { StorageError, type StorageErrorCode } from './storage.types.js';

type AnyCommand = { constructor: { name: string }; input: Record<string, unknown> };
type Responder = (command: AnyCommand) => unknown;

/** Erro no formato do SDK (nome + $metadata). */
function sdkError(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

/**
 * Cliente S3 de verdade (as URLs pré-assinadas são calculadas localmente, sem rede) com `send` substituído por
 * um dublê que registra os comandos e devolve respostas prontas.
 */
function fakeS3(responder: Responder = () => ({})) {
  const client = createS3Client({
    S3_ENDPOINT: 'http://s3.teste.local:9000',
    S3_REGION: 'auto',
    S3_BUCKET: 'videos',
    S3_ACCESS_KEY_ID: 'AKIATESTE',
    S3_SECRET_ACCESS_KEY: 'segredo-de-teste',
    S3_FORCE_PATH_STYLE: true,
  });
  const sent: AnyCommand[] = [];
  const send = vi.fn((command: AnyCommand) => {
    sent.push(command);
    try {
      return Promise.resolve(responder(command));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
  (client as unknown as { send: unknown }).send = send;
  const uploads: Record<string, unknown>[] = [];
  const driver = new S3StorageDriver({
    bucket: 'videos',
    client,
    uploadStream: async (params) => {
      const chunks: Buffer[] = [];
      for await (const chunk of params.Body) chunks.push(chunk as Buffer);
      uploads.push({ ...params, Body: Buffer.concat(chunks) });
    },
  });
  return { driver, sent, uploads };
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

async function read(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe('S3StorageDriver (cliente substituído por dublê)', () => {
  it('putObject com Buffer envia PutObject com tipo e tamanho', async () => {
    const { driver, sent } = fakeS3();
    const body = Buffer.from('conteudo');
    await driver.putObject('media/a/video.mp4', body, { contentType: 'video/mp4' });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(PutObjectCommand);
    expect(sent[0]?.input).toEqual({
      Bucket: 'videos',
      Key: 'media/a/video.mp4',
      Body: body,
      ContentType: 'video/mp4',
      ContentLength: 8,
    });
  });

  it('putObject com Readable: com tamanho usa PutObject; sem tamanho usa o envio gerenciado', async () => {
    const { driver, sent, uploads } = fakeS3();
    const stream = Readable.from([Buffer.from('abc')]);
    await driver.putObject('media/a/1.bin', stream, { contentType: 'application/octet-stream', size: 3 });
    expect(sent[0]).toBeInstanceOf(PutObjectCommand);
    expect(sent[0]?.input).toMatchObject({ Key: 'media/a/1.bin', Body: stream, ContentLength: 3 });

    await driver.putObject('media/a/2.bin', Readable.from([Buffer.from('de'), Buffer.from('fg')]), {
      contentType: 'image/jpeg',
    });
    expect(sent).toHaveLength(1); // o segundo não passou por PutObject
    expect(uploads).toEqual([
      { Bucket: 'videos', Key: 'media/a/2.bin', Body: Buffer.from('defg'), ContentType: 'image/jpeg' },
    ]);
  });

  it('putObject recusa Buffer com tamanho diferente do informado sem chamar o S3', async () => {
    const { driver, sent } = fakeS3();
    expect(
      await codeOf(driver.putObject('a/b.bin', Buffer.from('123'), { contentType: 'x/y', size: 5 })),
    ).toBe('SIZE_MISMATCH');
    expect(sent).toHaveLength(0);
  });

  it('getObjectStream sem intervalo devolve o corpo, o tamanho e o tipo', async () => {
    const { driver, sent } = fakeS3(() => ({
      Body: Readable.from([Buffer.from('0123456789')]),
      ContentLength: 10,
      ContentType: 'video/mp4',
    }));
    const object = await driver.getObjectStream('media/a/video.mp4');
    expect(sent[0]).toBeInstanceOf(GetObjectCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: 'media/a/video.mp4' });
    expect(object).toMatchObject({ size: 10, totalSize: 10, contentType: 'video/mp4' });
    expect(object.contentRange).toBeUndefined();
    expect((await read(object.stream)).toString()).toBe('0123456789');
  });

  it('getObjectStream com intervalo envia o cabeçalho Range e repassa o Content-Range', async () => {
    const { driver, sent } = fakeS3(() => ({
      Body: Readable.from([Buffer.from('2345')]),
      ContentLength: 4,
      ContentRange: 'bytes 2-5/10',
      ContentType: 'video/mp4',
    }));
    const object = await driver.getObjectStream('media/a/video.mp4', { start: 2, end: 5 });
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: 'media/a/video.mp4', Range: 'bytes=2-5' });
    expect(object).toMatchObject({ size: 4, totalSize: 10, contentRange: 'bytes 2-5/10' });

    await driver.getObjectStream('media/a/video.mp4', { start: 7 });
    expect(sent[1]?.input).toMatchObject({ Range: 'bytes=7-' });
  });

  it('getObjectStream traduz objeto inexistente e intervalo inválido', async () => {
    const missing = fakeS3(() => {
      throw sdkError('NoSuchKey', 404);
    });
    expect(await codeOf(missing.driver.getObjectStream('nao/existe.mp4'))).toBe('NOT_FOUND');

    const outOfRange = fakeS3(() => {
      throw sdkError('InvalidRange', 416);
    });
    expect(await codeOf(outOfRange.driver.getObjectStream('a/b.mp4', { start: 999 }))).toBe('INVALID_RANGE');

    const local = fakeS3();
    expect(await codeOf(local.driver.getObjectStream('a/b.mp4', { start: -1 }))).toBe('INVALID_RANGE');
    expect(await codeOf(local.driver.getObjectStream('a/b.mp4', { start: 5, end: 2 }))).toBe('INVALID_RANGE');
    expect(local.sent).toHaveLength(0);
  });

  it('outros erros do S3 sobem sem tradução', async () => {
    const { driver } = fakeS3(() => {
      throw sdkError('AccessDenied', 403);
    });
    await expect(driver.getObjectStream('a/b.mp4')).rejects.toMatchObject({ name: 'AccessDenied' });
    await expect(driver.headObject('a/b.mp4')).rejects.toMatchObject({ name: 'AccessDenied' });
  });

  it('headObject devolve tamanho e tipo, ou null quando o objeto não existe', async () => {
    const found = fakeS3(() => ({ ContentLength: 1234, ContentType: 'image/jpeg' }));
    expect(await found.driver.headObject('media/a/thumb.jpg')).toEqual({
      size: 1234,
      contentType: 'image/jpeg',
    });
    expect(found.sent[0]).toBeInstanceOf(HeadObjectCommand);
    expect(found.sent[0]?.input).toEqual({ Bucket: 'videos', Key: 'media/a/thumb.jpg' });

    const missing = fakeS3(() => {
      throw sdkError('NotFound', 404);
    });
    expect(await missing.driver.headObject('media/a/thumb.jpg')).toBeNull();
  });

  it('deleteObject envia DeleteObject', async () => {
    const { driver, sent } = fakeS3();
    await driver.deleteObject('media/a/video.mp4');
    expect(sent[0]).toBeInstanceOf(DeleteObjectCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: 'media/a/video.mp4' });
  });

  it('getSignedReadUrl gera URL de leitura assinada, com validade e sem o segredo', async () => {
    const { driver, sent } = fakeS3();
    const url = new URL((await driver.getSignedReadUrl('media/a/video.mp4', 900)) as string);
    expect(`${url.origin}${url.pathname}`).toBe('http://s3.teste.local:9000/videos/media/a/video.mp4');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('X-Amz-Credential')).toContain('AKIATESTE');
    expect(url.toString()).not.toContain('segredo-de-teste');
    expect(sent).toHaveLength(0); // assinatura é local, sem chamada ao serviço
  });

  it('downloadToTempFile baixa para um arquivo temporário com o mesmo nome e o cleanup apaga', async () => {
    const data = randomBytes(50_000);
    const { driver } = fakeS3(() => ({ Body: Readable.from([data]), ContentLength: data.length }));
    const temp = await driver.downloadToTempFile('media/a/original.mp4');
    expect(path.basename(temp.path)).toBe('original.mp4');
    expect((await readFile(temp.path)).equals(data)).toBe(true);
    await temp.cleanup();
    expect(existsSync(temp.path)).toBe(false);
    expect(existsSync(path.dirname(temp.path))).toBe(false);

    const missing = fakeS3(() => {
      throw sdkError('NoSuchKey', 404);
    });
    expect(await codeOf(missing.driver.downloadToTempFile('nao/existe.mp4'))).toBe('NOT_FOUND');
  });

  it('envio em partes: cria, assina a URL da parte, grava parte pelo servidor, conclui e informa o tamanho', async () => {
    const { driver, sent } = fakeS3((command) => {
      if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-123' };
      if (command instanceof UploadPartCommand) return { ETag: '"etag-da-parte"' };
      if (command instanceof HeadObjectCommand)
        return { ContentLength: 16_000_000, ContentType: 'video/mp4' };
      return {};
    });
    const key = 'media/a/grande.mp4';

    expect(await driver.createMultipartUpload(key, 'video/mp4')).toEqual({ uploadId: 'upload-123' });
    expect(sent[0]).toBeInstanceOf(CreateMultipartUploadCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: key, ContentType: 'video/mp4' });

    const url = new URL((await driver.getPartUploadUrl(key, 'upload-123', 2, 3600, 8_388_608)) as string);
    expect(`${url.origin}${url.pathname}`).toBe('http://s3.teste.local:9000/videos/media/a/grande.mp4');
    expect(url.searchParams.get('partNumber')).toBe('2');
    expect(url.searchParams.get('uploadId')).toBe('upload-123');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
    // O tamanho exato da parte entra na assinatura (o S3 recusa corpo de outro tamanho). Fora ele e o host, nada
    // é exigido do navegador — que já manda Content-Length sozinho: sem cabeçalhos de checksum na assinatura.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    // Tamanhos diferentes dão assinaturas diferentes: a URL de uma parte não serve para outro tamanho.
    const other = new URL((await driver.getPartUploadUrl(key, 'upload-123', 2, 3600, 8_388_609)) as string);
    expect(other.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(other.searchParams.get('X-Amz-Signature')).not.toBe(url.searchParams.get('X-Amz-Signature'));
    for (const size of [0, -1, 1.5, Number.NaN]) {
      expect(await codeOf(driver.getPartUploadUrl(key, 'upload-123', 2, 3600, size))).toBe('INVALID_PART');
    }
    expect(sent).toHaveLength(1);

    const part = Buffer.from('conteudo da parte');
    expect(await driver.writePart(key, 'upload-123', 1, Readable.from([part]))).toEqual({
      etag: '"etag-da-parte"',
    });
    expect(sent[1]).toBeInstanceOf(UploadPartCommand);
    expect(sent[1]?.input).toEqual({
      Bucket: 'videos',
      Key: key,
      UploadId: 'upload-123',
      PartNumber: 1,
      Body: part,
      ContentLength: part.length,
    });

    const done = await driver.completeMultipartUpload(key, 'upload-123', [
      { partNumber: 1, etag: '"a"' },
      { partNumber: 2, etag: '"b"' },
    ]);
    expect(done).toEqual({ size: 16_000_000 });
    expect(sent[2]).toBeInstanceOf(CompleteMultipartUploadCommand);
    expect(sent[2]?.input).toEqual({
      Bucket: 'videos',
      Key: key,
      UploadId: 'upload-123',
      MultipartUpload: {
        Parts: [
          { PartNumber: 1, ETag: '"a"' },
          { PartNumber: 2, ETag: '"b"' },
        ],
      },
    });
    expect(sent[3]).toBeInstanceOf(HeadObjectCommand);
  });

  it('envio em partes: valida a lista antes de chamar o S3 e traduz os erros do serviço', async () => {
    const local = fakeS3();
    expect(await codeOf(local.driver.completeMultipartUpload('a/b.mp4', 'u', []))).toBe('INVALID_PART');
    expect(
      await codeOf(
        local.driver.completeMultipartUpload('a/b.mp4', 'u', [
          { partNumber: 2, etag: 'x' },
          { partNumber: 1, etag: 'y' },
        ]),
      ),
    ).toBe('INVALID_PART');
    expect(await codeOf(local.driver.writePart('a/b.mp4', 'u', 0, Buffer.from('x')))).toBe('INVALID_PART');
    expect(await codeOf(local.driver.getPartUploadUrl('a/b.mp4', 'u', 10_001, 60, 1_000))).toBe(
      'INVALID_PART',
    );
    expect(local.sent).toHaveLength(0);

    const gone = fakeS3(() => {
      throw sdkError('NoSuchUpload', 404);
    });
    expect(await codeOf(gone.driver.writePart('a/b.mp4', 'u', 1, Buffer.from('x')))).toBe('INVALID_UPLOAD');
    expect(
      await codeOf(gone.driver.completeMultipartUpload('a/b.mp4', 'u', [{ partNumber: 1, etag: 'x' }])),
    ).toBe('INVALID_UPLOAD');

    const wrongPart = fakeS3(() => {
      throw sdkError('InvalidPart', 400);
    });
    expect(
      await codeOf(wrongPart.driver.completeMultipartUpload('a/b.mp4', 'u', [{ partNumber: 1, etag: 'x' }])),
    ).toBe('INVALID_PART');
  });

  it('listParts percorre as páginas e devolve número, etag e tamanho em ordem crescente', async () => {
    const { driver, sent } = fakeS3((command) => {
      if (!(command instanceof ListPartsCommand)) return {};
      // Primeira página truncada; a segunda vem com o marcador devolvido pela primeira.
      if (command.input['PartNumberMarker'] === undefined) {
        return {
          IsTruncated: true,
          NextPartNumberMarker: '2',
          Parts: [
            { PartNumber: 2, ETag: '"etag-2"', Size: 5_242_880 },
            { PartNumber: 1, ETag: '"etag-1"', Size: 5_242_880 },
          ],
        };
      }
      return {
        IsTruncated: false,
        Parts: [{ PartNumber: 3, ETag: '"etag-3"', Size: 1_000 }, { ETag: '"sem-numero"' }],
      };
    });
    const key = 'media/a/grande.mp4';

    expect(await driver.listParts(key, 'upload-123')).toEqual([
      { partNumber: 1, etag: '"etag-1"', size: 5_242_880 },
      { partNumber: 2, etag: '"etag-2"', size: 5_242_880 },
      { partNumber: 3, etag: '"etag-3"', size: 1_000 },
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBeInstanceOf(ListPartsCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: key, UploadId: 'upload-123' });
    expect(sent[1]?.input).toEqual({
      Bucket: 'videos',
      Key: key,
      UploadId: 'upload-123',
      PartNumberMarker: '2',
    });

    // Envio sem partes ainda.
    expect(await fakeS3(() => ({})).driver.listParts(key, 'upload-123')).toEqual([]);
    // Um serviço que repete o marcador para sempre não prende a listagem.
    const stuck = fakeS3(() => ({ IsTruncated: true, NextPartNumberMarker: '1', Parts: [] }));
    expect(await stuck.driver.listParts(key, 'upload-123')).toEqual([]);
    expect(stuck.sent).toHaveLength(2);
    // Envio inexistente ou já encerrado.
    const gone = fakeS3(() => {
      throw sdkError('NoSuchUpload', 404);
    });
    expect(await codeOf(gone.driver.listParts(key, 'upload-123'))).toBe('INVALID_UPLOAD');
    // Chave fora da regra: nada é enviado ao S3.
    const invalid = fakeS3();
    expect(await codeOf(invalid.driver.listParts('../outro-bucket/segredo.txt', 'u'))).toBe('INVALID_KEY');
    expect(invalid.sent).toHaveLength(0);
  });

  it('abortMultipartUpload envia o comando e ignora envio que já não existe', async () => {
    const { driver, sent } = fakeS3();
    await driver.abortMultipartUpload('media/a/grande.mp4', 'upload-123');
    expect(sent[0]).toBeInstanceOf(AbortMultipartUploadCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'videos', Key: 'media/a/grande.mp4', UploadId: 'upload-123' });

    const gone = fakeS3(() => {
      throw sdkError('NoSuchUpload', 404);
    });
    await expect(
      gone.driver.abortMultipartUpload('media/a/grande.mp4', 'upload-123'),
    ).resolves.toBeUndefined();
  });

  it('nenhuma operação aceita chave fora da regra (nada é enviado ao S3)', async () => {
    const { driver, sent } = fakeS3();
    const key = '../outro-bucket/segredo.txt';
    const attempts = [
      driver.putObject(key, Buffer.from('x'), { contentType: 'text/plain' }),
      driver.getObjectStream(key),
      driver.headObject(key),
      driver.deleteObject(key),
      driver.getSignedReadUrl(key, 60),
      driver.downloadToTempFile(key),
      driver.createMultipartUpload(key, 'text/plain'),
      driver.getPartUploadUrl(key, 'u', 1, 60, 1_000),
      driver.writePart(key, 'u', 1, Buffer.from('x')),
      driver.completeMultipartUpload(key, 'u', [{ partNumber: 1, etag: 'x' }]),
      driver.abortMultipartUpload(key, 'u'),
    ];
    for (const attempt of attempts) expect(await codeOf(attempt)).toBe('INVALID_KEY');
    expect(sent).toHaveLength(0);
  });

  it('endereços assinados nos dois estilos: caminho (/bucket/chave) e virtual (bucket.host/chave)', async () => {
    const env = {
      S3_ENDPOINT: 'https://s3.provedor.test',
      S3_REGION: 'auto',
      S3_BUCKET: 'videos',
      S3_ACCESS_KEY_ID: 'AKIATESTE',
      S3_SECRET_ACCESS_KEY: 'segredo-de-teste',
    };
    const byPath = new S3StorageDriver({
      bucket: 'videos',
      client: createS3Client({ ...env, S3_FORCE_PATH_STYLE: true }),
    });
    const virtual = new S3StorageDriver({
      bucket: 'videos',
      client: createS3Client({ ...env, S3_FORCE_PATH_STYLE: false }),
    });
    const key = 'media/a/video.mp4';
    for (const [driver, expected] of [
      [byPath, 'https://s3.provedor.test/videos/media/a/video.mp4'],
      [virtual, 'https://videos.s3.provedor.test/media/a/video.mp4'],
    ] as const) {
      const part = new URL((await driver.getPartUploadUrl(key, 'envio-1', 2, 3600, 1024)) as string);
      expect(`${part.origin}${part.pathname}`).toBe(expected);
      expect(part.searchParams.get('partNumber')).toBe('2');
      expect(part.searchParams.get('uploadId')).toBe('envio-1');
      // Validade pedida e tamanho exato assinado, nos dois estilos.
      expect(part.searchParams.get('X-Amz-Expires')).toBe('3600');
      expect(part.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
      // Nada de checksum na URL: o navegador não teria como enviar o cabeçalho correspondente.
      expect([...part.searchParams.keys()].filter((name) => /checksum/i.test(name))).toEqual([]);
      const read = new URL((await driver.getSignedReadUrl(key, 600)) as string);
      expect(`${read.origin}${read.pathname}`).toBe(expected);
    }
  });

  describe('CORS do envio direto (ensureBrowserUploadAccess)', () => {
    const ORIGIN = 'https://octopus.exemplo.com';
    const rule = browserUploadCorsRule([ORIGIN]);
    const noCors = (): never => {
      throw sdkError('NoSuchCORSConfiguration', 404);
    };

    it('a regra libera PUT da origem do sistema, qualquer cabeçalho, e expõe o ETag', () => {
      expect(rule).toEqual({
        AllowedOrigins: [ORIGIN],
        AllowedMethods: ['PUT', 'GET', 'HEAD'],
        AllowedHeaders: ['*'],
        ExposeHeaders: ['ETag'],
        MaxAgeSeconds: 3600,
      });
      expect(browserUploadCorsRule([ORIGIN, ORIGIN, 'http://localhost:5273']).AllowedOrigins).toEqual([
        ORIGIN,
        'http://localhost:5273',
      ]);
    });

    it('bucket sem CORS: grava a regra', async () => {
      const { driver, sent } = fakeS3((command) =>
        command.constructor.name === 'GetBucketCorsCommand' ? noCors() : {},
      );
      expect(await driver.ensureBrowserUploadAccess([ORIGIN])).toEqual({ status: 'updated', rule });
      expect(sent[0]).toBeInstanceOf(GetBucketCorsCommand);
      expect(sent[1]).toBeInstanceOf(PutBucketCorsCommand);
      expect(sent[1]?.input).toEqual({ Bucket: 'videos', CORSConfiguration: { CORSRules: [rule] } });
    });

    it('regra que já atende (a própria ou uma mais ampla, criada à mão): não mexe no bucket', async () => {
      for (const existing of [
        rule,
        { ...rule, AllowedOrigins: ['*'], AllowedMethods: ['PUT'], ExposeHeaders: ['etag'] },
      ]) {
        const { driver, sent } = fakeS3(() => ({ CORSRules: [existing] }));
        expect(await driver.ensureBrowserUploadAccess([ORIGIN])).toEqual({ status: 'unchanged', rule });
        expect(sent).toHaveLength(1);
      }
    });

    it('regra de terceiros é mantida; a regra antiga do Octopus (outra origem) é trocada', async () => {
      const foreign = { AllowedOrigins: ['https://outro.site'], AllowedMethods: ['GET'] };
      const old = browserUploadCorsRule(['https://endereco-antigo.exemplo.com']);
      // Regras que NÃO atendem: sem ETag exposto, sem PUT, ou só com alguns cabeçalhos liberados.
      const noEtag = { ...rule, ExposeHeaders: [], MaxAgeSeconds: 60 };
      const { driver, sent } = fakeS3(() => ({ CORSRules: [foreign, old, noEtag] }));
      expect((await driver.ensureBrowserUploadAccess([ORIGIN])).status).toBe('updated');
      expect(sent[1]?.input).toEqual({
        Bucket: 'videos',
        CORSConfiguration: { CORSRules: [foreign, noEtag, rule] },
      });
    });

    it('provedor recusa gravar: vale a pré-verificação do navegador (OPTIONS com Origin)', async () => {
      const denied = (): never => {
        throw sdkError('AccessDenied', 403);
      };
      const preflight = (headers: Record<string, string>, status = 204) =>
        vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null, { status, headers })));
      const cases = [
        // Regra criada à mão no painel (ou CORS global do servidor): o envio já funciona.
        [
          { 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'GET, PUT' },
          204,
          'verified',
        ],
        [{ 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT' }, 200, 'verified'],
        // Sem regra, de outra origem, sem PUT, ou pré-verificação recusada: precisa criar à mão.
        [{}, 204, 'failed'],
        [
          { 'access-control-allow-origin': 'https://outro.site', 'access-control-allow-methods': 'PUT' },
          204,
          'failed',
        ],
        [{ 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'GET' }, 204, 'failed'],
        [{ 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'PUT' }, 403, 'failed'],
      ] as const;
      for (const [headers, status, expected] of cases) {
        const fetchMock = preflight(headers, status);
        vi.stubGlobal('fetch', fetchMock);
        try {
          const { driver, sent } = fakeS3(denied);
          const result = await driver.ensureBrowserUploadAccess([ORIGIN]);
          expect(result, JSON.stringify(headers)).toEqual({
            status: expected,
            rule,
            reason: 'AccessDenied',
          });
          expect(sent).toHaveLength(1); // a leitura já foi recusada: nem tenta gravar
          const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
          expect(url).toContain('http://s3.teste.local:9000/videos/');
          expect(init.method).toBe('OPTIONS');
          expect(init.headers).toEqual({ Origin: ORIGIN, 'Access-Control-Request-Method': 'PUT' });
        } finally {
          vi.unstubAllGlobals();
        }
      }
    });

    it('nunca lança: armazenamento fora do ar vira "failed" com o motivo', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('rede'))),
      );
      try {
        const { driver } = fakeS3(() => {
          throw new Error('connect ECONNREFUSED');
        });
        expect(await driver.ensureBrowserUploadAccess([ORIGIN])).toEqual({
          status: 'failed',
          rule,
          reason: 'connect ECONNREFUSED',
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('createS3Client exige as credenciais', () => {
    expect(() =>
      createS3Client({
        S3_ENDPOINT: undefined,
        S3_REGION: 'auto',
        S3_BUCKET: 'videos',
        S3_ACCESS_KEY_ID: undefined,
        S3_SECRET_ACCESS_KEY: undefined,
        S3_FORCE_PATH_STYLE: false,
      }),
    ).toThrow();
  });
});

/**
 * Contra um serviço S3 de verdade (MinIO, por exemplo). Roda só com as variáveis definidas:
 *   S3_TEST_ENDPOINT, S3_TEST_ACCESS_KEY_ID, S3_TEST_SECRET_ACCESS_KEY, S3_TEST_BUCKET (padrão "octopus-test"),
 *   S3_TEST_REGION (padrão "us-east-1").
 */
const realEndpoint = process.env['S3_TEST_ENDPOINT'];

describe.skipIf(!realEndpoint)('S3StorageDriver (serviço real em S3_TEST_ENDPOINT)', () => {
  const bucket = process.env['S3_TEST_BUCKET'] ?? 'octopus-test';
  const folder = `test-${randomUUID()}`;
  let client: S3Client;
  let driver: S3StorageDriver;

  const setup = async (): Promise<void> => {
    if (driver) return;
    client = createS3Client({
      S3_ENDPOINT: realEndpoint,
      S3_REGION: process.env['S3_TEST_REGION'] ?? 'us-east-1',
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: process.env['S3_TEST_ACCESS_KEY_ID'],
      S3_SECRET_ACCESS_KEY: process.env['S3_TEST_SECRET_ACCESS_KEY'],
      S3_FORCE_PATH_STYLE: true,
    });
    await client.send(new CreateBucketCommand({ Bucket: bucket })).catch(() => undefined); // já existe
    driver = new S3StorageDriver({ bucket, client });
  };

  it('objeto simples: grava, consulta, lê por intervalo, assina, baixa e apaga', async () => {
    await setup();
    const key = `${folder}/simples.bin`;
    const data = randomBytes(100_000);
    await driver.putObject(key, data, { contentType: 'application/octet-stream' });
    expect(await driver.headObject(key)).toEqual({
      size: data.length,
      contentType: 'application/octet-stream',
    });

    const slice = await driver.getObjectStream(key, { start: 10, end: 19 });
    expect(slice).toMatchObject({
      size: 10,
      totalSize: data.length,
      contentRange: `bytes 10-19/${data.length}`,
    });
    expect((await read(slice.stream)).equals(data.subarray(10, 20))).toBe(true);

    const response = await fetch((await driver.getSignedReadUrl(key, 60)) as string);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(data)).toBe(true);

    const temp = await driver.downloadToTempFile(key);
    expect((await readFile(temp.path)).equals(data)).toBe(true);
    await temp.cleanup();

    await driver.deleteObject(key);
    expect(await driver.headObject(key)).toBeNull();
    expect(await codeOf(driver.getObjectStream(key))).toBe('NOT_FOUND');
  });

  it('Readable sem tamanho conhecido usa o envio gerenciado do SDK', async () => {
    await setup();
    const key = `${folder}/stream.bin`;
    const data = randomBytes(200_000);
    await driver.putObject(key, Readable.from([data.subarray(0, 50_000), data.subarray(50_000)]), {
      contentType: 'video/mp4',
    });
    expect(await driver.headObject(key)).toEqual({ size: data.length, contentType: 'video/mp4' });
    await driver.deleteObject(key);
  });

  it('envio em partes: uma parte pela URL pré-assinada e outra pelo servidor', async () => {
    await setup();
    const key = `${folder}/partes.bin`;
    const first = randomBytes(5 * 1024 * 1024); // mínimo do S3 para partes que não são a última
    const second = randomBytes(1_000);
    const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');

    const url = (await driver.getPartUploadUrl(key, uploadId, 1, 300, first.length)) as string;
    const put = await fetch(url, { method: 'PUT', body: new Uint8Array(first) });
    expect(put.status).toBe(200);
    const firstEtag = put.headers.get('etag') as string;
    const { etag: secondEtag } = await driver.writePart(key, uploadId, 2, second);

    // A listagem enxerga também a parte que foi direto pela URL pré-assinada.
    expect(await driver.listParts(key, uploadId)).toEqual([
      { partNumber: 1, etag: firstEtag, size: first.length },
      { partNumber: 2, etag: secondEtag, size: second.length },
    ]);

    const done = await driver.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: firstEtag },
      { partNumber: 2, etag: secondEtag },
    ]);
    expect(done).toEqual({ size: first.length + second.length });
    expect(await driver.headObject(key)).toEqual({
      size: first.length + second.length,
      contentType: 'video/mp4',
    });
    await driver.deleteObject(key);

    const aborted = await driver.createMultipartUpload(`${folder}/abortado.bin`, 'video/mp4');
    await driver.abortMultipartUpload(`${folder}/abortado.bin`, aborted.uploadId);
    await driver.abortMultipartUpload(`${folder}/abortado.bin`, aborted.uploadId); // idempotente
    expect(await codeOf(driver.writePart(`${folder}/abortado.bin`, aborted.uploadId, 1, second))).toBe(
      'INVALID_UPLOAD',
    );
    expect(await codeOf(driver.listParts(`${folder}/abortado.bin`, aborted.uploadId))).toBe('INVALID_UPLOAD');
  });

  it('CORS do envio direto: prepara o bucket e a pré-verificação do navegador passa para a origem do sistema', async () => {
    await setup();
    const origin = 'https://octopus.exemplo.com';
    const first = await driver.ensureBrowserUploadAccess([origin]);
    // "updated"/"unchanged": o serviço aceita PutBucketCors. "verified": não aceita (MinIO comunitário), mas o
    // CORS global dele já libera a origem.
    expect(first.status, first.reason).not.toBe('failed');
    const second = await driver.ensureBrowserUploadAccess([origin]);
    expect(second.status).toBe(first.status === 'updated' ? 'unchanged' : first.status);

    const key = `${folder}/cors.bin`;
    const body = randomBytes(1024);
    const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
    try {
      const url = (await driver.getPartUploadUrl(key, uploadId, 1, 300, body.length)) as string;
      // O que o navegador faz antes do PUT de outra origem.
      const preflight = await fetch(url, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' },
      });
      expect(preflight.ok).toBe(true);
      expect(['*', origin]).toContain(preflight.headers.get('access-control-allow-origin'));
      expect(preflight.headers.get('access-control-allow-methods')).toMatch(/PUT/i);
      // O PUT de verdade, com Origin: a resposta precisa liberar a origem e expor o ETag.
      const put = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(body),
        headers: { Origin: origin },
      });
      expect(put.status).toBe(200);
      expect(['*', origin]).toContain(put.headers.get('access-control-allow-origin'));
      expect(put.headers.get('access-control-expose-headers') ?? '').toMatch(/etag|\*/i);
      expect(put.headers.get('etag')).toBeTruthy();

      if (first.status !== 'verified') {
        // Com a regra no bucket, outra origem NÃO é liberada.
        const foreign = await fetch(url, {
          method: 'OPTIONS',
          headers: { Origin: 'https://outro.site', 'Access-Control-Request-Method': 'PUT' },
        });
        expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
      }
    } finally {
      await driver.abortMultipartUpload(key, uploadId);
    }
  });

  /**
   * Estilo virtual (bucket no nome do host), o padrão da AWS, do R2 e do B2. Roda com S3_TEST_VIRTUAL_HOST_DOMAIN
   * (ex.: MinIO com MINIO_DOMAIN=localhost). O nome "<bucket>.<domínio>" não precisa resolver nesta máquina: a
   * requisição vai ao endereço do serviço com o cabeçalho Host que a assinatura cobre.
   */
  it.skipIf(!process.env['S3_TEST_VIRTUAL_HOST_DOMAIN'])(
    'endereço assinado no estilo virtual é aceito pelo serviço (PUT da parte e leitura)',
    async () => {
      await setup();
      const real = new URL(realEndpoint as string);
      const domain = process.env['S3_TEST_VIRTUAL_HOST_DOMAIN'] as string;
      const virtualClient = createS3Client({
        S3_ENDPOINT: `${real.protocol}//${domain}:${real.port}`,
        S3_REGION: process.env['S3_TEST_REGION'] ?? 'us-east-1',
        S3_BUCKET: bucket,
        S3_ACCESS_KEY_ID: process.env['S3_TEST_ACCESS_KEY_ID'],
        S3_SECRET_ACCESS_KEY: process.env['S3_TEST_SECRET_ACCESS_KEY'],
        S3_FORCE_PATH_STYLE: false,
      });
      const virtual = new S3StorageDriver({ bucket, client: virtualClient });
      /** Requisição ao endereço real do serviço, com o Host do endereço assinado. */
      const send = (
        signedUrl: string,
        method: string,
        body?: Buffer,
      ): Promise<{ status: number; body: Buffer }> =>
        new Promise((resolve, reject) => {
          const target = new URL(signedUrl);
          const request = http.request(
            {
              host: real.hostname,
              port: real.port,
              method,
              path: `${target.pathname}${target.search}`,
              headers: { Host: target.host, ...(body ? { 'Content-Length': body.length } : {}) },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('end', () =>
                resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }),
              );
            },
          );
          request.on('error', reject);
          request.end(body);
        });

      const key = `${folder}/virtual.bin`;
      const data = randomBytes(2048);
      const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
      try {
        const partUrl = (await virtual.getPartUploadUrl(key, uploadId, 1, 300, data.length)) as string;
        expect(new URL(partUrl).host).toBe(`${bucket}.${domain}:${real.port}`);
        expect(new URL(partUrl).pathname).toBe(`/${key}`);
        expect((await send(partUrl, 'PUT', data)).status).toBe(200);
        const stored = await driver.listParts(key, uploadId);
        expect(stored).toHaveLength(1);
        await driver.completeMultipartUpload(key, uploadId, stored);
        const read = await send((await virtual.getSignedReadUrl(key, 300)) as string, 'GET');
        expect(read.status).toBe(200);
        expect(read.body.equals(data)).toBe(true);
      } finally {
        await driver.abortMultipartUpload(key, uploadId);
        await driver.deleteObject(key);
        virtualClient.destroy();
      }
    },
  );

  it('parte maior (ou menor) que o previsto é recusada pelo S3: a URL só aceita o tamanho assinado', async () => {
    await setup();
    const key = `${folder}/tamanho-fixo.bin`;
    const expected = randomBytes(64 * 1024);
    const { uploadId } = await driver.createMultipartUpload(key, 'video/mp4');
    try {
      const url = (await driver.getPartUploadUrl(key, uploadId, 1, 300, expected.length)) as string;
      // Como o navegador: PUT só com o corpo; o Content-Length sai do tamanho dele.
      const put = (body: Buffer): Promise<Response> =>
        fetch(url, { method: 'PUT', body: new Uint8Array(body) });

      const bigger = await put(Buffer.concat([expected, randomBytes(1)]));
      expect(bigger.status).toBe(403);
      expect(await bigger.text()).toContain('SignatureDoesNotMatch');
      const muchBigger = await put(randomBytes(6 * 1024 * 1024));
      expect(muchBigger.status).toBe(403);
      const smaller = await put(expected.subarray(0, expected.length - 1));
      expect(smaller.status).toBe(403);
      // Nenhum byte das tentativas recusadas ficou guardado.
      expect(await driver.listParts(key, uploadId)).toEqual([]);

      const exact = await put(expected);
      expect(exact.status).toBe(200);
      expect(await driver.listParts(key, uploadId)).toEqual([
        { partNumber: 1, etag: exact.headers.get('etag'), size: expected.length },
      ]);
    } finally {
      await driver.abortMultipartUpload(key, uploadId);
    }
  });
});
