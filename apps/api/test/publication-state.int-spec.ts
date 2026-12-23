import type { RealtimeEvent } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TargetStatus } from '../src/generated/prisma/client.js';
import { RealtimeBus } from '../src/infra/realtime/realtime-bus.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { MediaAccess, mediaContentUrl, mediaThumbnailUrl } from '../src/modules/media/media-access.js';
import { PublicationStateService } from '../src/modules/publications/publication-state.service.js';
import { createTestApp, createUser, type TestApp } from './helpers/index.js';
import { until } from './infra/support.js';

/**
 * Costuras da coordenação para a Onda 3: situação geral da publicação a partir das entregas
 * (PublicationStateService) e acesso ao vídeo para os adaptadores das redes (MediaAccess).
 */
describe('costuras de publicação', () => {
  let ctx: TestApp;
  let state: PublicationStateService;
  let workspaceId: string;
  let userId: string;
  let profileIds: string[];
  const events: RealtimeEvent[] = [];
  let unsubscribe: () => void;

  beforeAll(async () => {
    ctx = await createTestApp();
    state = ctx.app.get(PublicationStateService);
    const created = await createUser(ctx);
    workspaceId = created.workspaceId;
    userId = created.user.id;
    profileIds = [];
    for (const externalId of ['canal-1', 'canal-2', 'canal-3']) {
      const profile = await ctx.prisma.profile.create({
        data: { workspaceId, kind: 'YOUTUBE_CHANNEL', network: 'YOUTUBE', externalId, name: externalId },
      });
      profileIds.push(profile.id);
    }
    const bus = ctx.app.get(RealtimeBus);
    unsubscribe = bus.subscribe((event) => events.push(event));
    await bus.whenSubscribed();
  });

  afterAll(async () => {
    unsubscribe();
    await ctx.close();
  });

  async function createMedia(overrides: { status?: 'READY' | 'PROCESSING'; storageKey?: string } = {}) {
    return ctx.prisma.mediaAsset.create({
      data: {
        workspaceId,
        uploadedById: userId,
        originalName: 'video.mp4',
        storageKey: overrides.storageKey ?? `midia/${crypto.randomUUID()}.mp4`,
        sizeBytes: 10n,
        mimeType: 'video/mp4',
        status: overrides.status ?? 'READY',
        durationMs: 30_000,
        width: 1080,
        height: 1920,
      },
    });
  }

  async function createPublication(mode: 'NOW' | 'SCHEDULED', statuses: TargetStatus[]) {
    const media = await createMedia();
    const publication = await ctx.prisma.publication.create({
      data: { workspaceId, createdById: userId, mediaAssetId: media.id, baseText: 'Texto', mode },
    });
    const targets = [];
    for (const [index, status] of statuses.entries()) {
      targets.push(
        await ctx.prisma.publicationTarget.create({
          data: {
            workspaceId,
            publicationId: publication.id,
            profileId: profileIds[index]!,
            destination: 'YOUTUBE_SHORTS',
            network: 'YOUTUBE',
            status,
            dueAt: new Date(),
          },
        }),
      );
    }
    return { publication, targets };
  }

  it('recalcula situação, contadores e datas, e avisa a tela só quando algo muda', async () => {
    const { publication, targets } = await createPublication('NOW', ['SCHEDULED', 'SCHEDULED']);
    events.length = 0;

    const first = await state.recompute(publication.id);
    expect(first).toMatchObject({ status: 'PROCESSING', changed: true, workspaceId });
    await until(() => events.some((event) => event.type === 'publication.updated'), 3_000, 'aviso da publicação');

    events.length = 0;
    expect(await state.recompute(publication.id)).toMatchObject({ status: 'PROCESSING', changed: false });

    const publishedAt = new Date('2026-12-02T15:00:00.000Z');
    await ctx.prisma.publicationTarget.update({
      where: { id: targets[0]!.id },
      data: { status: 'PUBLISHED', publishedAt, queuedAt: publishedAt },
    });
    await ctx.prisma.publicationTarget.update({ where: { id: targets[1]!.id }, data: { status: 'FAILED' } });

    const finishedAt = new Date('2026-12-02T15:01:00.000Z');
    expect(await state.recompute(publication.id, finishedAt)).toMatchObject({ status: 'PARTIAL', changed: true });
    const row = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(row).toMatchObject({
      status: 'PARTIAL',
      targetsTotal: 2,
      targetsPublished: 1,
      targetsFailed: 1,
      firstPublishedAt: publishedAt,
      finishedAt,
    });

    // Reenvio da falha: volta a andar e o término é limpo.
    await ctx.prisma.publicationTarget.update({
      where: { id: targets[1]!.id },
      data: { status: 'SCHEDULED', queuedAt: publishedAt },
    });
    expect(await state.recompute(publication.id)).toMatchObject({ status: 'PROCESSING', changed: true });
    const again = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(again.finishedAt).toBeNull();
    expect(events.every((event) => event.type === 'publication.updated')).toBe(true);
  });

  it('entregas que terminam ao mesmo tempo deixam a publicação na situação final', async () => {
    const { publication, targets } = await createPublication('NOW', ['PUBLISHING', 'PUBLISHING', 'PUBLISHING']);
    await state.recompute(publication.id);

    await Promise.all(
      targets.map(async (target, index) => {
        await ctx.prisma.publicationTarget.update({
          where: { id: target.id },
          data: { status: index === 2 ? 'FAILED' : 'PUBLISHED', publishedAt: index === 2 ? null : new Date() },
        });
        await state.recompute(publication.id);
      }),
    );

    const row = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
    expect(row).toMatchObject({ status: 'PARTIAL', targetsPublished: 2, targetsFailed: 1 });
    expect(row.finishedAt).not.toBeNull();
  });

  it('publicação agendada intocada continua agendada; inexistente devolve null', async () => {
    const { publication } = await createPublication('SCHEDULED', ['SCHEDULED']);
    expect(await state.recompute(publication.id)).toMatchObject({ status: 'SCHEDULED' });
    expect(await state.recompute('00000000-0000-7000-8000-000000000000')).toBeNull();
  });

  it('avisa a mudança de uma entrega', async () => {
    const { publication, targets } = await createPublication('NOW', ['QUEUED']);
    events.length = 0;
    await state.notifyTarget({
      id: targets[0]!.id,
      workspaceId,
      publicationId: publication.id,
      profileId: profileIds[0]!,
      destination: 'YOUTUBE_SHORTS',
      status: 'PUBLISHING',
    });
    await until(() => events.length > 0, 3_000, 'aviso da entrega');
    expect(events[0]).toMatchObject({ type: 'target.updated', targetId: targets[0]!.id, status: 'PUBLISHING' });
  });

  it('MediaAccess abre o vídeo pronto (inteiro e por intervalo) e recusa o que não está pronto', async () => {
    const access = ctx.app.get(MediaAccess);
    const storage = ctx.app.get(StorageService);
    const media = await createMedia();
    await storage.putObject(media.storageKey, Buffer.from('0123456789'), { contentType: 'video/mp4', size: 10 });

    const opened = await access.forPublishing(media.id);
    expect(opened).toMatchObject({
      fileName: 'video.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 10,
      durationMs: 30_000,
      width: 1080,
      height: 1920,
    });
    const read = async (range?: { start: number; end?: number }): Promise<string> => {
      const chunks: Buffer[] = [];
      for await (const chunk of await opened!.openStream(range)) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString();
    };
    expect(await read()).toBe('0123456789');
    expect(await read({ start: 2, end: 5 })).toBe('2345');
    // Armazenamento local não tem endereço público: o adaptador envia os bytes.
    expect(await opened!.getPublicUrl(600)).toBeNull();

    const processing = await createMedia({ status: 'PROCESSING' });
    expect(await access.forPublishing(processing.id)).toBeNull();
    expect(await access.forPublishing('00000000-0000-7000-8000-000000000000')).toBeNull();

    expect(mediaContentUrl(media.id)).toBe(`/api/v1/media/${media.id}/content`);
    expect(mediaThumbnailUrl({ id: media.id, thumbnailKey: null, updatedAt: new Date() })).toBeNull();
    expect(mediaThumbnailUrl({ id: media.id, thumbnailKey: 'mini.jpg', updatedAt: new Date(36) })).toBe(
      `/api/v1/media/${media.id}/thumbnail?v=10`,
    );
  });
});
