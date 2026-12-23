/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { apiErrorBodySchema, CSRF_HEADER, WORKSPACE_HEADER } from '@octopus/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MeService } from '../src/modules/me/me.service.js';
import {
  anonymous,
  API,
  createLoggedUser,
  createTestApp,
  createUser,
  createWorkspace,
  loginAs,
  TEST_APP_URL,
  type TestApp,
} from './helpers/index.js';

const HOUR = 3_600_000;
const NEW_PASSWORD = 'Outra-Senha-Bem-Longa-77';

describe('guardas globais: sessão, CSRF, troca de senha, perfis e área de trabalho', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp({ SESSION_IDLE_HOURS: '2', SESSION_ABSOLUTE_HOURS: '48' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe('sessão', () => {
    it('expira por inatividade (SESSION_IDLE_HOURS) e o cookie é apagado', async () => {
      const { client, user } = await createLoggedUser(ctx);
      await client.get('/me').expect(200);
      await ctx.prisma.session.updateMany({
        where: { userId: user.id },
        data: { lastSeenAt: new Date(Date.now() - 2 * HOUR - 60_000) },
      });
      const response = await client.get('/me').expect(401);
      expect(response.body.code).toBe('UNAUTHENTICATED');
      expect(String(response.headers['set-cookie'])).toMatch(/octopus_session=;/);
    });

    it('a atividade renova o prazo de inatividade (lastSeenAt), no máximo uma vez por minuto', async () => {
      const { client, user } = await createLoggedUser(ctx);
      const almostIdle = new Date(Date.now() - 2 * HOUR + 5 * 60_000);
      await ctx.prisma.session.updateMany({ where: { userId: user.id }, data: { lastSeenAt: almostIdle } });
      await client.get('/me').expect(200);
      const touched = await ctx.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(Date.now() - touched.lastSeenAt.getTime()).toBeLessThan(30_000);

      // Menos de um minuto depois: não regrava.
      await client.get('/me').expect(200);
      const again = await ctx.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(again.lastSeenAt.getTime()).toBe(touched.lastSeenAt.getTime());
    });

    it('expira no limite absoluto, mesmo com atividade recente', async () => {
      const { client, user } = await createLoggedUser(ctx);
      await ctx.prisma.session.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect((await client.get('/me').expect(401)).body.code).toBe('UNAUTHENTICATED');
    });

    it('sessão revogada ou de usuário bloqueado não vale', async () => {
      const revoked = await createLoggedUser(ctx);
      await ctx.prisma.session.updateMany({
        where: { userId: revoked.user.id },
        data: { revokedAt: new Date() },
      });
      await revoked.client.get('/me').expect(401);

      const blocked = await createLoggedUser(ctx);
      await ctx.prisma.user.update({ where: { id: blocked.user.id }, data: { status: 'BLOCKED' } });
      await blocked.client.get('/me').expect(401);
    });

    it('área do usuário desativada: WORKSPACE_INACTIVE', async () => {
      const { client, workspaceId } = await createLoggedUser(ctx);
      await ctx.prisma.workspace.update({ where: { id: workspaceId }, data: { active: false } });
      expect((await client.get('/me').expect(403)).body.code).toBe('WORKSPACE_INACTIVE');
    });
  });

  describe('CSRF', () => {
    it('POST/PUT/PATCH/DELETE sem o cabeçalho são recusados; GET não precisa dele', async () => {
      const { client } = await createLoggedUser(ctx);
      await client.agent.get(`${API}/me`).expect(200);
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        const path = method === 'post' ? '/me/password' : method === 'patch' ? '/me' : '/me/photo';
        const response = await client.agent[method](`${API}${path}`).send({});
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(response.body.code).toBe('CSRF_INVALID');
      }
    });

    it('token errado ou de outra sessão é recusado', async () => {
      const first = await createLoggedUser(ctx);
      const second = await createLoggedUser(ctx);
      const wrong = await first.client.agent
        .patch(`${API}/me`)
        .set(CSRF_HEADER, 'token-errado')
        .send({ name: 'Novo Nome' });
      expect(wrong.body).toMatchObject({ statusCode: 403, code: 'CSRF_INVALID' });
      const foreign = await first.client.agent
        .patch(`${API}/me`)
        .set(CSRF_HEADER, second.client.csrfToken)
        .send({ name: 'Novo Nome' });
      expect(foreign.body.code).toBe('CSRF_INVALID');
    });

    it('Origin de outro site é recusada mesmo com o token certo; a origem do sistema passa', async () => {
      const { client } = await createLoggedUser(ctx);
      const evil = await client
        .patch('/me')
        .set('Origin', 'https://site-malicioso.example')
        .send({ name: 'Novo Nome' });
      expect(evil.body).toMatchObject({ statusCode: 403, code: 'CSRF_INVALID' });
      const crossSite = await client
        .patch('/me')
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ name: 'Novo Nome' });
      expect(crossSite.body.code).toBe('CSRF_INVALID');

      await client.patch('/me').set('Origin', TEST_APP_URL).send({ name: 'Nome Aceito' }).expect(200);
      await client
        .patch('/me')
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ name: 'Nome Aceito 2' })
        .expect(200);
    });

    it('rota pública não exige o token, mas recusa Origin de outro site (login disparado por terceiros)', async () => {
      const { user, password } = await createUser(ctx);
      const body = { email: user.email, password };
      const evil = await anonymous(ctx)
        .post('/auth/login')
        .set('Origin', 'https://site-malicioso.example')
        .send(body);
      expect(evil.body).toMatchObject({ statusCode: 403, code: 'CSRF_INVALID' });
      await anonymous(ctx).post('/auth/login').set('Origin', TEST_APP_URL).send(body).expect(200);
      await anonymous(ctx).post('/auth/login').send(body).expect(200);
    });
  });

  describe('troca de senha obrigatória', () => {
    it('com a senha inicial só respondem sessão, logout e troca de senha', async () => {
      const { user, password } = await createUser(ctx, { mustChangePassword: true });
      const client = await loginAs(ctx, { email: user.email, password });
      expect(client.session.user.mustChangePassword).toBe(true);

      for (const response of [
        await client.get('/me'),
        await client.patch('/me').send({ name: 'Outro Nome' }),
        await client.get(`/users/${user.id}/photo`),
      ]) {
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      }
      expect((await client.get('/auth/session').expect(200)).body.user.mustChangePassword).toBe(true);

      const changed = await client
        .post('/me/password')
        .send({ currentPassword: password, newPassword: NEW_PASSWORD })
        .expect(200);
      expect(changed.body.user.mustChangePassword).toBe(false);
      await client.get('/me').expect(200);
    });

    it('o logout continua liberado', async () => {
      const { user, password } = await createUser(ctx, { mustChangePassword: true });
      const client = await loginAs(ctx, { email: user.email, password });
      await client.post('/auth/logout').expect(204);
    });
  });

  describe('perfis', () => {
    it('CLIENT não acessa as rotas de ADMIN (FORBIDDEN)', async () => {
      const { client, user, workspaceId } = await createLoggedUser(ctx, 'CLIENT');
      const attempts = [
        await client.get('/users'),
        await client.get(`/users/${user.id}`),
        await client.post('/users').send({}),
        await client.patch(`/users/${user.id}`).send({ role: 'ADMIN' }),
        await client.post(`/users/${user.id}/block`),
        await client.post(`/users/${user.id}/unblock`),
        await client.post(`/users/${user.id}/password`).send({ initialPassword: NEW_PASSWORD }),
        await client.get('/workspaces'),
        await client.post('/workspaces').send({ name: 'Minha Área' }),
        await client.patch(`/workspaces/${workspaceId}`).send({ name: 'Outro Nome' }),
      ];
      for (const response of attempts) {
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('FORBIDDEN');
      }
      const unchanged = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(unchanged.role).toBe('CLIENT');
    });

    it('ADMIN acessa', async () => {
      const { client } = await createLoggedUser(ctx, 'ADMIN');
      await client.get('/users').expect(200);
      await client.get('/workspaces').expect(200);
    });
  });

  describe('área de trabalho efetiva (cabeçalho x-octopus-workspace)', () => {
    it('é ignorado para CLIENT: a área ativa é sempre a dele', async () => {
      const other = await createWorkspace(ctx);
      const { client, workspaceId } = await createLoggedUser(ctx, 'CLIENT');
      const response = await client.inWorkspace(other.id).get('/auth/session').expect(200);
      expect(response.body.activeWorkspace.id).toBe(workspaceId);
      // Nem um valor malformado muda isso.
      const garbage = await client.get('/auth/session').set(WORKSPACE_HEADER, 'qualquer-coisa').expect(200);
      expect(garbage.body.activeWorkspace.id).toBe(workspaceId);
    });

    it('é aceito para ADMIN: a requisição opera na área indicada', async () => {
      const other = await createWorkspace(ctx, { name: 'Cliente Aurora' });
      const { client, workspaceId } = await createLoggedUser(ctx, 'ADMIN');

      const own = await client.get('/auth/session').expect(200);
      expect(own.body.activeWorkspace.id).toBe(workspaceId);

      const switched = await client.inWorkspace(other.id).get('/auth/session').expect(200);
      expect(switched.body.activeWorkspace).toEqual({ id: other.id, name: 'Cliente Aurora' });
      expect(switched.body.user.workspace.id).toBe(workspaceId);
    });

    it('para ADMIN, id malformado ou inexistente é erro (nunca cai em silêncio na área errada)', async () => {
      const { client } = await createLoggedUser(ctx, 'ADMIN');
      const malformed = await client.get('/auth/session').set(WORKSPACE_HEADER, 'nao-e-uuid').expect(422);
      expect(malformed.body.code).toBe('VALIDATION_ERROR');
      const missing = await client
        .inWorkspace('018f0000-0000-7000-8000-000000000000')
        .get('/auth/session')
        .expect(404);
      expect(missing.body.code).toBe('NOT_FOUND');
    });
  });

  describe('respostas de erro (ApiErrorBody)', () => {
    it('rota inexistente: NOT_FOUND com requestId', async () => {
      const response = await anonymous(ctx).get('/nao-existe').expect(404);
      const body = apiErrorBodySchema.parse(response.body);
      expect(body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      expect(body.requestId).toBe(response.headers['x-request-id']);
    });

    it('reaproveita o X-Request-Id recebido', async () => {
      const response = await anonymous(ctx)
        .get('/auth/session')
        .set('X-Request-Id', 'pedido-12345678')
        .expect(401);
      expect(response.body.requestId).toBe('pedido-12345678');
    });

    it('JSON malformado: VALIDATION_ERROR 422', async () => {
      const response = await request(ctx.server)
        .post(`${API}/auth/login`)
        .set('Content-Type', 'application/json')
        .send('{"email": ')
        .expect(422);
      expect(apiErrorBodySchema.parse(response.body).code).toBe('VALIDATION_ERROR');
    });

    it('erro inesperado: INTERNAL_ERROR genérico, sem stack nem mensagem interna', async () => {
      const { client } = await createLoggedUser(ctx);
      const spy = vi
        .spyOn(ctx.app.get(MeService), 'get')
        .mockRejectedValueOnce(new Error('detalhe interno: conexão postgres://usuario:segredo@host'));
      const response = await client.get('/me').expect(500);
      spy.mockRestore();

      const body = apiErrorBodySchema.parse(response.body);
      expect(body).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR' });
      expect(Object.keys(response.body as object).sort()).toEqual([
        'code',
        'message',
        'requestId',
        'statusCode',
      ]);
      expect(JSON.stringify(response.body)).not.toMatch(/segredo|postgres|detalhe interno|stack|\.ts:|at /);
    });

    it('resposta fora do schema de saída não vaza: vira INTERNAL_ERROR', async () => {
      const { client } = await createLoggedUser(ctx);
      const spy = vi
        .spyOn(ctx.app.get(MeService), 'get')
        .mockResolvedValueOnce({ id: 'nao-e-uuid', passwordHash: 'vazou' } as never);
      const response = await client.get('/me').expect(500);
      spy.mockRestore();
      expect(response.body.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(response.body)).not.toContain('vazou');
    });
  });
});

