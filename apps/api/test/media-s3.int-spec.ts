/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { CreateBucketCommand } from '@aws-sdk/client-s3';
import type { UploadSession } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Client } from '../src/infra/storage/s3-storage.driver.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { StorageError } from '../src/infra/storage/storage.types.js';
import { MediaAccess, MediaPurgedError } from '../src/modules/media/media-access.js';
import { MediaStoragePurgeService } from '../src/modules/media/media-storage-purge.service.js';
import { readUploadState } from '../src/modules/media/upload-state.js';
import {
  createLoggedUser,
  createTestApp,
  type LoggedUser,
  openUpload,
  padVideo,
  sampleVideo,
  TEST_APP_URL,
  type TestApp,
} from './helpers/index.js';
import { until } from './infra/support.js';

/**
 * O envio completo contra um serviço S3 de verdade (MinIO, por exemplo): o "navegador" manda as partes direto
 * pelas URLs pré-assinadas e a API conclui sem receber os ETags. Roda só com as variáveis definidas:
 *   S3_TEST_ENDPOINT, S3_TEST_ACCESS_KEY_ID, S3_TEST_SECRET_ACCESS_KEY, S3_TEST_BUCKET (padrão "octopus-test"),
 *   S3_TEST_REGION (padrão "us-east-1").
 */
const endpoint = process.env['S3_TEST_ENDPOINT'];
const PART_BYTES = 5 * 1024 * 1024; // mínimo do S3 para partes que não são a última

