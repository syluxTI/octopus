/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { type PublicationDetail, publicationDetailSchema } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  captureRealtime,
  type ConnectionFixture,
  createConnection,
  createLoggedUser,
  createPublicationFixture,
  createTestApp,
  type FixtureTargetInput,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';
const inHours = (hours: number): Date => {
  const date = new Date(Date.now() + hours * 3600_000);
  date.setMilliseconds(0);
  return date;
};

describe('ações sobre publicações', () => {
  let ctx: TestApp;
  let user: LoggedUser;
  let other: LoggedUser;
  let instagram: ConnectionFixture;
  let facebook: ConnectionFixture;
  let tiktok: ConnectionFixture;
  let youtube: ConnectionFixture;

  beforeAll(async () => {
    ctx = await createTestApp();
    user = await createLoggedUser(ctx, 'CLIENT');
    other = await createLoggedUser(ctx, 'CLIENT');
    const { workspaceId } = user;
    instagram = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
    facebook = await createConnection(ctx, {
      workspaceId,
      network: 'FACEBOOK',
      block: instagram.block,
      pages: 2,
    });
    tiktok = await createConnection(ctx, { workspaceId, network: 'TIKTOK', block: instagram.block });
    youtube = await createConnection(ctx, { workspaceId, network: 'YOUTUBE', block: instagram.block });
  });
  afterAll(async () => {
    await ctx.close();
  });

  const fixture = (
    targets: FixtureTargetInput[],
    extra: Partial<Parameters<typeof createPublicationFixture>[1]> = {},
  ) =>
    createPublicationFixture(ctx, {
      workspaceId: user.workspaceId,
      createdById: user.user.id,
      targets,
      ...extra,
    });
  const targetRow = (id: string) => ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id } });
  const publicationRow = (id: string) => ctx.prisma.publication.findUniqueOrThrow({ where: { id } });
  const audits = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findMany({ where: { action, entityId } });
  const statuses = (body: PublicationDetail) =>
    Object.fromEntries(body.targets.map((target) => [target.id, target.status]));

  describe('PATCH /publications/:id (só agendada que ainda não começou)', () => {
    const scheduled = (extra: Partial<Parameters<typeof createPublicationFixture>[1]> = {}) =>
      fixture(
        [
          { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO', status: 'SKIPPED' },
        ],
        {
          scheduledAt: inHours(5),
          texts: [
            { destination: 'INSTAGRAM_REELS', body: 'Legenda original' },
            {
              destination: 'YOUTUBE_SHORTS',
              title: 'Título original',
              options: { privacyStatus: 'private' },
            },
            { destination: 'YOUTUBE_VIDEO', title: 'Vídeo original' },
          ],
          ...extra,
        },
      );

    it('muda o horário: publicação e entregas agendadas acompanham; a tela é avisada', async () => {
      const { publication, targets } = await scheduled();
      const events = await captureRealtime(ctx);
      const newTime = inHours(30);
      const response = await user.client
        .patch(`/publications/${publication.id}`)
        .send({ scheduledAt: newTime.toISOString() })
        .expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(body).toMatchObject({
        status: 'SCHEDULED',
        mode: 'SCHEDULED',
        scheduledAt: newTime.toISOString(),
      });
      expect(body.targets.every((target) => target.dueAt === newTime.toISOString())).toBe(true);
      expect(statuses(body)).toEqual({
        [targets[0]!.id]: 'SCHEDULED',
        [targets[1]!.id]: 'SCHEDULED',
        [targets[2]!.id]: 'SKIPPED',
      });
      expect((await targetRow(targets[0]!.id)).dueAt).toEqual(newTime);
      expect((await publicationRow(publication.id)).scheduledAt).toEqual(newTime);
      // Os textos não foram tocados.
      expect(body.texts.find((text) => text.destination === 'INSTAGRAM_REELS')!.body).toBe(
        'Legenda original',
      );

      await events.waitFor(
        (event) => event.type === 'publication.updated' && event.publicationId === publication.id,
      );
      events.stop();
      const [audit] = await audits('publication.updated', publication.id);
      expect(audit!.meta).toMatchObject({ scheduledAt: { to: newTime.toISOString() }, targets: 2 });
    });

    it('troca o texto dos destinos informados; sem `options`, as opções do destino ficam como estão', async () => {
      const { publication } = await scheduled();
      const response = await user.client
        .patch(`/publications/${publication.id}`)
        .send({
          texts: [
            { destination: 'YOUTUBE_SHORTS', title: 'Título novo', body: 'Descrição nova', edited: true },
            {
              destination: 'INSTAGRAM_REELS',
              body: 'Legenda nova',
              options: { shareToFeed: false, extra: 'x' },
            },
          ],
        })
        .expect(200);
      const body = response.body as PublicationDetail;
      const text = (destination: string) => body.texts.find((entry) => entry.destination === destination)!;
      expect(text('YOUTUBE_SHORTS')).toMatchObject({
        title: 'Título novo',
        body: 'Descrição nova',
        edited: true,
        options: { privacyStatus: 'private' },
      });
      expect(text('INSTAGRAM_REELS')).toMatchObject({
        title: null,
        body: 'Legenda nova',
        options: { shareToFeed: false },
      });
      expect(text('INSTAGRAM_REELS').options).not.toHaveProperty('extra');
      expect(text('YOUTUBE_VIDEO')).toMatchObject({ title: 'Vídeo original' });
      // As opções efetivas das entregas acompanham o texto.
      expect(body.targets.find((target) => target.destination === 'INSTAGRAM_REELS')!.options).toEqual({
        shareToFeed: false,
      });
      expect(body.targets.find((target) => target.destination === 'YOUTUBE_SHORTS')!.options).toMatchObject({
        privacyStatus: 'private',
      });
      const [audit] = await audits('publication.updated', publication.id);
      expect(audit!.meta).toMatchObject({ textsChanged: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS'] });
      expect(JSON.stringify(audit!.meta)).not.toMatch(/Legenda nova|Descrição nova/);
    });

    it('revalida como na criação: horário no passado, limites, destino que a publicação não tem, corpo vazio', async () => {
      const { publication } = await scheduled();
      const patch = async (payload: object, status: number, code: string) => {
        const response = await user.client.patch(`/publications/${publication.id}`).send(payload);
        expect(response.status, JSON.stringify(response.body)).toBe(status);
        expect(response.body.code).toBe(code);
        return response.body as {
          meta?: Record<string, unknown>;
          details?: { path: string; message: string }[];
        };
      };
      await patch({ scheduledAt: new Date(Date.now() - 1000).toISOString() }, 422, 'SCHEDULE_IN_PAST');
      const tooLong = await patch(
        { texts: [{ destination: 'INSTAGRAM_REELS', body: 'x'.repeat(2201) }] },
        422,
        'TEXT_TOO_LONG',
      );
      expect(tooLong.meta).toMatchObject({ destination: 'INSTAGRAM_REELS', limit: 2200 });
      const noTitle = await patch(
        { texts: [{ destination: 'YOUTUBE_SHORTS', body: 'Sem título' }] },
        422,
        'VALIDATION_ERROR',
      );
      expect(noTitle.details).toEqual([
        { path: 'texts.0.title', message: 'Informe o título para YouTube Shorts' },
      ]);
      const absent = await patch(
        { texts: [{ destination: 'TIKTOK_VIDEO', body: 'Não existe aqui' }] },
        422,
        'VALIDATION_ERROR',
      );
      expect(absent.details).toEqual([
        { path: 'texts.0.destination', message: 'Esta publicação não tem entregas em TikTok' },
      ]);
      const twice = { destination: 'INSTAGRAM_REELS', body: 'Repetido' };
      await patch({ texts: [twice, twice] }, 422, 'VALIDATION_ERROR');
      await patch({}, 422, 'VALIDATION_ERROR');
      await patch(
        { texts: [{ destination: 'INSTAGRAM_REELS', body: 'ok', options: { shareToFeed: 'sim' } }] },
        422,
        'VALIDATION_ERROR',
      );

      // Nada mudou.
      const after = (await user.client.get(`/publications/${publication.id}`).expect(200))
        .body as PublicationDetail;
      expect(after.texts.find((text) => text.destination === 'INSTAGRAM_REELS')!.body).toBe(
        'Legenda original',
      );
      expect(after.scheduledAt).toBe(publication.scheduledAt!.toISOString());
      expect(await audits('publication.updated', publication.id)).toHaveLength(0);
    });

    it('TikTok: opções antigas gravadas (privacidade) são ignoradas ao trocar o texto', async () => {
      const { publication } = await fixture(
        [
          {
            profileId: tiktok.profile.id,
            destination: 'TIKTOK_VIDEO',
            options: { privacyLevel: 'PUBLIC_TO_EVERYONE' },
          },
        ],
        { scheduledAt: inHours(4) },
      );
      const accepted = await user.client
        .patch(`/publications/${publication.id}`)
        .send({
          texts: [{ destination: 'TIKTOK_VIDEO', body: 'Legenda nova', options: { allowDuet: true } }],
        })
        .expect(200);
      expect(accepted.body.targets[0].options).toEqual({});
      expect(
        (accepted.body as PublicationDetail).texts.find((text) => text.destination === 'TIKTOK_VIDEO'),
      ).toMatchObject({ body: 'Legenda nova', options: {} });
    });

    it('recusa quando alguma entrega já saiu de SCHEDULED, e nada muda', async () => {
      const started = await scheduled();
      await ctx.prisma.publicationTarget.update({
        where: { id: started.targets[1]!.id },
        data: { status: 'QUEUED', queuedAt: new Date() },
      });
      const immediate = await fixture([{ profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' }]);
      const canceled = await fixture(
        [{ profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'CANCELED' }],
        {
          scheduledAt: inHours(3),
        },
      );
      // Voltou para SCHEDULED depois de uma falha passageira: já começou.
      const retrying = await fixture(
        [
          {
            profileId: instagram.profile.id,
            destination: 'INSTAGRAM_REELS',
            queuedAt: new Date(),
            attempts: 1,
          },
        ],
        { scheduledAt: inHours(3) },
      );

      for (const { publication } of [started, immediate, canceled, retrying]) {
        const response = await user.client.patch(`/publications/${publication.id}`).send({
          scheduledAt: inHours(48).toISOString(),
          texts: [{ destination: 'INSTAGRAM_REELS', body: 'Mudou' }],
        });
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('PUBLICATION_INVALID_STATE');
        expect((await publicationRow(publication.id)).scheduledAt).toEqual(publication.scheduledAt);
        expect(await audits('publication.updated', publication.id)).toHaveLength(0);
      }
      const untouched = await targetRow(started.targets[0]!.id);
      expect(untouched.dueAt).toEqual(started.targets[0]!.dueAt);
      const text = await ctx.prisma.publicationText.findFirstOrThrow({
        where: { publicationId: started.publication.id, destination: 'INSTAGRAM_REELS' },
      });
      expect(text.body).toBe('Legenda original');
    });
  });

  describe('POST /publications/:id/cancel', () => {
    it('cancela o que ainda não saiu; entrega PUBLISHING ou já publicada fica como está', async () => {
      const { publication, targets } = await fixture([
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'SCHEDULED' },
        { profileId: facebook.profiles[0]!.id, destination: 'FACEBOOK_REELS', status: 'QUEUED' },
        { profileId: facebook.profiles[1]!.id, destination: 'FACEBOOK_REELS', status: 'WAITING_LIMIT' },
        {
          profileId: tiktok.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'PUBLISHING',
          options: { privacyLevel: 'SELF_ONLY' },
        },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'PUBLISHED' },
      ]);
      const [scheduled, queued, waiting, publishing, published] = targets.map((target) => target.id) as [
        string,
        string,
        string,
        string,
        string,
      ];
      const events = await captureRealtime(ctx);
      const response = await user.client.post(`/publications/${publication.id}/cancel`).expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(statuses(body)).toEqual({
        [scheduled]: 'CANCELED',
        [queued]: 'CANCELED',
        [waiting]: 'CANCELED',
        [publishing]: 'PUBLISHING',
        [published]: 'PUBLISHED',
      });
      expect(body).toMatchObject({
        status: 'PROCESSING',
        counts: { total: 5, queue: 1, published: 1, failed: 0, other: 3 },
      });
      expect((await targetRow(scheduled)).finishedAt).not.toBeNull();

      for (const id of [scheduled, queued, waiting]) {
        const event = await events.waitFor(
          (entry) => entry.type === 'target.updated' && entry.targetId === id,
        );
        expect(event).toMatchObject({
          status: 'CANCELED',
          publicationId: publication.id,
          workspaceId: user.workspaceId,
        });
      }
      expect(
        events.events.filter(
          (event) => event.type === 'target.updated' && event.publicationId === publication.id,
        ),
      ).toHaveLength(3);
      events.stop();
      const [audit] = await audits('publication.canceled', publication.id);
      expect(audit).toMatchObject({ userId: user.user.id, workspaceId: user.workspaceId });
      expect(audit!.meta).toEqual({ canceled: 3 });

      // Só sobrou o que não pode ser cancelado.
      const again = await user.client.post(`/publications/${publication.id}/cancel`);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('PUBLICATION_INVALID_STATE');
      expect((await targetRow(publishing)).status).toBe('PUBLISHING');
      expect(await audits('publication.canceled', publication.id)).toHaveLength(1);
    });

    it('agendada inteira cancelada vira CANCELED e avisa a tela', async () => {
      const { publication } = await fixture(
        [
          { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS' },
          { profileId: youtube.profile.id, destination: 'YOUTUBE_VIDEO', status: 'SKIPPED' },
        ],
        { scheduledAt: inHours(2) },
      );
      const events = await captureRealtime(ctx);
      const response = await user.client.post(`/publications/${publication.id}/cancel`).expect(200);
      expect(response.body).toMatchObject({ status: 'CANCELED', counts: { total: 3, queue: 0, other: 3 } });
      expect(response.body.finishedAt).not.toBeNull();
      await events.waitFor(
        (event) => event.type === 'publication.updated' && event.publicationId === publication.id,
      );
      events.stop();
      expect((await publicationRow(publication.id)).status).toBe('CANCELED');
    });

    it('entrega cujo envio à rede já começou não é cancelada, mesmo esperando nova tentativa ou limite', async () => {
      const { publication, targets } = await fixture([
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'SCHEDULED' },
        { profileId: facebook.profiles[0]!.id, destination: 'FACEBOOK_REELS', status: 'QUEUED' },
        { profileId: facebook.profiles[1]!.id, destination: 'FACEBOOK_REELS', status: 'QUEUED' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'WAITING_LIMIT' },
        {
          profileId: tiktok.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'SCHEDULED',
          options: { privacyLevel: 'SELF_ONLY' },
        },
      ]);
      const [retrying, processing, restarted, uploaded, untouched] = targets.map((target) => target.id) as [
        string,
        string,
        string,
        string,
        string,
      ];
      // O adaptador grava o estado assim que começa: nova tentativa agendada, a rede processando, upload feito.
      const started: [string, Record<string, string>][] = [
        [retrying, { containerId: 'c-123' }],
        [processing, { step: 'processing', videoId: 'v-9' }],
        [uploaded, { step: 'processing', videoId: 'yt-1' }],
        [restarted, {}], // recomeço do zero: não há nada na rede
      ];
      for (const [id, platformState] of started) {
        await ctx.prisma.publicationTarget.update({ where: { id }, data: { platformState } });
      }

      const response = await user.client.post(`/publications/${publication.id}/cancel`).expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(statuses(body)).toEqual({
        [retrying]: 'SCHEDULED',
        [processing]: 'QUEUED',
        [restarted]: 'CANCELED',
        [uploaded]: 'WAITING_LIMIT',
        [untouched]: 'CANCELED',
      });
      expect((await audits('publication.canceled', publication.id))[0]!.meta).toEqual({ canceled: 2 });

      // Só sobrou o que já está saindo: a recusa diz isso, e nada muda.
      const again = await user.client.post(`/publications/${publication.id}/cancel`);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('PUBLICATION_INVALID_STATE');
      expect(again.body.message).toMatch(/já começaram a ser enviadas/);
      expect((await targetRow(uploaded)).status).toBe('WAITING_LIMIT');
      expect((await targetRow(uploaded)).platformState).toEqual({ step: 'processing', videoId: 'yt-1' });
    });

    it('corrida com o worker: quem chega primeiro leva, e o outro não altera a entrega', async () => {
      for (let round = 0; round < 6; round += 1) {
        const { publication, targets } = await fixture([
          { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'QUEUED' },
        ]);
        const id = targets[0]!.id;
        // O consumidor assume a entrega (QUEUED → PUBLISHING) ao mesmo tempo em que o usuário cancela.
        const [cancel, claim] = await Promise.all([
          user.client.post(`/publications/${publication.id}/cancel`),
          ctx.prisma.publicationTarget.updateMany({
            where: { id, status: 'QUEUED' },
            data: { status: 'PUBLISHING', startedAt: new Date() },
          }),
        ]);
        const final = (await targetRow(id)).status;
        if (claim.count === 1) {
          expect(final).toBe('PUBLISHING');
          expect(cancel.status).toBe(409);
          expect(cancel.body.code).toBe('PUBLICATION_INVALID_STATE');
        } else {
          expect(final).toBe('CANCELED');
          expect(cancel.status).toBe(200);
        }
      }
    });
  });

  describe('reenviar falhas', () => {
    it('retry-failed: FAILED volta a SCHEDULED, vencida, sem erro e com platformState mantido', async () => {
      const { publication, targets } = await fixture([
        {
          profileId: instagram.profile.id,
          destination: 'INSTAGRAM_REELS',
          status: 'FAILED',
          attempts: 3,
          errorKind: 'TRANSIENT',
          errorCode: '500',
          errorMessage: 'A rede não respondeu.',
          platformState: { containerId: 'c-123' },
        },
        { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS', status: 'FAILED' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'PUBLISHED' },
      ]);
      expect(publication).toMatchObject({ status: 'PARTIAL', targetsFailed: 2 });
      expect(publication.finishedAt).not.toBeNull();
      const events = await captureRealtime(ctx);
      const before = Date.now();
      const response = await user.client.post(`/publications/${publication.id}/retry-failed`).expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(statuses(body)).toEqual({
        [targets[0]!.id]: 'SCHEDULED',
        [targets[1]!.id]: 'SCHEDULED',
        [targets[2]!.id]: 'PUBLISHED',
      });
      expect(body).toMatchObject({
        status: 'PROCESSING',
        finishedAt: null,
        counts: { queue: 2, published: 1, failed: 0 },
      });

      const row = await targetRow(targets[0]!.id);
      expect(row).toMatchObject({
        status: 'SCHEDULED',
        attempts: 0,
        errorKind: null,
        errorCode: null,
        errorMessage: null,
        finishedAt: null,
        platformState: { containerId: 'c-123' },
      });
      expect(row.dueAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row.dueAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(row.queuedAt).not.toBeNull();
      expect(await publicationRow(publication.id)).toMatchObject({
        status: 'PROCESSING',
        targetsFailed: 0,
        finishedAt: null,
      });

      for (const target of targets.slice(0, 2)) {
        const event = await events.waitFor(
          (entry) => entry.type === 'target.updated' && entry.targetId === target.id,
        );
        expect(event).toMatchObject({
          status: 'SCHEDULED',
          profileId: target.profileId,
          destination: target.destination,
        });
      }
      await events.waitFor(
        (event) => event.type === 'publication.updated' && event.publicationId === publication.id,
      );
      events.stop();
      const [audit] = await audits('publication.retried', publication.id);
      expect(audit!.meta).toEqual({ retried: 2, blocked: 0 });

      const again = await user.client.post(`/publications/${publication.id}/retry-failed`);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('NOTHING_TO_RETRY');
    });

    it('conexão expirada: reenvia as que podem; se nenhuma pôde, CONNECTION_EXPIRED com os perfis', async () => {
      const expired = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        status: 'EXPIRED',
        statusReason: 'O acesso ao TikTok expirou. Reconecte a conta.',
      });
      const disconnected = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
      });
      await ctx.prisma.profile.update({
        where: { id: disconnected.profile.id },
        data: { socialAccountId: null },
      });
      const blockedTargets: FixtureTargetInput[] = [
        {
          profileId: expired.profile.id,
          destination: 'TIKTOK_VIDEO',
          status: 'FAILED',
          errorKind: 'AUTH',
          options: { privacyLevel: 'SELF_ONLY' },
        },
        {
          profileId: disconnected.profile.id,
          destination: 'INSTAGRAM_REELS',
          status: 'FAILED',
          errorKind: 'AUTH',
        },
      ];

      const allBlocked = await fixture(blockedTargets);
      const refused = await user.client.post(`/publications/${allBlocked.publication.id}/retry-failed`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('CONNECTION_EXPIRED');
      expect(refused.body.meta.profiles).toEqual(
        expect.arrayContaining([
          {
            id: expired.profile.id,
            name: expired.profile.name,
            network: 'TIKTOK',
            reason: 'O acesso ao TikTok expirou. Reconecte a conta.',
          },
          expect.objectContaining({ id: disconnected.profile.id, network: 'INSTAGRAM' }),
        ]),
      );
      expect(refused.body.meta.profiles).toHaveLength(2);
      expect((await targetRow(allBlocked.targets[0]!.id)).status).toBe('FAILED');
      expect(await audits('publication.retried', allBlocked.publication.id)).toHaveLength(0);

      // Uma entrega: mesma regra.
      const single = await user.client.post(
        `/publications/${allBlocked.publication.id}/targets/${allBlocked.targets[0]!.id}/retry`,
      );
      expect(single.status).toBe(409);
      expect(single.body.code).toBe('CONNECTION_EXPIRED');
      expect(single.body.meta.profiles).toMatchObject([{ id: expired.profile.id }]);
      expect(single.body.message).toContain(expired.profile.name);

      // Misturado: a que pode volta para a fila; as bloqueadas continuam com erro.
      const mixed = await fixture([
        ...blockedTargets,
        // Falhou por conexão expirada, mas a conta já foi reconectada: pode voltar.
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'FAILED', errorKind: 'AUTH' },
      ]);
      const partial = await user.client
        .post(`/publications/${mixed.publication.id}/retry-failed`)
        .expect(200);
      expect(statuses(partial.body as PublicationDetail)).toEqual({
        [mixed.targets[0]!.id]: 'FAILED',
        [mixed.targets[1]!.id]: 'FAILED',
        [mixed.targets[2]!.id]: 'SCHEDULED',
      });
      const [audit] = await audits('publication.retried', mixed.publication.id);
      expect(audit!.meta).toEqual({ retried: 1, blocked: 2 });

      // Depois de reconectar, a entrega bloqueada volta.
      await ctx.prisma.socialAccount.update({
        where: { id: expired.account.id },
        data: { status: 'ACTIVE', statusReason: null },
      });
      await ctx.prisma.profile.update({
        where: { id: expired.profile.id },
        data: { status: 'ACTIVE', statusReason: null },
      });
      const reconnected = await user.client
        .post(`/publications/${mixed.publication.id}/targets/${mixed.targets[0]!.id}/retry`)
        .expect(200);
      expect(statuses(reconnected.body as PublicationDetail)[mixed.targets[0]!.id]).toBe('SCHEDULED');
    });

    it('uma entrega: só a pedida volta; entrega sem erro = NOTHING_TO_RETRY; de outra publicação = 404', async () => {
      const { publication, targets } = await fixture([
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'FAILED' },
        { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS', status: 'FAILED' },
        { profileId: youtube.profile.id, destination: 'YOUTUBE_SHORTS', status: 'PUBLISHED' },
      ]);
      const elsewhere = await fixture([
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'FAILED' },
      ]);
      const events = await captureRealtime(ctx);
      const response = await user.client
        .post(`/publications/${publication.id}/targets/${targets[0]!.id}/retry`)
        .expect(200);
      expect(statuses(publicationDetailSchema.parse(response.body))).toEqual({
        [targets[0]!.id]: 'SCHEDULED',
        [targets[1]!.id]: 'FAILED',
        [targets[2]!.id]: 'PUBLISHED',
      });
      expect(response.body).toMatchObject({
        status: 'PROCESSING',
        counts: { queue: 1, failed: 1, published: 1 },
      });
      await events.waitFor((event) => event.type === 'target.updated' && event.targetId === targets[0]!.id);
      expect(
        events.events.filter(
          (event) => event.type === 'target.updated' && event.publicationId === publication.id,
        ),
      ).toHaveLength(1);
      events.stop();
      const [audit] = await audits('publication.retried', publication.id);
      expect(audit!.meta).toEqual({ retried: 1, blocked: 0, targetId: targets[0]!.id });

      for (const targetId of [targets[0]!.id, targets[2]!.id]) {
        const nothing = await user.client.post(`/publications/${publication.id}/targets/${targetId}/retry`);
        expect(nothing.status).toBe(409);
        expect(nothing.body.code).toBe('NOTHING_TO_RETRY');
      }
      for (const targetId of [elsewhere.targets[0]!.id, UNKNOWN_ID]) {
        const missing = await user.client.post(`/publications/${publication.id}/targets/${targetId}/retry`);
        expect(missing.status).toBe(404);
      }
      expect((await targetRow(elsewhere.targets[0]!.id)).status).toBe('FAILED');

      const clean = await fixture([
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'PUBLISHED' },
      ]);
      const none = await user.client.post(`/publications/${clean.publication.id}/retry-failed`);
      expect(none.status).toBe(409);
      expect(none.body.code).toBe('NOTHING_TO_RETRY');
    });
  });

  describe('rascunho do TikTok (DRAFT_SENT)', () => {
    it('conta como publicado nos contadores e na situação da publicação', async () => {
      const { publication } = await fixture([
        { profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO', status: 'DRAFT_SENT' },
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'PUBLISHED' },
      ]);
      const detail = publicationDetailSchema.parse(
        (await user.client.get(`/publications/${publication.id}`).expect(200)).body,
      );
      expect(detail.status).toBe('PUBLISHED');
      expect(detail.counts).toEqual({ total: 2, queue: 0, published: 2, failed: 0, other: 0 });
      const draft = detail.targets.find((target) => target.destination === 'TIKTOK_VIDEO')!;
      expect(draft).toMatchObject({ status: 'DRAFT_SENT', publishedAt: null, permalink: null });
    });

    it('não é cancelável nem reenviável', async () => {
      const { publication, targets } = await fixture([
        { profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO', status: 'DRAFT_SENT' },
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS', status: 'SCHEDULED' },
      ]);
      const draftId = targets[0]!.id;
      await user.client.post(`/publications/${publication.id}/cancel`).expect(200);
      expect((await targetRow(draftId)).status).toBe('DRAFT_SENT');

      const onlyDraft = await fixture([
        { profileId: tiktok.profile.id, destination: 'TIKTOK_VIDEO', status: 'DRAFT_SENT' },
      ]);
      const none = await user.client.post(`/publications/${onlyDraft.publication.id}/retry-failed`);
      expect(none.status).toBe(409);
      expect(none.body.code).toBe('NOTHING_TO_RETRY');
      expect((await targetRow(onlyDraft.targets[0]!.id)).status).toBe('DRAFT_SENT');
    });
  });

  it('isolamento: nenhuma ação alcança publicação ou entrega de outra área', async () => {
    const { publication, targets } = await fixture(
      [
        { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
        { profileId: facebook.profile.id, destination: 'FACEBOOK_REELS', status: 'FAILED' },
      ],
      { scheduledAt: inHours(6) },
    );
    const admin = await createLoggedUser(ctx, 'ADMIN');
    for (const client of [other.client, admin.client]) {
      const attempts = [
        client.patch(`/publications/${publication.id}`).send({ scheduledAt: inHours(50).toISOString() }),
        client.post(`/publications/${publication.id}/cancel`),
        client.post(`/publications/${publication.id}/retry-failed`),
        client.post(`/publications/${publication.id}/targets/${targets[1]!.id}/retry`),
      ];
      for (const attempt of attempts) {
        const response = await attempt;
        expect(response.status).toBe(404);
        expect(response.body.code).toBe('NOT_FOUND');
      }
    }
    // Entrega de outra área não entra pela publicação de quem pede.
    const mine = await createConnection(ctx, { workspaceId: other.workspaceId, network: 'INSTAGRAM' });
    const theirs = await createPublicationFixture(ctx, {
      workspaceId: other.workspaceId,
      createdById: other.user.id,
      targets: [{ profileId: mine.profile.id, destination: 'INSTAGRAM_REELS', status: 'FAILED' }],
    });
    await other.client
      .post(`/publications/${theirs.publication.id}/targets/${targets[1]!.id}/retry`)
      .expect(404);

    expect((await targetRow(targets[0]!.id)).status).toBe('SCHEDULED');
    expect((await targetRow(targets[1]!.id)).status).toBe('FAILED');
    expect((await publicationRow(publication.id)).scheduledAt).toEqual(publication.scheduledAt);

    // ADMIN operando na área do cliente consegue.
    const asUser = admin.client.inWorkspace(user.workspaceId);
    await asUser.post(`/publications/${publication.id}/targets/${targets[1]!.id}/retry`).expect(200);
    const canceled = await asUser.post(`/publications/${publication.id}/cancel`).expect(200);
    expect(canceled.body.status).toBe('CANCELED');
    const [audit] = await audits('publication.canceled', publication.id);
    expect(audit).toMatchObject({ userId: admin.user.id, workspaceId: user.workspaceId });
  });
});
