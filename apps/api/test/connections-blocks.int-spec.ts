/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import {
  type Block,
  blockListResponseSchema,
  blockSchema,
  type Profile,
  profileListResponseSchema,
  profileSchema,
} from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  captureRealtime,
  type ConnectionsTestApp,
  createBlock,
  createConnection,
  createConnectionsTestApp,
  createLoggedUser,
  createWorkspace,
  type LoggedUser,
} from './helpers/index.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';
const SECRET_PATTERN = /accessToken|refreshToken|tokenEnc|TokenEnc|at-[a-z]+-\d|rt-[a-z]+-\d|token-da-pagina/;

describe('blocos e perfis (aba Conexões)', () => {
  let ctx: ConnectionsTestApp;
  let admin: LoggedUser;

  beforeAll(async () => {
    ctx = await createConnectionsTestApp();
    admin = await createLoggedUser(ctx, 'ADMIN');
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => ctx.providers.reset());

  const audits = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { id: 'asc' } });

  describe('CRUD de blocos', () => {
    it('cria, lista em ordem, renomeia, reposiciona e apaga, com auditoria', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const empty = blockListResponseSchema.parse((await user.client.get('/blocks').expect(200)).body);
      expect(empty).toEqual({
        items: [],
        totals: { blocks: 0, profilesAvailable: 0, connectionsNeedingAttention: 0 },
      });

      const created: Block[] = [];
      for (const name of ['  Loja Centro  ', 'Loja Norte', 'Loja Sul']) {
        const response = await user.client.post('/blocks').send({ name }).expect(201);
        created.push(blockSchema.parse(response.body));
      }
      const [centro, norte, sul] = created as [Block, Block, Block];
      expect(centro).toMatchObject({ name: 'Loja Centro', position: 0, connections: [] });
      expect([norte.position, sul.position]).toEqual([1, 2]);
      expect(await audits('block.created', centro.id)).toHaveLength(1);
      expect((await audits('block.created', centro.id))[0]).toMatchObject({
        userId: user.user.id,
        workspaceId: user.workspaceId,
        meta: { name: 'Loja Centro' },
      });

      const renamed = await user.client
        .patch(`/blocks/${norte.id}`)
        .send({ name: 'Loja Zona Norte' })
        .expect(200);
      expect(blockSchema.parse(renamed.body)).toMatchObject({
        id: norte.id,
        name: 'Loja Zona Norte',
        position: 1,
      });
      expect((await audits('block.renamed', norte.id))[0]?.meta).toEqual({
        from: 'Loja Norte',
        to: 'Loja Zona Norte',
      });

      // Mover o último para o começo renumera os demais.
      const moved = await user.client.patch(`/blocks/${sul.id}`).send({ position: 0 }).expect(200);
      expect(moved.body).toMatchObject({ id: sul.id, position: 0 });
      const names = async (): Promise<string[]> =>
        blockListResponseSchema
          .parse((await user.client.get('/blocks').expect(200)).body)
          .items.map((block) => `${block.position}:${block.name}`);
      expect(await names()).toEqual(['0:Loja Sul', '1:Loja Centro', '2:Loja Zona Norte']);
      // Posição além do fim vai para o fim.
      await user.client.patch(`/blocks/${sul.id}`).send({ position: 99 }).expect(200);
      expect(await names()).toEqual(['0:Loja Centro', '1:Loja Zona Norte', '2:Loja Sul']);

      await user.client.delete(`/blocks/${centro.id}`).expect(204);
      expect(await names()).toEqual(['1:Loja Zona Norte', '2:Loja Sul']);
      expect((await audits('block.deleted', centro.id))[0]?.meta).toMatchObject({ name: 'Loja Centro' });
      expect((await user.client.delete(`/blocks/${centro.id}`).expect(404)).body.code).toBe('NOT_FOUND');
      // Bloco novo entra no fim.
      const again = await user.client.post('/blocks').send({ name: 'Loja Centro' }).expect(201);
      expect(again.body.position).toBe(3);
    });

    it('toda mudança em bloco avisa em tempo real, sem rede: criado, renomeado, reordenado e apagado', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const realtime = await captureRealtime(ctx);
      const blockEvent = (blockId: string) =>
        realtime.waitFor(
          (event) =>
            event.type === 'connection.updated' && event.blockId === blockId && event.network === null,
        );
      const create = async (name: string): Promise<Block> =>
        blockSchema.parse((await user.client.post('/blocks').send({ name }).expect(201)).body);

      const first = await create('Bloco A');
      expect(await blockEvent(first.id)).toMatchObject({ workspaceId: user.workspaceId });
      const second = await create('Bloco B');
      await blockEvent(second.id);

      realtime.clear();
      await user.client.patch(`/blocks/${first.id}`).send({ name: 'Bloco A1' }).expect(200);
      await blockEvent(first.id);

      realtime.clear();
      await user.client.patch(`/blocks/${second.id}`).send({ position: 0 }).expect(200);
      await blockEvent(second.id);

      // Nada mudou de fato (mesmo nome, mesma posição): não há o que avisar.
      realtime.clear();
      await user.client.patch(`/blocks/${second.id}`).send({ name: 'Bloco B', position: 0 }).expect(200);
      // Apagar um bloco sem conexões também avisa (os eventos chegam na ordem em que saem).
      await user.client.delete(`/blocks/${first.id}`).expect(204);
      await blockEvent(first.id);
      expect(realtime.events).toHaveLength(1);
      realtime.stop();
    });

    it('nome repetido na área é recusado (sem diferenciar maiúsculas); em outra área é livre', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const other = await createLoggedUser(ctx, 'CLIENT');
      const first = await user.client.post('/blocks').send({ name: 'Matriz' }).expect(201);
      const second = await user.client.post('/blocks').send({ name: 'Filial' }).expect(201);

      for (const name of ['Matriz', 'MATRIZ', ' matriz ']) {
        const response = await user.client.post('/blocks').send({ name }).expect(409);
        expect(response.body.code).toBe('BLOCK_NAME_IN_USE');
      }
      const rename = await user.client
        .patch(`/blocks/${second.body.id}`)
        .send({ name: 'matriz' })
        .expect(409);
      expect(rename.body.code).toBe('BLOCK_NAME_IN_USE');
      // O próprio bloco pode mudar só a caixa do nome.
      await user.client.patch(`/blocks/${first.body.id}`).send({ name: 'MATRIZ' }).expect(200);
      await other.client.post('/blocks').send({ name: 'Matriz' }).expect(201);
    });

    it('corrida: duas criações simultâneas com o mesmo nome — uma entra, a outra recebe BLOCK_NAME_IN_USE', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const responses = await Promise.all(
        Array.from({ length: 4 }, () => user.client.post('/blocks').send({ name: 'Simultâneo' })),
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409]);
      for (const response of responses.filter((item) => item.status === 409)) {
        expect(response.body.code).toBe('BLOCK_NAME_IN_USE');
      }
      expect(await ctx.prisma.block.count({ where: { workspaceId: user.workspaceId } })).toBe(1);
    });

    it('valida nome, posição e corpo vazio', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      for (const body of [{}, { name: '   ' }, { name: 'x'.repeat(61) }, { name: 12 }]) {
        expect((await user.client.post('/blocks').send(body).expect(422)).body.code).toBe('VALIDATION_ERROR');
      }
      for (const body of [{}, { position: -1 }, { position: 1.5 }, { name: '' }]) {
        const response = await user.client.patch(`/blocks/${block.id}`).send(body).expect(422);
        expect(response.body.code).toBe('VALIDATION_ERROR');
      }
      expect((await user.client.patch('/blocks/123').send({ name: 'A' }).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
      expect(
        (await user.client.patch(`/blocks/${UNKNOWN_ID}`).send({ name: 'A' }).expect(404)).body.code,
      ).toBe('NOT_FOUND');
    });
  });

  describe('isolamento entre áreas', () => {
    it('CLIENT de outra área recebe 404 em tudo; ADMIN opera na área do cabeçalho', async () => {
      const owner = await createLoggedUser(ctx, 'CLIENT');
      const intruder = await createLoggedUser(ctx, 'CLIENT');
      const fixture = await createConnection(ctx, { workspaceId: owner.workspaceId, network: 'INSTAGRAM' });
      const facebook = await createConnection(ctx, { workspaceId: owner.workspaceId, network: 'FACEBOOK' });
      const blockId = fixture.block.id;

      const attempts = [
        intruder.client.patch(`/blocks/${blockId}`).send({ name: 'Invadido' }),
        intruder.client.delete(`/blocks/${blockId}`),
        intruder.client.post(`/blocks/${blockId}/connections/tiktok/authorize`),
        intruder.client.post(`/connections/${fixture.account.id}/reconnect`),
        intruder.client.post(`/connections/${fixture.account.id}/check`),
        intruder.client.delete(`/connections/${fixture.account.id}`),
        intruder.client.get(`/connections/${facebook.account.id}/facebook-pages`),
        intruder.client.put(`/connections/${facebook.account.id}/facebook-pages`).send({ pageIds: [] }),
        intruder.client.patch(`/profiles/${fixture.profile.id}`).send({ enabled: false }),
      ];
      for (const response of await Promise.all(attempts)) {
        expect(response.status, `${response.request.method} ${response.request.url}`).toBe(404);
        expect(response.body.code).toBe('NOT_FOUND');
      }
      expect((await intruder.client.get('/blocks').expect(200)).body.items).toEqual([]);
      expect(
        (await intruder.client.get('/profiles').query({ onlyAvailable: 'false' }).expect(200)).body.items,
      ).toEqual([]);
      // O filtro por bloco de outra área não vaza nada.
      expect((await intruder.client.get('/profiles').query({ blockId }).expect(200)).body.items).toEqual([]);
      // O cabeçalho de área não tem efeito para CLIENT.
      expect(
        (await intruder.client.inWorkspace(owner.workspaceId).get('/blocks').expect(200)).body.items,
      ).toEqual([]);
      expect(await ctx.prisma.socialAccount.count({ where: { workspaceId: owner.workspaceId } })).toBe(2);

      // ADMIN: sem cabeçalho vê a própria área; com cabeçalho, a escolhida.
      expect((await admin.client.get('/blocks').expect(200)).body.items).toEqual([]);
      const seen = await admin.client.inWorkspace(owner.workspaceId).get('/blocks').expect(200);
      expect(
        blockListResponseSchema
          .parse(seen.body)
          .items.map((block) => block.id)
          .sort(),
      ).toEqual([blockId, facebook.block.id].sort());
      const created = await admin.client
        .inWorkspace(owner.workspaceId)
        .post('/blocks')
        .send({ name: 'Criado pelo Admin' })
        .expect(201);
      const row = await ctx.prisma.block.findUniqueOrThrow({ where: { id: created.body.id as string } });
      expect(row.workspaceId).toBe(owner.workspaceId);
      await admin.client
        .inWorkspace(owner.workspaceId)
        .patch(`/profiles/${fixture.profile.id}`)
        .send({ enabled: false })
        .expect(200);
      // Sem o cabeçalho, o mesmo perfil não existe para o ADMIN (está em outra área).
      await admin.client.patch(`/profiles/${fixture.profile.id}`).send({ enabled: true }).expect(404);
    });
  });

  describe('listagem com conexões e perfis', () => {
    it('traz conexões na ordem das redes, perfis, totais e nenhum token', async () => {
      const workspace = await createWorkspace(ctx);
      const user = await createLoggedUser(ctx, 'CLIENT', { workspace });
      const block = await createBlock(ctx, workspace.id, { name: 'Principal', position: 0 });
      const youtube = await createConnection(ctx, { workspaceId: workspace.id, network: 'YOUTUBE', block });
      const tiktok = await createConnection(ctx, {
        workspaceId: workspace.id,
        network: 'TIKTOK',
        block,
        refreshTokenExpiresAt: new Date('2027-05-01T12:00:00.000Z'),
      });
      const facebook = await createConnection(ctx, {
        workspaceId: workspace.id,
        network: 'FACEBOOK',
        block,
        pages: 2,
      });
      const second = await createBlock(ctx, workspace.id, { name: 'Secundário', position: 1 });
      await createConnection(ctx, {
        workspaceId: workspace.id,
        network: 'INSTAGRAM',
        block: second,
        status: 'EXPIRED',
        statusReason: 'O acesso ao Instagram expirou ou foi revogado. Reconecte a conta.',
      });
      await ctx.prisma.profile.update({
        where: { id: facebook.profiles[1]?.id as string },
        data: { enabled: false },
      });

      const response = await user.client.get('/blocks').expect(200);
      const body = blockListResponseSchema.parse(response.body);
      expect(JSON.stringify(response.body)).not.toMatch(SECRET_PATTERN);
      // YouTube (1) + TikTok (1) + 1 fanpage ligada; a desligada e o Instagram expirado ficam fora.
      expect(body.totals).toEqual({ blocks: 2, profilesAvailable: 3, connectionsNeedingAttention: 1 });
      const [main, other] = body.items as [Block, Block];
      expect(main.connections.map((connection) => connection.network)).toEqual([
        'FACEBOOK',
        'TIKTOK',
        'YOUTUBE',
      ]);
      const byNetwork = Object.fromEntries(
        main.connections.map((connection) => [connection.network, connection]),
      );
      expect(byNetwork['YOUTUBE']).toMatchObject({
        id: youtube.account.id,
        blockId: block.id,
        status: 'ACTIVE',
        statusReason: null,
        reconnectBy: null,
      });
      expect(byNetwork['YOUTUBE']?.profiles[0]).toMatchObject({
        id: youtube.profile.id,
        kind: 'YOUTUBE_CHANNEL',
        connectionId: youtube.account.id,
        blockId: block.id,
        blockName: 'Principal',
        connected: true,
        enabled: true,
        destinations: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      });
      expect(byNetwork['TIKTOK']).toMatchObject({
        id: tiktok.account.id,
        reconnectBy: '2027-05-01T12:00:00.000Z',
      });
      expect(byNetwork['FACEBOOK']?.reconnectBy).toBeNull();
      expect(byNetwork['FACEBOOK']?.profiles).toHaveLength(2);
      expect(byNetwork['FACEBOOK']?.profiles[0]?.destinations).toEqual(['FACEBOOK_REELS']);
      expect(other.connections[0]).toMatchObject({
        network: 'INSTAGRAM',
        status: 'EXPIRED',
        statusReason: 'O acesso ao Instagram expirou ou foi revogado. Reconecte a conta.',
      });
    });
  });

  describe('apagar bloco', () => {
    it('desconecta todas as contas: tokens somem, perfis ficam desligados, avisa e revoga em melhor esforço', async () => {
      const user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId);
      const instagram = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'INSTAGRAM',
        block,
      });
      const tiktok = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'TIKTOK', block });
      const facebook = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        block,
        pages: 2,
      });
      // A revogação falha em uma rede: não pode impedir a remoção.
      ctx.providers.of('TIKTOK').failAlways('revoke', new Error('rede fora do ar'));
      const realtime = await captureRealtime(ctx);

      await user.client.delete(`/blocks/${block.id}`).expect(204);

      expect(await ctx.prisma.block.findUnique({ where: { id: block.id } })).toBeNull();
      expect(await ctx.prisma.socialAccount.count({ where: { workspaceId: user.workspaceId } })).toBe(0);
      const profiles = await ctx.prisma.profile.findMany({ where: { workspaceId: user.workspaceId } });
      expect(profiles.map((profile) => profile.id).sort()).toEqual(
        [instagram.profile.id, tiktok.profile.id, ...facebook.profiles.map((profile) => profile.id)].sort(),
      );
      for (const profile of profiles) {
        expect(profile).toMatchObject({ blockId: null, socialAccountId: null, tokenEnc: null });
        expect(profile.removedAt).toBeInstanceOf(Date);
      }
      expect(ctx.providers.of('INSTAGRAM').calls.revoke).toEqual([
        { accessToken: instagram.tokens.accessToken, refreshToken: null },
      ]);
      expect(ctx.providers.of('TIKTOK').calls.revoke).toHaveLength(1);
      for (const network of ['INSTAGRAM', 'TIKTOK', 'FACEBOOK', null] as const) {
        const event = await realtime.waitFor(
          (item) => item.type === 'connection.updated' && item.network === network,
        );
        expect(event).toMatchObject({ workspaceId: user.workspaceId, blockId: block.id });
      }
      realtime.stop();
      expect(await audits('connection.removed', instagram.account.id)).toHaveLength(1);
      expect(await audits('connection.removed', facebook.account.id)).toHaveLength(1);
      expect((await audits('block.deleted', block.id))[0]?.meta).toMatchObject({
        connections: expect.arrayContaining(['INSTAGRAM', 'TIKTOK', 'FACEBOOK']) as unknown,
      });
      const logs = await ctx.prisma.auditLog.findMany({
        where: { workspaceId: user.workspaceId },
        select: { action: true, entityId: true, meta: true },
      });
      expect(logs.length).toBeGreaterThanOrEqual(4);
      expect(JSON.stringify(logs)).not.toMatch(SECRET_PATTERN);
    });
  });

  describe('perfis', () => {
    let user: LoggedUser;
    let instagram: Awaited<ReturnType<typeof createConnection>>;
    let facebook: Awaited<ReturnType<typeof createConnection>>;
    let expired: Awaited<ReturnType<typeof createConnection>>;
    let disconnectedId: string;

    beforeAll(async () => {
      user = await createLoggedUser(ctx, 'CLIENT');
      const block = await createBlock(ctx, user.workspaceId, { name: 'Bloco A' });
      const other = await createBlock(ctx, user.workspaceId, { name: 'Bloco B' });
      instagram = await createConnection(ctx, { workspaceId: user.workspaceId, network: 'INSTAGRAM', block });
      facebook = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        block,
        pages: 2,
      });
      expired = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'TIKTOK',
        block: other,
        status: 'EXPIRED',
        statusReason: 'Reconecte a conta.',
      });
      await ctx.prisma.profile.update({
        where: { id: facebook.profiles[1]?.id as string },
        data: { enabled: false },
      });
      const gone = await ctx.prisma.profile.create({
        data: {
          workspaceId: user.workspaceId,
          kind: 'YOUTUBE_CHANNEL',
          network: 'YOUTUBE',
          externalId: 'canal-antigo',
          name: 'Canal Antigo',
          removedAt: new Date(),
        },
      });
      disconnectedId = gone.id;
    });

    const list = async (query: Record<string, string> = {}): Promise<Profile[]> => {
      const response = await user.client.get('/profiles').query(query).expect(200);
      expect(JSON.stringify(response.body)).not.toMatch(SECRET_PATTERN);
      return profileListResponseSchema.parse(response.body).items;
    };

    it('GET /profiles: por padrão só os que podem receber publicação agora', async () => {
      const available = await list();
      expect(available.map((profile) => profile.id).sort()).toEqual(
        [instagram.profile.id, facebook.profiles[0]?.id].sort(),
      );
      for (const profile of available) {
        expect(profile).toMatchObject({
          connected: true,
          enabled: true,
          status: 'ACTIVE',
          blockName: 'Bloco A',
        });
      }
      expect((await list({ onlyAvailable: 'true' })).length).toBe(2);
    });

    it('GET /profiles?onlyAvailable=false traz desligados, expirados e desconectados; filtros por rede e bloco', async () => {
      const all = await list({ onlyAvailable: 'false' });
      expect(all).toHaveLength(5);
      const gone = all.find((profile) => profile.id === disconnectedId);
      expect(gone).toMatchObject({
        connected: false,
        blockId: null,
        blockName: null,
        connectionId: null,
        destinations: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
      });
      expect(all.find((profile) => profile.id === expired.profile.id)).toMatchObject({
        status: 'EXPIRED',
        statusReason: 'Reconecte a conta.',
        connected: true,
      });
      expect((await list({ network: 'FACEBOOK' })).map((profile) => profile.id)).toEqual([
        facebook.profiles[0]?.id,
      ]);
      expect(await list({ network: 'FACEBOOK', onlyAvailable: 'false' })).toHaveLength(2);
      expect(await list({ network: 'TIKTOK' })).toEqual([]);
      expect(await list({ blockId: expired.block.id, onlyAvailable: 'false' })).toHaveLength(1);
      expect(await list({ blockId: instagram.block.id })).toHaveLength(2);
      for (const query of [{ network: 'ORKUT' }, { blockId: 'abc' }, { onlyAvailable: 'talvez' }]) {
        expect((await user.client.get('/profiles').query(query).expect(422)).body.code).toBe(
          'VALIDATION_ERROR',
        );
      }
    });

    it('PATCH /profiles/:id liga e desliga na seleção de destinos, audita e avisa; a conexão não muda', async () => {
      const id = instagram.profile.id;
      const realtime = await captureRealtime(ctx);
      const off = await user.client.patch(`/profiles/${id}`).send({ enabled: false }).expect(200);
      expect(profileSchema.parse(off.body)).toMatchObject({
        id,
        enabled: false,
        connected: true,
        status: 'ACTIVE',
      });
      expect((await list()).some((profile) => profile.id === id)).toBe(false);
      await realtime.waitFor(
        (event) =>
          event.type === 'connection.updated' &&
          event.network === 'INSTAGRAM' &&
          event.blockId === instagram.block.id &&
          event.workspaceId === user.workspaceId,
      );
      realtime.stop();
      // Repetir o mesmo valor não audita de novo.
      await user.client.patch(`/profiles/${id}`).send({ enabled: false }).expect(200);
      expect(await audits('profile.disabled', id)).toHaveLength(1);

      const on = await user.client.patch(`/profiles/${id}`).send({ enabled: true }).expect(200);
      expect(on.body.enabled).toBe(true);
      expect(await audits('profile.enabled', id)).toHaveLength(1);
      expect((await list()).some((profile) => profile.id === id)).toBe(true);
      const account = await ctx.prisma.socialAccount.findUniqueOrThrow({
        where: { id: instagram.account.id },
      });
      expect(account.accessTokenEnc).toBe(instagram.account.accessTokenEnc);

      expect((await user.client.patch(`/profiles/${id}`).send({}).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
      expect(
        (await user.client.patch(`/profiles/${id}`).send({ enabled: 'sim' }).expect(422)).body.code,
      ).toBe('VALIDATION_ERROR');
      expect(
        (await user.client.patch(`/profiles/${UNKNOWN_ID}`).send({ enabled: true }).expect(404)).body.code,
      ).toBe('NOT_FOUND');
    });
  });
});
