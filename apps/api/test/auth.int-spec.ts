/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { CSRF_HEADER, sessionResponseSchema } from '@octopus/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/common/crypto/tokens.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import {
  anonymous,
  API,
  createTestApp,
  createUser,
  createWorkspace,
  DEFAULT_TEST_PASSWORD,
  loginAs,
  type TestApp,
} from './helpers/index.js';

const MAX_FAILURES = 3;

function sessionCookie(response: { headers: Record<string, unknown> }): string {
  const cookies = response.headers['set-cookie'] as string[] | undefined;
  const cookie = cookies?.find((entry) => entry.startsWith('octopus_session='));
  if (!cookie) throw new Error('resposta sem cookie de sessão');
  return cookie;
}
const cookieValue = (cookie: string): string => (cookie.split(';')[0] as string).split('=')[1] as string;

describe('acesso: login, sessão e logout', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp({
      LOGIN_MAX_FAILURES: String(MAX_FAILURES),
      LOGIN_WINDOW_MINUTES: '15',
      LOGIN_BLOCK_MINUTES: '10',
    });
  });
  afterAll(async () => {
    await ctx.close();
  });

  const login = (email: string, password: string) =>
    anonymous(ctx).post('/auth/login').send({ email, password });
  const failures = (email: string) =>
    ctx.prisma.auditLog.findMany({
      where: { action: 'auth.login_failed', entityId: ctx.app.get(AuthService).emailHash(email) },
    });

  describe('login', () => {
    it('com e-mail e senha certos abre a sessão: cookie HttpOnly + corpo do contrato', async () => {
      const { user, password, workspaceId } = await createUser(ctx, { role: 'CLIENT', name: 'Marina Costa' });
      const response = await login(user.email, password).expect(200);

      const body = sessionResponseSchema.parse(response.body);
      expect(body.user).toMatchObject({
        id: user.id,
        role: 'CLIENT',
        name: 'Marina Costa',
        email: user.email,
        photoUrl: null,
        mustChangePassword: false,
      });
      expect(body.user.workspace.id).toBe(workspaceId);
      expect(body.activeWorkspace).toEqual(body.user.workspace);
      expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|tokenHash|argon2/);

      const cookie = sessionCookie(response);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\//);

      // No banco fica só o hash do token; o limite absoluto é o que a resposta informa.
      const stored = await ctx.prisma.session.findUniqueOrThrow({
        where: { tokenHash: sha256Hex(decodeURIComponent(cookieValue(cookie))) },
      });
      expect(stored.userId).toBe(user.id);
      expect(stored.expiresAt.toISOString()).toBe(body.expiresAt);
      expect(await ctx.prisma.session.count({ where: { tokenHash: cookieValue(cookie) } })).toBe(0);

      const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.lastLoginAt).not.toBeNull();
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'auth.login', userId: user.id } });
      expect(audit).toMatchObject({ entity: 'user', entityId: user.id, workspaceId });
    });

    it('aceita o e-mail com maiúsculas e espaços', async () => {
      const { user, password } = await createUser(ctx);
      await login(`  ${user.email.toUpperCase()} `, password).expect(200);
    });

    it('senha errada e e-mail inexistente dão a MESMA resposta (INVALID_CREDENTIALS)', async () => {
      const { user } = await createUser(ctx);
      const wrong = await login(user.email, 'senha-errada-000').expect(401);
      const unknown = await login('ninguem@exemplo.test', 'senha-errada-000').expect(401);

      expect(wrong.body).toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });
      expect(typeof wrong.body.requestId).toBe('string');
      const { requestId: _a, ...wrongBody } = wrong.body as Record<string, unknown>;
      const { requestId: _b, ...unknownBody } = unknown.body as Record<string, unknown>;
      expect(unknownBody).toEqual(wrongBody);
      expect(wrong.headers['set-cookie']).toBeUndefined();
    });

    it('a falha vai para a auditoria com o HASH do e-mail, nunca o e-mail nem a senha', async () => {
      const email = 'tentativa.secreta@exemplo.test';
      await login(email, 'Senha-Digitada-Errada-1').expect(401);
      const rows = await failures(email);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ entity: 'login_email', userId: null });
      const dump = JSON.stringify(await ctx.prisma.auditLog.findMany(), (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      expect(dump).not.toContain(email);
      expect(dump).not.toContain('Senha-Digitada-Errada-1');
      expect(dump).not.toContain(DEFAULT_TEST_PASSWORD);
    });

    it('corpo inválido é VALIDATION_ERROR 422 com os campos', async () => {
      const response = await anonymous(ctx).post('/auth/login').send({ email: 'nao-e-email' }).expect(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      const paths = (response.body.details as { path: string }[]).map((detail) => detail.path);
      expect(paths).toEqual(expect.arrayContaining(['email', 'password']));
    });

    it('usuário bloqueado: com a senha certa recebe ACCOUNT_BLOCKED; com a errada, a resposta genérica', async () => {
      const { user, password } = await createUser(ctx, { status: 'BLOCKED' });
      const blocked = await login(user.email, password).expect(403);
      expect(blocked.body.code).toBe('ACCOUNT_BLOCKED');
      expect(blocked.headers['set-cookie']).toBeUndefined();
      expect((await login(user.email, 'senha-errada-000').expect(401)).body.code).toBe('INVALID_CREDENTIALS');
      expect(await ctx.prisma.session.count({ where: { userId: user.id } })).toBe(0);
    });

    it('área desativada: WORKSPACE_INACTIVE', async () => {
      const workspace = await createWorkspace(ctx, { active: false });
      const { user, password } = await createUser(ctx, { workspace });
      const response = await login(user.email, password).expect(403);
      expect(response.body.code).toBe('WORKSPACE_INACTIVE');
      expect(await ctx.prisma.session.count({ where: { userId: user.id } })).toBe(0);
    });

    it('cada login cria uma sessão nova e a do cookie apresentado deixa de valer (rotação)', async () => {
      const { user, password } = await createUser(ctx);
      const agent = request.agent(ctx.server);
      const first = await agent.post(`${API}/auth/login`).send({ email: user.email, password }).expect(200);
      const firstCookie = cookieValue(sessionCookie(first));
      const second = await agent.post(`${API}/auth/login`).send({ email: user.email, password }).expect(200);
      const secondCookie = cookieValue(sessionCookie(second));

      expect(secondCookie).not.toBe(firstCookie);
      expect(second.body.csrfToken).not.toBe(first.body.csrfToken);
      await request(ctx.server)
        .get(`${API}/auth/session`)
        .set('Cookie', `octopus_session=${firstCookie}`)
        .expect(401);
      await agent.get(`${API}/auth/session`).expect(200);
    });
  });

  describe('bloqueio temporário por tentativas', () => {
    it(`trava o e-mail depois de ${MAX_FAILURES} falhas, mesmo com a senha certa (ACCOUNT_LOCKED + Retry-After)`, async () => {
      const { user, password } = await createUser(ctx);
      for (let attempt = 1; attempt <= MAX_FAILURES; attempt += 1) {
        const response = await login(user.email, 'senha-errada-000').expect(401);
        expect(response.body.meta).toEqual({ attemptsRemaining: MAX_FAILURES - attempt });
      }
      const locked = await login(user.email, password).expect(429);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      expect(locked.body.retryAfterSeconds).toBeGreaterThan(9 * 60);
      expect(locked.body.retryAfterSeconds).toBeLessThanOrEqual(10 * 60);
      expect(locked.headers['retry-after']).toBe(String(locked.body.retryAfterSeconds));

      // Tentar durante o bloqueio não conta como falha nova (não prolonga o bloqueio).
      await login(user.email, 'senha-errada-000').expect(429);
      expect(await failures(user.email)).toHaveLength(MAX_FAILURES);

      // Passado o tempo de bloqueio, o acesso volta.
      await ctx.prisma.auditLog.updateMany({
        where: { action: 'auth.login_failed', entityId: ctx.app.get(AuthService).emailHash(user.email) },
        data: { createdAt: new Date(Date.now() - 11 * 60_000) },
      });
      await login(user.email, password).expect(200);
    });

    it('e-mail que não existe trava do mesmo jeito (não revela quem tem conta)', async () => {
      const email = 'fantasma@exemplo.test';
      for (let attempt = 0; attempt < MAX_FAILURES; attempt += 1)
        await login(email, 'senha-errada-000').expect(401);
      expect((await login(email, 'senha-errada-000').expect(429)).body.code).toBe('ACCOUNT_LOCKED');
    });

    it('o login certo zera a contagem; falhas fora da janela não contam', async () => {
      const { user, password } = await createUser(ctx);
      for (let attempt = 0; attempt < MAX_FAILURES - 1; attempt += 1) {
        await login(user.email, 'senha-errada-000').expect(401);
      }
      await login(user.email, password).expect(200);
      const afterSuccess = await login(user.email, 'senha-errada-000').expect(401);
      expect(afterSuccess.body.meta).toEqual({ attemptsRemaining: MAX_FAILURES - 1 });

      const other = await createUser(ctx);
      for (let attempt = 0; attempt < MAX_FAILURES - 1; attempt += 1) {
        await login(other.user.email, 'senha-errada-000').expect(401);
      }
      await ctx.prisma.auditLog.updateMany({
        where: {
          action: 'auth.login_failed',
          entityId: ctx.app.get(AuthService).emailHash(other.user.email),
        },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });
      await login(other.user.email, 'senha-errada-000').expect(401);
      await login(other.user.email, other.password).expect(200);
    });

    it('tentativas em paralelo não rendem palpites além do limite', async () => {
      const { user } = await createUser(ctx);
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_unused, index) => login(user.email, `palpite-errado-${index}`)),
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses.filter((status) => status === 401)).toHaveLength(MAX_FAILURES);
      expect(statuses.filter((status) => status === 429)).toHaveLength(8 - MAX_FAILURES);
      expect(await failures(user.email)).toHaveLength(MAX_FAILURES);
    });
  });

  describe('sessão e logout', () => {
    it('GET /auth/session devolve a sessão atual; sem cookie é UNAUTHENTICATED', async () => {
      const { user, password } = await createUser(ctx, { role: 'ADMIN' });
      const client = await loginAs(ctx, { email: user.email, password });
      const response = await client.get('/auth/session').expect(200);
      const body = sessionResponseSchema.parse(response.body);
      expect(body.user.id).toBe(user.id);
      expect(body.csrfToken).toBe(client.csrfToken);
      expect(body.expiresAt).toBe(client.session.expiresAt);

      const anonymousResponse = await anonymous(ctx).get('/auth/session').expect(401);
      expect(anonymousResponse.body).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
      expect(typeof anonymousResponse.body.requestId).toBe('string');
      expect(anonymousResponse.headers['x-request-id']).toBe(anonymousResponse.body.requestId);
    });

    it('cookie inventado é recusado e apagado', async () => {
      const response = await request(ctx.server)
        .get(`${API}/auth/session`)
        .set('Cookie', 'octopus_session=token-que-nao-existe')
        .expect(401);
      expect(sessionCookie(response)).toMatch(/octopus_session=;/);
    });

    it('logout encerra a sessão no servidor, apaga o cookie e registra na auditoria', async () => {
      const { user, password } = await createUser(ctx);
      const client = await loginAs(ctx, { email: user.email, password });

      // Sem o token CSRF o logout é recusado (e a sessão continua valendo).
      expect((await client.agent.post(`${API}/auth/logout`).expect(403)).body.code).toBe('CSRF_INVALID');
      await client.get('/auth/session').expect(200);

      const response = await client.post('/auth/logout').expect(204);
      expect(sessionCookie(response)).toMatch(/octopus_session=;/);
      const session = await ctx.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(session.revokedAt).not.toBeNull();
      expect(await ctx.prisma.auditLog.count({ where: { action: 'auth.logout', userId: user.id } })).toBe(1);

      await client.agent.get(`${API}/auth/session`).expect(401);
      await client.agent.post(`${API}/auth/logout`).set(CSRF_HEADER, client.csrfToken).expect(401);
    });
  });
});