describe.skipIf(!endpoint)('mídia com armazenamento S3 (serviço real em S3_TEST_ENDPOINT)', () => {
  let ctx: TestApp;
  let owner: LoggedUser;
  let video: Buffer;

  /** Envia a parte como o front faz: PUT direto no endereço assinado, sem cabeçalhos extras. */
  const putDirect = async (session: UploadSession, partNumber: number): Promise<void> => {
    const target = session.parts.find((part) => part.partNumber === partNumber);
    const start = (partNumber - 1) * session.partSize;
    const body = new Uint8Array(video.subarray(start, start + session.partSize));
    const response = await fetch(target?.uploadUrl as string, { method: 'PUT', body });
    expect(response.status).toBe(200);
  };

  beforeAll(async () => {
    const s3 = {
      S3_ENDPOINT: endpoint as string,
      S3_REGION: process.env['S3_TEST_REGION'] ?? 'us-east-1',
      S3_BUCKET: process.env['S3_TEST_BUCKET'] ?? 'octopus-test',
      S3_ACCESS_KEY_ID: process.env['S3_TEST_ACCESS_KEY_ID'] ?? '',
      S3_SECRET_ACCESS_KEY: process.env['S3_TEST_SECRET_ACCESS_KEY'] ?? '',
    };
    const client = createS3Client({ ...s3, S3_FORCE_PATH_STYLE: true });
    await client.send(new CreateBucketCommand({ Bucket: s3.S3_BUCKET })).catch(() => undefined); // já existe
    client.destroy();

    ctx = await createTestApp({
      ...s3,
      S3_FORCE_PATH_STYLE: 'true',
      STORAGE_DRIVER: 's3',
      PROCESS_ROLE: 'all',
      MEDIA_PART_BYTES: String(PART_BYTES),
      MEDIA_UPLOAD_TTL_HOURS: '6',
      // Limpeza por espaço (último teste): teto de 1 byte e sem prazo mínimo — qualquer vídeo parado é elegível.
      // O job do agendador só roda na subida (banco vazio) e depois a cada 24 h: não interfere nos outros testes.
      STORAGE_QUOTA_BYTES: '1',
      STORAGE_PURGE_MIN_AGE_DAYS: '0',
      STORAGE_PURGE_SCAN_MINUTES: '1440',
    });
    owner = await createLoggedUser(ctx, 'CLIENT');
    video = padVideo(await sampleVideo('vertical'), PART_BYTES + 100_000);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('partes direto no bucket, conclusão sem ETags, miniatura e prévia por endereço assinado', async () => {
    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    expect(session.partCount).toBe(2);
    for (const part of session.parts) expect(part.uploadUrl).toContain('X-Amz-Signature=');

    // Só a parte 1 chegou: a API confere no armazenamento e diz qual falta, sem destruir o envio.
    await putDirect(session, 1);
    const incomplete = await owner.client.post(`/media/uploads/${session.id}/complete`);
    expect(incomplete.status).toBe(409);
    expect(incomplete.body).toMatchObject({ code: 'UPLOAD_INVALID_STATE', meta: { missingParts: [2] } });

    await putDirect(session, 2);
    const done = await owner.client.post(`/media/uploads/${session.id}/complete`).expect(200);
    expect(done.body).toMatchObject({ status: 'READY', width: 360, height: 640, sizeBytes: video.length });
    const again = await owner.client.post(`/media/uploads/${session.id}/complete`).expect(200);
    expect(again.body.id).toBe(session.id);

    // Miniatura gerada pelo worker a partir do arquivo baixado do bucket.
    let thumbnailUrl: string | null = null;
    await until(
      async () => {
        const detail = await owner.client.get(`/media/${session.id}`);
        thumbnailUrl = detail.body.thumbnailUrl as string | null;
        return thumbnailUrl !== null;
      },
      20_000,
      'miniatura do vídeo no S3',
    );
    const thumbnail = await owner.client.get(thumbnailUrl as unknown as string).expect(200);
    expect(thumbnail.headers['content-type']).toBe('image/jpeg');

    // Prévia: 302 para o endereço assinado, que entrega o arquivo montado (e aceita Range direto no bucket).
    const content = await owner.client.get(`/media/${session.id}/content`).redirects(0);
    expect(content.status).toBe(302);
    const signed = content.headers['location'] as string;
    const file = await fetch(signed);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(video)).toBe(true);
    const slice = await fetch(signed, { headers: { Range: 'bytes=0-9' } });
    expect(slice.status).toBe(206);

    // Exclusão apaga o vídeo e a miniatura do bucket.
    const asset = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: session.id } });
    await owner.client.delete(`/media/${session.id}`).expect(204);
    const storage = ctx.app.get(StorageService);
    expect(await storage.headObject(asset.storageKey)).toBeNull();
    expect(await storage.headObject(asset.thumbnailKey as string)).toBeNull();
  });

  it('como o navegador: pré-verificação e PUT de outra origem (CORS), conclusão sem ler ETag e leitura de volta', async () => {
    // Na subida a API preparou o bucket para a origem do sistema (APP_URL).
    const access = await ctx.app.get(StorageService).browserUploadAccess;
    expect(access?.status, access?.reason).not.toBe('failed');
    expect(access?.rule.AllowedOrigins).toEqual([TEST_APP_URL]);

    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    for (const part of session.parts) {
      const url = part.uploadUrl as string;
      // (a) Validade do endereço = prazo do envio (6 h aqui) e tamanho exato assinado.
      const query = new URL(url).searchParams;
      expect(query.get('X-Amz-Expires')).toBe(String(6 * 3600));
      expect(query.get('X-Amz-SignedHeaders')).toBe('content-length;host');

      // (b) O navegador pergunta antes (OPTIONS) se pode fazer o PUT a partir da origem do Octopus.
      const preflight = await fetch(url, {
        method: 'OPTIONS',
        headers: { Origin: TEST_APP_URL, 'Access-Control-Request-Method': 'PUT' },
      });
      expect(preflight.ok, `pré-verificação da parte ${part.partNumber}`).toBe(true);
      expect(['*', TEST_APP_URL]).toContain(preflight.headers.get('access-control-allow-origin'));
      expect(preflight.headers.get('access-control-allow-methods')).toMatch(/PUT/i);

      // O PUT como o front faz (só o corpo), com o Origin que o navegador acrescenta.
      const start = (part.partNumber - 1) * session.partSize;
      const body = new Uint8Array(video.subarray(start, start + session.partSize));
      const put = await fetch(url, { method: 'PUT', body, headers: { Origin: TEST_APP_URL } });
      expect(put.status).toBe(200);
      // Sem estes cabeçalhos o navegador trataria o envio como falho (e não leria o ETag).
      expect(['*', TEST_APP_URL]).toContain(put.headers.get('access-control-allow-origin'));
      expect(put.headers.get('access-control-expose-headers') ?? '').toMatch(/etag|\*/i);
    }

    // (c) A conclusão não recebe ETag algum: a API confere as partes no armazenamento.
    const done = await owner.client.post(`/media/uploads/${session.id}/complete`).send({}).expect(200);
    expect(done.body).toMatchObject({ status: 'READY', sizeBytes: video.length, purgedAt: null });

    // Leitura de volta pelo endereço assinado, de outra origem.
    const content = await owner.client.get(`/media/${session.id}/content`).redirects(0);
    expect(content.status).toBe(302);
    const file = await fetch(content.headers['location'] as string, { headers: { Origin: TEST_APP_URL } });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(video)).toBe(true);

    // (f) Redes que BUSCAM o vídeo por endereço (Instagram): link público temporário, com HEAD e Range.
    const media = await ctx.app.get(MediaAccess).forPublishing(session.id);
    const publicUrl = (await media?.getPublicUrl(3600)) as string;
    expect(new URL(publicUrl).searchParams.get('X-Amz-Expires')).toBe('3600');
    const fetched = await fetch(publicUrl);
    expect(fetched.status).toBe(200);
    expect(Number(fetched.headers.get('content-length'))).toBe(video.length);
    expect(fetched.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await fetched.arrayBuffer()).equals(video)).toBe(true);
    const tail = await fetch(publicUrl, { headers: { Range: `bytes=${video.length - 10}-` } });
    expect(tail.status).toBe(206);
    expect(Buffer.from(await tail.arrayBuffer()).equals(video.subarray(video.length - 10))).toBe(true);
    // O link é só de leitura: não serve para gravar por cima do vídeo.
    const overwrite = await fetch(publicUrl, { method: 'PUT', body: new Uint8Array(10) });
    expect(overwrite.status).toBe(403);

    await owner.client.delete(`/media/${session.id}`).expect(204);
  });

  it('cancelar aborta o envio em partes no bucket', async () => {
    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    await putDirect(session, 1);
    const row = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: session.id } });
    const uploadId = readUploadState(row.uploadState)?.uploadId as string;
    const storage = ctx.app.get(StorageService);
    expect(await storage.listParts(row.storageKey, uploadId)).toHaveLength(1);
    await owner.client.delete(`/media/uploads/${session.id}`).expect(204);
    // (g) As partes já enviadas saíram do bucket: o envio não existe mais lá.
    await expect(storage.listParts(row.storageKey, uploadId)).rejects.toSatisfy(
      (error) => error instanceof StorageError && error.code === 'INVALID_UPLOAD',
    );
    expect(await storage.headObject(row.storageKey)).toBeNull();
    // O endereço assinado da parte deixa de valer: o envio não existe mais. (O corpo tem o tamanho exato da
    // parte 2; com outro tamanho a recusa seria pela assinatura, antes de o S3 olhar o envio.)
    const target = session.parts[1]?.uploadUrl as string;
    const response = await fetch(target, { method: 'PUT', body: new Uint8Array(video.subarray(PART_BYTES)) });
    expect(response.status).toBe(404);
  });

  it('parte maior que o previsto é recusada pelo S3: cada endereço só aceita o tamanho exato da sua parte', async () => {
    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    const [first, last] = session.parts.map((part) => part.uploadUrl as string) as [string, string];
    for (const url of [first, last]) {
      expect(new URL(url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    }
    // Como o front: PUT só com o corpo (o Content-Length sai do tamanho dele), sem cabeçalhos próprios.
    const put = (url: string, bytes: number): Promise<Response> =>
      fetch(url, { method: 'PUT', body: new Uint8Array(bytes) });
    const lastSize = video.length - PART_BYTES;

    // Um byte a mais, o dobro, e a última parte (menor) recebendo uma parte inteira: tudo recusado.
    for (const [url, bytes] of [
      [first, PART_BYTES + 1],
      [first, PART_BYTES * 2],
      [last, lastSize + 1],
      [last, PART_BYTES],
    ] as const) {
      const response = await put(url, bytes);
      expect(response.status, `${bytes} bytes`).toBe(403);
      expect(await response.text()).toContain('SignatureDoesNotMatch');
    }
    // Nada ficou guardado no bucket: para a API, as duas partes continuam faltando.
    const incomplete = await owner.client.post(`/media/uploads/${session.id}/complete`).expect(409);
    expect(incomplete.body).toMatchObject({ code: 'UPLOAD_INVALID_STATE', meta: { missingParts: [1, 2] } });

    // Com o tamanho exato, as mesmas URLs aceitam e o envio conclui.
    await putDirect(session, 1);
    await putDirect(session, 2);
    const done = await owner.client.post(`/media/uploads/${session.id}/complete`).expect(200);
    expect(done.body).toMatchObject({ status: 'READY', sizeBytes: video.length });
    await owner.client.delete(`/media/${session.id}`).expect(204);
  });

  it('limpeza por espaço: o arquivo sai do bucket, a miniatura fica e a prévia responde 410', async () => {
    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    await putDirect(session, 1);
    await putDirect(session, 2);
    await owner.client.post(`/media/uploads/${session.id}/complete`).expect(200);
    await until(
      async () => (await owner.client.get(`/media/${session.id}`)).body.thumbnailUrl !== null,
      20_000,
      'miniatura do vídeo no S3',
    );
    const access = ctx.app.get(MediaAccess);
    const reading = await access.forPublishing(session.id);

    const result = await ctx.app.get(MediaStoragePurgeService).run(new Date(Date.now() + 1000));
    expect(result.purged).toEqual([session.id]);

    const storage = ctx.app.get(StorageService);
    const asset = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id: session.id } });
    expect(asset.purgedAt).not.toBeNull();
    expect(await storage.headObject(asset.storageKey)).toBeNull();
    expect(await storage.headObject(asset.thumbnailKey as string)).not.toBeNull();

    const content = await owner.client.get(`/media/${session.id}/content`).redirects(0);
    expect(content.status).toBe(410);
    expect(content.body).toMatchObject({ code: 'MEDIA_PURGED' });
    const detail = await owner.client.get(`/media/${session.id}`).expect(200);
    await owner.client.get(detail.body.thumbnailUrl as string).expect(200);

    // Quem publica: não abre mais; e quem já tinha aberto recebe o erro identificável (no S3, também ao pedir o
    // link público — que seria assinado sem consultar o bucket).
    expect(await access.forPublishing(session.id)).toBeNull();
    await expect(reading?.getPublicUrl(60)).rejects.toBeInstanceOf(MediaPurgedError);
    await expect(reading?.openStream()).rejects.toBeInstanceOf(MediaPurgedError);

    await owner.client.delete(`/media/${session.id}`).expect(204);
    expect(await storage.headObject(asset.thumbnailKey as string)).toBeNull();
  });
});
