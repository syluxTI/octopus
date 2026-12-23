/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import type { MediaAsset, MediaListResponse, UploadSession } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { StorageError } from '../src/infra/storage/storage.types.js';
import { readUploadState } from '../src/modules/media/upload-state.js';
import {
  binaryParser,
  createLoggedUser,
  createReadyMedia,
  createTestApp,
  type LoggedUser,
  openUpload,
  sampleVideo,
  sendParts,
  type TestApp,
} from './helpers/index.js';

const UNKNOWN_ID = '0193a1b2-0000-7000-8000-00000000dead';

describe('mídia: lista, detalhe, prévia e exclusão', () => {
  let ctx: TestApp;
  let storage: StorageService;
  let owner: LoggedUser;
  let stranger: LoggedUser;
  let admin: LoggedUser;
  let video: Buffer;

  const ready = (overrides: Partial<Parameters<typeof createReadyMedia>[1]> = {}, user: LoggedUser = owner) =>
    createReadyMedia(ctx, { workspaceId: user.workspaceId, uploadedById: user.user.id, ...overrides });

  beforeAll(async () => {
    ctx = await createTestApp();
    storage = ctx.app.get(StorageService);
    owner = await createLoggedUser(ctx, 'CLIENT');
    stranger = await createLoggedUser(ctx, 'CLIENT');
    admin = await createLoggedUser(ctx, 'ADMIN');
    video = await sampleVideo('vertical');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('a fábrica createReadyMedia entrega um vídeo READY que a API serve', async () => {
    const media = await ready({ originalName: 'pronto.mp4', withThumbnail: true });
    const response = await owner.client.get(`/media/${media.id}`).expect(200);
    const body = response.body as MediaAsset;
    expect(body).toMatchObject({
      id: media.id,
      originalName: 'pronto.mp4',
      status: 'READY',
      sizeBytes: video.length,
      mimeType: 'video/mp4',
      durationMs: 1000,
      width: 360,
      height: 640,
      fps: 25,
      videoCodec: 'h264',
      audioCodec: 'aac',
      contentUrl: `/api/v1/media/${media.id}/content`,
      publicationCount: 0,
    });
    expect(body.thumbnailUrl).toMatch(new RegExp(`^/api/v1/media/${media.id}/thumbnail\\?v=[0-9a-z]+$`));
    expect(body.compatibility).toHaveLength(5);
    // Nada interno sai na resposta.
    expect(JSON.stringify(response.body)).not.toContain(media.storageKey);
    expect(response.body).not.toHaveProperty('storageKey');
    expect(response.body).not.toHaveProperty('uploadState');
    expect(response.body).not.toHaveProperty('workspaceId');
  });

  it('compatibility explica por destino quando a rede não aceita o arquivo', async () => {
    const long = await ready({ durationMs: 200_000, sizeBytes: 400 * 1024 * 1024 });
    const response = await owner.client.get(`/media/${long.id}`).expect(200);
    const byDestination = new Map(
      (response.body as MediaAsset).compatibility.map((item) => [item.destination, item]),
    );
    expect(byDestination.get('YOUTUBE_SHORTS')).toMatchObject({ ok: false });
    expect(byDestination.get('YOUTUBE_SHORTS')?.reasons[0]).toContain('3 minutos');
    expect(byDestination.get('INSTAGRAM_REELS')?.reasons[0]).toContain('300 MB');
    expect(byDestination.get('YOUTUBE_VIDEO')).toEqual({
      destination: 'YOUTUBE_VIDEO',
      ok: true,
      reasons: [],
    });
  });

  describe('GET /media', () => {
    let listUser: LoggedUser;

    beforeAll(async () => {
      listUser = await createLoggedUser(ctx, 'CLIENT');
      const base = Date.now() - 60_000;
      const names = ['Aula de Surf.mp4', 'bastidores.mp4', 'aula de remo.mov', 'entrevista.mp4'];
      for (const [index, originalName] of names.entries()) {
        const media = await ready({ originalName }, listUser);
        await ctx.prisma.mediaAsset.update({
          where: { id: media.id },
          data: { createdAt: new Date(base + index * 1_000) },
        });
      }
      const rejected = await ready({ originalName: 'deitado.mp4' }, listUser);
      await ctx.prisma.mediaAsset.update({
        where: { id: rejected.id },
        data: {
          status: 'REJECTED',
          rejectionReason: 'O vídeo tem 640×360 (horizontal).',
          createdAt: new Date(base - 5_000),
        },
      });
      await ready({ originalName: 'aula de outra área.mp4' }, stranger);
    });

    it('lista só a área ativa, mais recentes primeiro, com paginação', async () => {
      const first = await listUser.client.get('/media?pageSize=2').expect(200);
      const page = first.body as MediaListResponse;
      expect(page).toMatchObject({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
      expect(page.items.map((item) => item.originalName)).toEqual(['entrevista.mp4', 'aula de remo.mov']);

      const last = await listUser.client.get('/media?pageSize=2&page=3').expect(200);
      expect((last.body as MediaListResponse).items.map((item) => item.originalName)).toEqual([
        'deitado.mp4',
      ]);

      const all = await listUser.client.get('/media').expect(200);
      expect((all.body as MediaListResponse).items.map((item) => item.originalName)).not.toContain(
        'aula de outra área.mp4',
      );
    });

    it('busca pelo nome (sem diferenciar maiúsculas) e filtra pela situação', async () => {
      const search = await listUser.client.get('/media?search=AULA').expect(200);
      expect((search.body as MediaListResponse).items.map((item) => item.originalName)).toEqual([
        'aula de remo.mov',
        'Aula de Surf.mp4',
      ]);
      const status = await listUser.client.get('/media?status=REJECTED').expect(200);
      const rejected = (status.body as MediaListResponse).items;
      expect(rejected.map((item) => item.originalName)).toEqual(['deitado.mp4']);
      expect(rejected[0]).toMatchObject({
        compatibility: [],
        rejectionReason: 'O vídeo tem 640×360 (horizontal).',
      });
      const both = await listUser.client.get('/media?search=aula&status=REJECTED').expect(200);
      expect(both.body.total).toBe(0);

      expect((await listUser.client.get('/media?status=APAGADO')).status).toBe(422);
      expect((await listUser.client.get('/media?pageSize=1000')).status).toBe(422);
    });

    it('ADMIN enxerga os vídeos da área que escolher', async () => {
      const own = await admin.client.get('/media').expect(200);
      expect(own.body.total).toBe(0);
      const chosen = await admin.client.inWorkspace(listUser.workspaceId).get('/media').expect(200);
      expect(chosen.body.total).toBe(5);
    });
  });

  describe('prévia (GET /media/:id/content)', () => {
    it('entrega o vídeo inteiro e aceita Range (206), com cache privado', async () => {
      const media = await ready();
      const url = `/media/${media.id}/content`;

      const full = await owner.client.get(url).buffer(true).parse(binaryParser).expect(200);
      expect(full.headers['content-type']).toBe('video/mp4');
      expect(full.headers['accept-ranges']).toBe('bytes');
      expect(full.headers['content-length']).toBe(String(video.length));
      expect(full.headers['cache-control']).toMatch(/^private, max-age=\d+$/);
      expect(full.headers['x-content-type-options']).toBe('nosniff');
      expect((full.body as Buffer).equals(video)).toBe(true);

      const slice = await owner.client
        .get(url)
        .set('Range', 'bytes=100-199')
        .buffer(true)
        .parse(binaryParser)
        .expect(206);
      expect(slice.headers['content-range']).toBe(`bytes 100-199/${video.length}`);
      expect(slice.headers['content-length']).toBe('100');
      expect((slice.body as Buffer).equals(video.subarray(100, 200))).toBe(true);

      const tail = await owner.client
        .get(url)
        .set('Range', 'bytes=-50')
        .buffer(true)
        .parse(binaryParser)
        .expect(206);
      expect(tail.headers['content-range']).toBe(
        `bytes ${video.length - 50}-${video.length - 1}/${video.length}`,
      );
      expect((tail.body as Buffer).equals(video.subarray(video.length - 50))).toBe(true);

      const open = await owner.client
        .get(url)
        .set('Range', `bytes=${video.length - 10}-`)
        .buffer(true)
        .parse(binaryParser);
      expect(open.status).toBe(206);
      expect((open.body as Buffer).equals(video.subarray(video.length - 10))).toBe(true);

      // Fim além do arquivo é ajustado; início além do arquivo não tem o que entregar.
      const clipped = await owner.client
        .get(url)
        .set('Range', 'bytes=0-99999999')
        .buffer(true)
        .parse(binaryParser);
      expect(clipped.status).toBe(206);
      expect(clipped.headers['content-range']).toBe(`bytes 0-${video.length - 1}/${video.length}`);
      const beyond = await owner.client.get(url).set('Range', `bytes=${video.length}-`);
      expect(beyond.status).toBe(416);
      expect(beyond.headers['content-range']).toBe(`bytes */${video.length}`);
      // Cabeçalho malformado é ignorado: vem o arquivo inteiro.
      await owner.client.get(url).set('Range', 'pedaços=1-2').buffer(true).parse(binaryParser).expect(200);
    });

    it('com armazenamento S3 redireciona (302) para um endereço assinado de curta duração', async () => {
      const media = await ready();
      const signed = 'https://bucket.exemplo.test/media/video.mp4?X-Amz-Signature=abc';
      const sign = vi.spyOn(storage, 'getSignedReadUrl').mockResolvedValueOnce(signed);
      const response = await owner.client.get(`/media/${media.id}/content`).redirects(0);
      expect(response.status).toBe(302);
      expect(response.headers['location']).toBe(signed);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(sign).toHaveBeenCalledWith(media.storageKey, 600);
      sign.mockRestore();
    });

    it('vídeo de outra área ou inexistente: 404; ainda em envio: 409 MEDIA_NOT_READY', async () => {
      const media = await ready();
      expect((await stranger.client.get(`/media/${media.id}/content`)).status).toBe(404);
      expect((await stranger.client.get(`/media/${media.id}`)).status).toBe(404);
      expect((await stranger.client.get(`/media/${media.id}/thumbnail`)).status).toBe(404);
      expect((await admin.client.get(`/media/${media.id}`)).status).toBe(404);
      expect((await admin.client.inWorkspace(owner.workspaceId).get(`/media/${media.id}`)).status).toBe(200);
      // Prévia e miniatura são abertas por <video>/<img>, sem o cabeçalho da área: o ADMIN abre as de qualquer área.
      const withThumbnail = await ready({ withThumbnail: true });
      expect((await admin.client.get(`/media/${withThumbnail.id}/content`)).status).toBe(200);
      expect((await admin.client.get(`/media/${withThumbnail.id}/thumbnail`)).status).toBe(200);
      expect((await stranger.client.get(`/media/${withThumbnail.id}/thumbnail`)).status).toBe(404);
      expect((await stranger.client.get(`/media/${withThumbnail.id}/content`)).status).toBe(404);
      expect((await owner.client.get(`/media/${UNKNOWN_ID}/content`)).status).toBe(404);
      expect((await owner.client.get('/media/nao-e-uuid')).status).toBe(422);

      const opened = await openUpload(owner.client, video).expect(201);
      const uploading = await owner.client.get(`/media/${opened.body.id as string}/content`);
      expect(uploading.status).toBe(409);
      expect(uploading.body.code).toBe('MEDIA_NOT_READY');
      const detail = await owner.client.get(`/media/${opened.body.id as string}`).expect(200);
      expect(detail.body).toMatchObject({
        status: 'UPLOADING',
        compatibility: [],
        durationMs: null,
        thumbnailUrl: null,
      });
    });
  });

  describe('miniatura (GET /media/:id/thumbnail)', () => {
    it('404 enquanto não existe; depois, image/jpeg com cache privado', async () => {
      const without = await ready();
      const missing = await owner.client.get(`/media/${without.id}/thumbnail`);
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('NOT_FOUND');

      const media = await ready({ withThumbnail: true });
      const response = await owner.client
        .get(`/media/${media.id}/thumbnail`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.headers['cache-control']).toMatch(/^private, max-age=\d+/);
      const jpeg = response.body as Buffer;
      expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(response.headers['content-length']).toBe(String(jpeg.length));
    });
  });

  describe('DELETE /media/:id', () => {
    it('apaga o registro, o arquivo e a miniatura, e registra na auditoria', async () => {
      const media = await ready({ withThumbnail: true });
      expect((await stranger.client.delete(`/media/${media.id}`)).status).toBe(404);
      expect(await storage.headObject(media.storageKey)).not.toBeNull();

      await owner.client.delete(`/media/${media.id}`).expect(204);
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: media.id } })).toBeNull();
      expect(await storage.headObject(media.storageKey)).toBeNull();
      expect(await storage.headObject(media.thumbnailKey as string)).toBeNull();
      const [audit] = await ctx.prisma.auditLog.findMany({
        where: { action: 'media.deleted', entityId: media.id },
      });
      expect(audit).toMatchObject({ userId: owner.user.id, workspaceId: owner.workspaceId, entity: 'media' });
      expect(JSON.stringify(audit?.meta)).not.toContain(media.storageKey);

      expect((await owner.client.delete(`/media/${media.id}`)).status).toBe(404);
      expect((await owner.client.get(`/media/${media.id}`)).status).toBe(404);
    });

    it('vídeo usado em publicação: 409 MEDIA_IN_USE e nada é apagado', async () => {
      const media = await ready();
      await ctx.prisma.publication.create({
        data: {
          workspaceId: owner.workspaceId,
          createdById: owner.user.id,
          mediaAssetId: media.id,
          baseText: 'Legenda de teste',
          mode: 'NOW',
        },
      });
      const detail = await owner.client.get(`/media/${media.id}`).expect(200);
      expect(detail.body.publicationCount).toBe(1);

      const response = await owner.client.delete(`/media/${media.id}`);
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('MEDIA_IN_USE');
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: media.id } })).not.toBeNull();
      expect(await storage.headObject(media.storageKey)).not.toBeNull();
      expect(
        await ctx.prisma.auditLog.count({ where: { action: 'media.deleted', entityId: media.id } }),
      ).toBe(0);
    });

    it('vídeo ainda em envio: aborta as partes e apaga o registro', async () => {
      const opened = await openUpload(owner.client, video).expect(201);
      await sendParts(owner.client, opened.body as UploadSession, video);
      const asset = await ctx.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: opened.body.id as string },
      });
      const uploadId = readUploadState(asset.uploadState)?.uploadId as string;
      expect(await storage.listParts(asset.storageKey, uploadId)).toHaveLength(1);

      await owner.client.delete(`/media/${asset.id}`).expect(204);
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: asset.id } })).toBeNull();
      await expect(storage.listParts(asset.storageKey, uploadId)).rejects.toBeInstanceOf(StorageError);
    });
  });
});
