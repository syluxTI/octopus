/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import type { RealtimeEvent, UploadSession } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { QUEUES } from '../src/infra/amqp/topology.js';
import { RealtimeBus } from '../src/infra/realtime/realtime-bus.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { StorageError } from '../src/infra/storage/storage.types.js';
import { MediaProbeService } from '../src/modules/media/media-probe.service.js';
import { MediaThumbnailService } from '../src/modules/media/media-thumbnail.service.js';
import {
  MediaUploadCleanupService,
  STALLED_COMPLETION_MINUTES,
} from '../src/modules/media/media-upload-cleanup.service.js';
import { readUploadState, thumbnailKeyFor } from '../src/modules/media/upload-state.js';
import { ConsumerRegistry } from '../src/worker/consumer-registry.js';
import {
  createLoggedUser,
  createReadyMedia,
  createTestApp,
  type LoggedUser,
  openUpload,
  sampleVideo,
  sampleVideoPath,
  sendParts,
  type TestApp,
  uploadVideo,
} from './helpers/index.js';
import { until } from './infra/support.js';

const UNKNOWN_ID = '0193a1b2-0000-7000-8000-00000000dead';

describe('mídia no worker: miniatura em segundo plano e limpeza de envios', () => {
  let ctx: TestApp;
  let storage: StorageService;
  let owner: LoggedUser;
  let video: Buffer;
  const events: RealtimeEvent[] = [];

  beforeAll(async () => {
    // API e worker no mesmo processo: o consumidor de `midia.processar` e o agendador ficam ativos.
    ctx = await createTestApp({ PROCESS_ROLE: 'all' });
    storage = ctx.app.get(StorageService);
    owner = await createLoggedUser(ctx, 'CLIENT');
    video = await sampleVideo('vertical');
    const bus = ctx.app.get(RealtimeBus);
    bus.subscribe((event) => events.push(event));
    await bus.whenSubscribed();
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe('miniatura', () => {
    it('depois do envio aprovado, a miniatura é gerada pela fila e a tela é avisada (media.updated)', async () => {
      expect(ctx.app.get(ConsumerRegistry).activeQueues).toContain(QUEUES.MEDIA_PROCESS);
      const response = await uploadVideo(owner.client, video);
      expect(response.status).toBe(200);
      const id = response.body.id as string;
      // Aprovado na hora; a miniatura vem depois.
      expect(response.body).toMatchObject({ status: 'READY', thumbnailUrl: null });

      await until(
        () => events.some((event) => event.type === 'media.updated' && event.mediaAssetId === id),
        15_000,
        'evento media.updated da miniatura',
      );
      const event = events.find((item) => item.type === 'media.updated' && item.mediaAssetId === id);
      expect(event).toMatchObject({
        type: 'media.updated',
        workspaceId: owner.workspaceId,
        mediaAssetId: id,
      });

      const detail = await owner.client.get(`/media/${id}`).expect(200);
      expect(detail.body.status).toBe('READY');
      expect(detail.body.thumbnailUrl).toMatch(new RegExp(`^/api/v1/media/${id}/thumbnail\\?v=`));
      const thumbnail = await owner.client.get(detail.body.thumbnailUrl as string).expect(200);
      expect(thumbnail.headers['content-type']).toBe('image/jpeg');
      const jpeg = thumbnail.body as Buffer;
      expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

      // Mensagem repetida não gera de novo nem avisa de novo.
      const before = events.length;
      expect(await ctx.app.get(MediaThumbnailService).generate(id)).toBe('skipped');
      expect(events).toHaveLength(before);
    });

    it('vídeo recusado também avisa a tela (media.updated) e não ganha miniatura', async () => {
      const response = await uploadVideo(owner.client, await sampleVideo('horizontal'));
      expect(response.status).toBe(422);
      const rejected = await ctx.prisma.mediaAsset.findFirstOrThrow({
        where: { workspaceId: owner.workspaceId, status: 'REJECTED' },
      });
      await until(
        () => events.some((event) => event.type === 'media.updated' && event.mediaAssetId === rejected.id),
        5_000,
        'evento media.updated da recusa',
      );
      expect(await ctx.app.get(MediaThumbnailService).generate(rejected.id)).toBe('skipped');
      expect(rejected.thumbnailKey).toBeNull();
    });

    it('quadro na orientação de exibição, com o lado maior limitado a 720 px', async () => {
      const probe = ctx.app.get(MediaProbeService);
      const upright = jpegSize(await probe.thumbnail(await sampleVideoPath('rotated'), 1000));
      expect(upright).toEqual({ width: 360, height: 640 }); // gravado 640×360 com rotação de 90°
      const tall = jpegSize(await probe.thumbnail(await sampleVideoPath('vertical'), 1000));
      expect(tall).toEqual({ width: 360, height: 640 }); // menor que o limite: não amplia
      // Duração informada maior que a real: cai para o primeiro quadro em vez de falhar.
      expect(jpegSize(await probe.thumbnail(await sampleVideoPath('vertical'), 60_000))).toEqual(tall);
    });

    it('falha ao gerar a miniatura não derruba o vídeo: continua READY, sem miniatura', async () => {
      const media = await createReadyMedia(ctx, {
        workspaceId: owner.workspaceId,
        uploadedById: owner.user.id,
      });
      const service = ctx.app.get(MediaThumbnailService);
      const broken = vi
        .spyOn(ctx.app.get(MediaProbeService), 'thumbnail')
        .mockRejectedValueOnce(new Error('ffmpeg quebrou'));
      const before = events.length;
      expect(await service.generate(media.id)).toBe('failed');
      broken.mockRestore();

      const detail = await owner.client.get(`/media/${media.id}`).expect(200);
      expect(detail.body).toMatchObject({ status: 'READY', thumbnailUrl: null });
      expect(events).toHaveLength(before);
      expect(await storage.headObject(thumbnailKeyFor(media.storageKey))).toBeNull();

      // Uma nova mensagem gera normalmente.
      expect(await service.generate(media.id)).toBe('created');
      expect(await storage.headObject(thumbnailKeyFor(media.storageKey))).toMatchObject({
        contentType: 'image/jpeg',
      });
    });

    it('vídeo apagado, inexistente ou ainda não aprovado: a mensagem é ignorada', async () => {
      const service = ctx.app.get(MediaThumbnailService);
      expect(await service.generate(UNKNOWN_ID)).toBe('skipped');
      const opened = await openUpload(owner.client, video).expect(201);
      expect(await service.generate(opened.body.id as string)).toBe('skipped');
      await owner.client.delete(`/media/uploads/${opened.body.id as string}`).expect(204);
    });
  });

  describe('limpeza de envios vencidos', () => {
    const expire = async (id: string): Promise<void> => {
      const asset = await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
      await ctx.prisma.mediaAsset.update({
        where: { id },
        data: {
          uploadState: {
            ...readUploadState(asset.uploadState),
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
          },
        },
      });
    };

    it('aborta o envio em partes e remove o registro; envios no prazo e vídeos prontos ficam', async () => {
      const cleanup = ctx.app.get(MediaUploadCleanupService);
      const expired = await openUpload(owner.client, video).expect(201);
      await sendParts(owner.client, expired.body as UploadSession, video);
      const alive = await openUpload(owner.client, video).expect(201);
      const ready = await createReadyMedia(ctx, {
        workspaceId: owner.workspaceId,
        uploadedById: owner.user.id,
      });
      const expiredRow = await ctx.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: expired.body.id as string },
      });
      const uploadId = readUploadState(expiredRow.uploadState)?.uploadId as string;
      await expire(expiredRow.id);

      expect(await cleanup.removeExpired()).toBe(1);
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: expiredRow.id } })).toBeNull();
      await expect(storage.listParts(expiredRow.storageKey, uploadId)).rejects.toBeInstanceOf(StorageError);
      expect(
        await ctx.prisma.mediaAsset.count({ where: { id: { in: [alive.body.id as string, ready.id] } } }),
      ).toBe(2);
      expect(await cleanup.removeExpired()).toBe(0);

      // Pelo relógio: o envio no prazo vence depois de MEDIA_UPLOAD_TTL_HOURS (24 h).
      expect(await cleanup.removeExpired(new Date(Date.now() + 23 * 3_600_000))).toBe(0);
      expect(await cleanup.removeExpired(new Date(Date.now() + 25 * 3_600_000))).toBe(1);
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: alive.body.id as string } })).toBeNull();
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: ready.id } })).not.toBeNull();
    });

    it('conclusão interrompida (processo morreu em PROCESSING) volta para UPLOADING e pode ser repetida', async () => {
      const cleanup = ctx.app.get(MediaUploadCleanupService);
      const opened = await openUpload(owner.client, video).expect(201);
      await sendParts(owner.client, opened.body as UploadSession, video);
      const id = opened.body.id as string;
      const stalledSince = new Date(Date.now() - (STALLED_COMPLETION_MINUTES + 1) * 60_000);
      await ctx.prisma.mediaAsset.update({
        where: { id },
        data: { status: 'PROCESSING', updatedAt: stalledSince },
      });

      // Enquanto está em PROCESSING, ninguém mexe: nem conclusão, nem partes, nem exclusão.
      const busy = await owner.client.post(`/media/uploads/${id}/complete`);
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe('UPLOAD_INVALID_STATE');
      expect((await owner.client.delete(`/media/${id}`)).status).toBe(409);
      expect((await owner.client.delete(`/media/uploads/${id}`)).status).toBe(409);

      // Uma conclusão recente não é tocada; a parada há mais de meia hora, sim.
      expect(await cleanup.recoverStalled(new Date(stalledSince.getTime() + 60_000))).toBe(0);
      expect(await cleanup.recoverStalled()).toBe(1);
      expect((await ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id } })).status).toBe('UPLOADING');
      const done = await owner.client.post(`/media/uploads/${id}/complete`).expect(200);
      expect(done.body.status).toBe('READY');
    });
  });
});

/** Largura e altura de um JPEG (lê o marcador SOF). */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset < jpeg.length) {
    const marker = jpeg[offset + 1] as number;
    const length = jpeg.readUInt16BE(offset + 2);
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isStartOfFrame)
      return { height: jpeg.readUInt16BE(offset + 5), width: jpeg.readUInt16BE(offset + 7) };
    offset += 2 + length;
  }
  throw new Error('JPEG sem marcador de dimensões');
}
