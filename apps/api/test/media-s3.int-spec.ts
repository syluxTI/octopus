/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { CreateBucketCommand } from '@aws-sdk/client-s3';
import type { UploadSession } from '@polvo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Client } from '../src/infra/storage/s3-storage.driver.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import {
  createLoggedUser,
  createTestApp,
  type LoggedUser,
  openUpload,
  padVideo,
  sampleVideo,
  type TestApp,
} from './helpers/index.js';
import { until } from './infra/support.js';

/**
 * O envio completo contra um serviço S3 de verdade (MinIO, por exemplo): o "navegador" manda as partes direto
 * pelas URLs pré-assinadas e a API conclui sem receber os ETags. Roda só com as variáveis definidas:
 *   S3_TEST_ENDPOINT, S3_TEST_ACCESS_KEY_ID, S3_TEST_SECRET_ACCESS_KEY, S3_TEST_BUCKET (padrão "polvo-test"),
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
      S3_BUCKET: process.env['S3_TEST_BUCKET'] ?? 'polvo-test',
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

  it('cancelar aborta o envio em partes no bucket', async () => {
    const opened = await openUpload(owner.client, video).expect(201);
    const session = opened.body as UploadSession;
    await putDirect(session, 1);
    await owner.client.delete(`/media/uploads/${session.id}`).expect(204);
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
});
