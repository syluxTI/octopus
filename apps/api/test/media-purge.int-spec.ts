/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { appConfigResponseSchema } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, PublicationStatus, TargetStatus } from '../src/generated/prisma/client.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { MediaAccess, MediaPurgedError } from '../src/modules/media/media-access.js';
import { MediaStoragePurgeService } from '../src/modules/media/media-storage-purge.service.js';
import { StorageUsageService } from '../src/modules/system/storage-usage.service.js';
import {
  binaryParser,
  captureRealtime,
  createConnection,
  createLoggedUser,
  createReadyMedia,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';

const DAY_MS = 86_400_000;
const QUOTA = 1000;

/**
 * Limpeza por espaço (decisão P6): teto de 1000 bytes, gatilho em 90% (900) e alvo em 60% (600), prazo de 7 dias.
 * Os tamanhos são os gravados no REGISTRO (os arquivos de teste são pequenos e reais), então a conta fica exata.
 */
describe('mídia: limpeza por espaço (vídeos guardados até o limite)', () => {
  let ctx: TestApp;
  let storage: StorageService;
  let purge: MediaStoragePurgeService;
  let owner: LoggedUser;
  let other: LoggedUser;
  let profileId: string;
  const now = new Date();
  const daysAgo = (days: number): Date => new Date(now.getTime() - days * DAY_MS);
  const videos: Record<string, MediaAsset> = {};

  /** Vídeo READY com tamanho e idade escolhidos. */
  const video = async (
    name: string,
    sizeBytes: number,
    createdDaysAgo: number,
    user: LoggedUser = owner,
    withThumbnail = false,
  ): Promise<MediaAsset> => {
    const created = await createReadyMedia(ctx, {
      workspaceId: user.workspaceId,
      uploadedById: user.user.id,
      originalName: `${name}.mp4`,
      sizeBytes,
      withThumbnail,
    });
    const asset = await ctx.prisma.mediaAsset.update({
      where: { id: created.id },
      data: { createdAt: daysAgo(createdDaysAgo) },
    });
    videos[name] = asset;
    return asset;
  };

  /** Publicação do vídeo, na situação dada, terminada há `finishedDaysAgo` dias (null = não terminou). */
  const publication = async (
    asset: MediaAsset,
    status: PublicationStatus,
    finishedDaysAgo: number | null,
    targetStatus?: TargetStatus,
  ): Promise<void> => {
    const created = await ctx.prisma.publication.create({
      data: {
        workspaceId: asset.workspaceId,
        createdById: asset.uploadedById,
        mediaAssetId: asset.id,
        baseText: 'Texto',
        mode: 'NOW',
        status,
        finishedAt: finishedDaysAgo === null ? null : daysAgo(finishedDaysAgo),
      },
    });
    if (!targetStatus) return;
    await ctx.prisma.publicationTarget.create({
      data: {
        workspaceId: asset.workspaceId,
        publicationId: created.id,
        profileId,
        destination: 'YOUTUBE_SHORTS',
        network: 'YOUTUBE',
        status: targetStatus,
        dueAt: now,
      },
    });
  };

  const purgedNames = async (): Promise<string[]> => {
    const rows = await ctx.prisma.mediaAsset.findMany({
      where: { purgedAt: { not: null } },
      select: { originalName: true },
      orderBy: { originalName: 'asc' },
    });
    return rows.map((row) => row.originalName.replace('.mp4', ''));
  };
  const nameOf = (id: string): string =>
    Object.entries(videos).find(([, asset]) => asset.id === id)?.[0] ?? id;
  const setQuota = (bytes: number): void => {
    (ctx.config.env as { STORAGE_QUOTA_BYTES: number }).STORAGE_QUOTA_BYTES = bytes;
  };

  beforeAll(async () => {
    ctx = await createTestApp({
      STORAGE_QUOTA_BYTES: String(QUOTA),
      STORAGE_PURGE_AT_PERCENT: '90',
      STORAGE_PURGE_TO_PERCENT: '60',
      STORAGE_PURGE_MIN_AGE_DAYS: '7',
    });
    storage = ctx.app.get(StorageService);
    purge = ctx.app.get(MediaStoragePurgeService);
    owner = await createLoggedUser(ctx, 'CLIENT');
    other = await createLoggedUser(ctx, 'CLIENT');
    profileId = (await createConnection(ctx, { workspaceId: owner.workspaceId, network: 'YOUTUBE' })).profile
      .id;

    // Elegíveis com publicação, do mais antigo para o mais novo: a (60 d), e (50 d), i (40 d), j (35 d).
    await publication(await video('a', 200, 60, owner, true), 'PUBLISHED', 30);
    await publication(await video('e', 150, 50, other), 'CANCELED', 20); // outra área: o teto é do sistema
    await publication(await video('i', 60, 40), 'PARTIAL', 10, 'FAILED');
    await publication(await video('j', 40, 35), 'FAILED', 9, 'FAILED');
    // Não elegíveis.
    const b = await video('b', 100, 58); // uma publicação terminada e outra ainda agendada
    await publication(b, 'PARTIAL', 30);
    await publication(b, 'SCHEDULED', null, 'SCHEDULED');
    await publication(await video('c', 100, 57), 'PUBLISHED', 30, 'WAITING_LIMIT'); // entrega pendente
    await publication(await video('d', 100, 56), 'PUBLISHED', 2); // terminou há pouco
    await publication(await video('p', 0, 55), 'PROCESSING', null, 'PUBLISHING'); // publicando agora
    // Sem publicação: f é antigo (só entra depois dos publicados), g é recente.
    await video('f', 150, 45);
    await video('g', 50, 1);
    // Envio em andamento, antigo: ocupa espaço, mas nunca entra na limpeza.
    const uploading = await video('h', 50, 44);
    await ctx.prisma.mediaAsset.update({ where: { id: uploading.id }, data: { status: 'UPLOADING' } });
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('sem teto configurado nada é removido, mesmo com vídeos elegíveis', async () => {
    setQuota(0);
    try {
      const result = await purge.run(now);
      expect(result).toMatchObject({ triggered: false, usedBefore: 1000, usedAfter: 1000, purged: [] });
      expect(await purgedNames()).toEqual([]);
      const config = await owner.client.get('/config').expect(200);
      expect(config.body.storage).toEqual({ usedBytes: 1000, quotaBytes: null });
    } finally {
      setQuota(QUOTA);
    }
  });

  it('falha do armazenamento desfaz a marca: o vídeo continua com arquivo e fica para a próxima passada', async () => {
    const spy = vi.spyOn(storage, 'deleteObject').mockRejectedValue(new Error('bucket fora do ar'));
    try {
      const result = await purge.run(now);
      expect(result).toMatchObject({ triggered: true, usedAfter: 1000, purged: [] });
      expect(await purgedNames()).toEqual([]);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'media.purged' } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('acima do gatilho remove os publicados mais antigos, em ordem, e para ao chegar no alvo', async () => {
    const realtime = await captureRealtime(ctx);
    const reading = await ctx.app.get(MediaAccess).forPublishing((videos['a'] as MediaAsset).id);
    try {
      const result = await purge.run(now);
      // 1000 → a (800) → e (650) → i (590 ≤ 600): para. j e f continuam, mesmo elegíveis.
      expect(result.triggered).toBe(true);
      expect(result.purged.map(nameOf)).toEqual(['a', 'e', 'i']);
      expect(result).toMatchObject({ usedBefore: 1000, usedAfter: 590 });
      expect(await purgedNames()).toEqual(['a', 'e', 'i']);

      // Só o ARQUIVO saiu: a linha e a miniatura ficam.
      const a = await ctx.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: (videos['a'] as MediaAsset).id },
      });
      expect(a.purgedAt?.getTime()).toBe(now.getTime());
      expect(a.status).toBe('READY');
      expect(await storage.headObject(a.storageKey)).toBeNull();
      expect(await storage.headObject(a.thumbnailKey as string)).not.toBeNull();
      // Os não elegíveis continuam com o arquivo.
      for (const name of ['b', 'c', 'd', 'p', 'f', 'g', 'j']) {
        expect(await storage.headObject((videos[name] as MediaAsset).storageKey), name).not.toBeNull();
      }

      // Auditoria por área, sem usuário (ação do sistema) e sem dados sensíveis.
      const audit = await ctx.prisma.auditLog.findMany({ where: { action: 'media.purged' } });
      expect(audit).toHaveLength(3);
      const auditA = audit.find((row) => row.entityId === a.id);
      expect(auditA).toMatchObject({ workspaceId: owner.workspaceId, userId: null, entity: 'media' });
      expect(auditA?.meta).toEqual({ reason: 'storage_quota', kind: 'published', sizeBytes: 200 });
      expect(JSON.stringify(audit.map((row) => row.meta))).not.toContain(a.storageKey);
      expect(audit.find((row) => row.entityId === (videos['e'] as MediaAsset).id)?.workspaceId).toBe(
        other.workspaceId,
      );

      // As telas da área são avisadas.
      const event = await realtime.waitFor(
        (item) => item.type === 'media.updated' && item.mediaAssetId === a.id,
      );
      expect(event.workspaceId).toBe(owner.workspaceId);

      // Quem já tinha aberto o vídeo para publicar recebe um erro identificável ao ler.
      await expect(reading?.openStream()).rejects.toBeInstanceOf(MediaPurgedError);
      await expect(reading?.getPublicUrl(60)).rejects.toMatchObject({ code: 'MEDIA_PURGED' });
    } finally {
      realtime.stop();
    }
  });

  it('repetir não remove mais nada (o uso ficou abaixo do gatilho)', async () => {
    const result = await purge.run(now);
    expect(result).toMatchObject({ triggered: false, usedBefore: 590, purged: [] });
    expect(await purgedNames()).toEqual(['a', 'e', 'i']);
  });

  it('vídeo removido: purgedAt na saída, prévia 410, miniatura servida, não abre para publicar', async () => {
    const a = videos['a'] as MediaAsset;
    const detail = await owner.client.get(`/media/${a.id}`).expect(200);
    expect(detail.body.purgedAt).toBe(now.toISOString());
    expect(detail.body.status).toBe('READY');
    expect(detail.body.compatibility).toEqual([]);
    expect(detail.body.thumbnailUrl).toContain(`/media/${a.id}/thumbnail`);
    const kept = await owner.client.get(`/media/${(videos['j'] as MediaAsset).id}`).expect(200);
    expect(kept.body.purgedAt).toBeNull();
    const list = await owner.client.get('/media').expect(200);
    expect(
      (list.body.items as { id: string; purgedAt: string | null }[]).find((item) => item.id === a.id)
        ?.purgedAt,
    ).toBe(now.toISOString());

    const content = await owner.client.get(`/media/${a.id}/content`);
    expect(content.status).toBe(410);
    expect(content.body).toMatchObject({ code: 'MEDIA_PURGED' });
    const thumbnail = await owner.client
      .get(`/media/${a.id}/thumbnail`)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(thumbnail.headers['content-type']).toBe('image/jpeg');
    expect((thumbnail.body as Buffer).length).toBeGreaterThan(100);

    const access = ctx.app.get(MediaAccess);
    expect(await access.forPublishing(a.id)).toBeNull();
    expect(await access.unavailableReason(a.id)).toBe('PURGED');
    expect(await access.unavailableReason((videos['j'] as MediaAsset).id)).toBeNull();

    // Exclusão: as regras de sempre (vídeo usado em publicação não pode ser apagado).
    const remove = await owner.client.delete(`/media/${a.id}`);
    expect(remove.status).toBe(409);
    expect(remove.body).toMatchObject({ code: 'MEDIA_IN_USE' });
  });

  it('GET /config mostra o uso do sistema inteiro e o teto', async () => {
    ctx.app.get(StorageUsageService).invalidate();
    for (const user of [owner, other]) {
      const config = await user.client.get('/config').expect(200);
      expect(appConfigResponseSchema.parse(config.body)).toEqual(config.body);
      expect(config.body.storage).toEqual({ usedBytes: 590, quotaBytes: QUOTA });
    }
  });

  it('os sem publicação só entram depois dos publicados; sem mais elegíveis, para acima do alvo', async () => {
    await video('k', 400, 0); // enviado agora: enche o armazenamento de novo (990)
    const result = await purge.run(now);
    // j (publicado, 35 d) sai antes de f (sem publicação, 45 d — mais antigo). g, k (recentes) e os demais ficam.
    expect(result.purged.map(nameOf)).toEqual(['j', 'f']);
    expect(result).toMatchObject({ triggered: true, usedBefore: 990, usedAfter: 800 });
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'media.purged', entityId: (videos['f'] as MediaAsset).id },
    });
    expect(audit.meta).toMatchObject({ kind: 'unused' });

    // Nova passada: continua acima do gatilho? Não (800 ≤ 900). E mesmo forçando, não há o que remover.
    setQuota(500);
    try {
      const again = await purge.run(now);
      expect(again).toMatchObject({ triggered: true, usedBefore: 800, usedAfter: 800, purged: [] });
    } finally {
      setQuota(QUOTA);
    }
    expect(await purgedNames()).toEqual(['a', 'e', 'f', 'i', 'j']);

    // Vídeo removido e sem publicação pode ser apagado normalmente (o arquivo já não existe).
    await owner.client.delete(`/media/${(videos['f'] as MediaAsset).id}`).expect(204);
  });

  it('o job fica registrado no agendador com o intervalo configurado', async () => {
    const { SchedulerService } = await import('../src/worker/scheduler.service.js');
    expect(ctx.app.get(SchedulerService).jobNames).toContain('media.storage.purge');
  });
});