describe('limite de taxa', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp({ THROTTLE_ANON_PER_MINUTE: '5', THROTTLE_USER_PER_MINUTE: '8' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('anônimo: acima de THROTTLE_ANON_PER_MINUTE por IP responde RATE_LIMITED com Retry-After', async () => {
    const hit = () => anonymous(ctx).get('/auth/session').set('X-Forwarded-For', '203.0.113.10');
    for (let i = 0; i < 5; i += 1) await hit().expect(401);
    const limited = await hit().expect(429);
    expect(limited.body).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(limited.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.headers['retry-after']).toBeDefined();
    // Outro IP tem o seu próprio limite.
    await anonymous(ctx).get('/auth/session').set('X-Forwarded-For', '203.0.113.11').expect(401);
  });

  it('com sessão vale THROTTLE_USER_PER_MINUTE, contado por sessão', async () => {
    const created = await createUser(ctx);
    const agent = request.agent(ctx.server);
    await agent
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', '203.0.113.20')
      .send({ email: created.user.email, password: created.password })
      .expect(200);
    const hit = () => agent.get(`${API}/auth/session`).set('X-Forwarded-For', '203.0.113.20');
    for (let i = 0; i < 8; i += 1) await hit().expect(200);
    expect((await hit().expect(429)).body.code).toBe('RATE_LIMITED');
  });
});
