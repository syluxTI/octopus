/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { userListResponseSchema, userSchema } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppException } from '../src/common/app-exception.js';
import type { AuthContext } from '../src/common/auth/auth.types.js';
import { UsersService } from '../src/modules/users/users.service.js';
import {
  anonymous,
  createLoggedUser,
  createTestApp,
  createUser,
  createWorkspace,
  DEFAULT_TEST_PASSWORD,
  type LoggedUser,
  loginAs,
  type TestApp,
} from './helpers/index.js';

const INITIAL_PASSWORD = 'Senha-Inicial-Do-Admin-9';
const NEW_PASSWORD = 'Outra-Senha-Bem-Longa-77';
const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';

describe('usuários (só ADMIN)', () => {
  let ctx: TestApp;
  let admin: LoggedUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createLoggedUser(ctx, 'ADMIN', { name: 'Admin Principal' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  const auditOf = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findFirst({ where: { action, entityId }, orderBy: { id: 'desc' } });

  describe('listagem e consulta', () => {
    it('lista todas as áreas, paginada, sem campos internos', async () => {
      const workspace = await createWorkspace(ctx, { name: 'Área da Listagem' });
      await createUser(ctx, { workspace, name: 'Zuleica Listada', email: 'zuleica@listagem.test' });
      await createUser(ctx, {
        workspace,
        name: 'Abel Listado',
        email: 'abel@listagem.test',
        status: 'BLOCKED',
      });
      await createUser(ctx, {
        workspace,
        role: 'ADMIN',
        name: 'Carla Listada',
        email: 'carla@listagem.test',
      });

      const all = await admin.client.get('/users').query({ pageSize: 100 }).expect(200);
      const body = userListResponseSchema.parse(all.body);
      expect(body.total).toBeGreaterThanOrEqual(4);
      expect(body.items.some((user) => user.id === admin.user.id)).toBe(true);
      expect(JSON.stringify(all.body)).not.toMatch(/passwordHash|argon2|"photo"/);
      const item = body.items.find((user) => user.email === 'abel@listagem.test');
      expect(item).toMatchObject({
        status: 'BLOCKED',
        role: 'CLIENT',
        workspace: { id: workspace.id, name: 'Área da Listagem' },
      });

      const inWorkspace = await admin.client.get('/users').query({ workspaceId: workspace.id }).expect(200);
      expect((inWorkspace.body.items as { name: string }[]).map((user) => user.name)).toEqual([
        'Abel Listado',
        'Carla Listada',
        'Zuleica Listada',
      ]);

      const paged = await admin.client
        .get('/users')
        .query({ workspaceId: workspace.id, page: 2, pageSize: 2 })
        .expect(200);
      expect(paged.body).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
      expect(paged.body.items).toHaveLength(1);

      const filter = async (query: Record<string, string>): Promise<string[]> =>
        (
          (
            await admin.client
              .get('/users')
              .query({ workspaceId: workspace.id, ...query })
              .expect(200)
          ).body.items as {
            email: string;
          }[]
        ).map((user) => user.email);
      expect(await filter({ search: 'ZULEICA' })).toEqual(['zuleica@listagem.test']);
      expect(await filter({ search: 'abel@list' })).toEqual(['abel@listagem.test']);
      expect(await filter({ role: 'ADMIN' })).toEqual(['carla@listagem.test']);
      expect(await filter({ status: 'BLOCKED' })).toEqual(['abel@listagem.test']);

      expect((await admin.client.get('/users').query({ pageSize: 1000 }).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
      expect((await admin.client.get('/users').query({ role: 'ROOT' }).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('consulta um usuário; inexistente é NOT_FOUND; id malformado é validação', async () => {
      const { user } = await createUser(ctx);
      const found = await admin.client.get(`/users/${user.id}`).expect(200);
      expect(userSchema.parse(found.body)).toMatchObject({
        id: user.id,
        email: user.email,
        status: 'ACTIVE',
      });
      expect((await admin.client.get(`/users/${UNKNOWN_ID}`).expect(404)).body.code).toBe('NOT_FOUND');
      expect((await admin.client.get('/users/123').expect(422)).body.code).toBe('VALIDATION_ERROR');
      await anonymous(ctx).get(`/users/${user.id}`).expect(401);
    });
  });

  describe('criação', () => {
    it('cria com senha inicial; o usuário entra e é obrigado a trocá-la', async () => {
      const workspace = await createWorkspace(ctx);
      const response = await admin.client
        .post('/users')
        .send({
          name: ' Helena Duarte ',
          email: ' Helena.Duarte@Exemplo.Test ',
          role: 'CLIENT',
          workspaceId: workspace.id,
          initialPassword: INITIAL_PASSWORD,
        })
        .expect(201);
      const created = userSchema.parse(response.body);
      expect(created).toMatchObject({
        name: 'Helena Duarte',
        email: 'helena.duarte@exemplo.test',
        role: 'CLIENT',
        status: 'ACTIVE',
        mustChangePassword: true,
        photoUrl: null,
        lastLoginAt: null,
      });
      expect(created.workspace.id).toBe(workspace.id);
      expect(JSON.stringify(response.body)).not.toContain(INITIAL_PASSWORD);

      const audit = await auditOf('user.created', created.id);
      expect(audit).toMatchObject({ userId: admin.user.id, workspaceId: workspace.id, entity: 'user' });
      expect(JSON.stringify(audit?.meta)).not.toContain(INITIAL_PASSWORD);

      const client = await loginAs(ctx, { email: created.email, password: INITIAL_PASSWORD });
      expect(client.session.user.mustChangePassword).toBe(true);
      expect((await client.get('/me').expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      await client
        .post('/me/password')
        .send({ currentPassword: INITIAL_PASSWORD, newPassword: NEW_PASSWORD })
        .expect(200);
      await client.get('/me').expect(200);
    });

    it('e-mail repetido (em qualquer área, sem diferenciar maiúsculas): EMAIL_IN_USE', async () => {
      const existing = await createUser(ctx);
      const workspace = await createWorkspace(ctx);
      const response = await admin.client
        .post('/users')
        .send({
          name: 'Outra Pessoa',
          email: existing.user.email.toUpperCase(),
          role: 'CLIENT',
          workspaceId: workspace.id,
          initialPassword: INITIAL_PASSWORD,
        })
        .expect(409);
      expect(response.body.code).toBe('EMAIL_IN_USE');
    });

    it('senha inicial fraca, área inexistente e corpo inválido são recusados', async () => {
      const workspace = await createWorkspace(ctx);
      const base = {
        name: 'Pessoa Nova',
        email: 'pessoa.nova@exemplo.test',
        role: 'CLIENT',
        workspaceId: workspace.id,
      };

      const weak = await admin.client
        .post('/users')
        .send({ ...base, initialPassword: 'qwertyuiop' })
        .expect(422);
      expect(weak.body.code).toBe('WEAK_PASSWORD');
      const sameAsEmail = await admin.client
        .post('/users')
        .send({ ...base, initialPassword: base.email })
        .expect(422);
      expect(sameAsEmail.body.code).toBe('WEAK_PASSWORD');

      const noWorkspace = await admin.client
        .post('/users')
        .send({ ...base, workspaceId: UNKNOWN_ID, initialPassword: INITIAL_PASSWORD })
        .expect(422);
      expect(noWorkspace.body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ path: 'workspaceId' }],
      });

      const invalid = await admin.client
        .post('/users')
        .send({ name: 'X', email: 'ruim', role: 'ROOT' })
        .expect(422);
      const paths = (invalid.body.details as { path: string }[]).map((detail) => detail.path);
      expect(paths).toEqual(
        expect.arrayContaining(['name', 'email', 'role', 'workspaceId', 'initialPassword']),
      );
      expect(await ctx.prisma.user.count({ where: { email: base.email } })).toBe(0);
    });
  });

  describe('alteração', () => {
    it('altera nome, e-mail, perfil e área', async () => {
      const { user } = await createUser(ctx);
      const target = await createWorkspace(ctx, { name: 'Destino da Mudança' });
      const response = await admin.client
        .patch(`/users/${user.id}`)
        .send({
          name: 'Nome Alterado',
          email: 'alterado@exemplo.test',
          role: 'ADMIN',
          workspaceId: target.id,
        })
        .expect(200);
      expect(userSchema.parse(response.body)).toMatchObject({
        name: 'Nome Alterado',
        email: 'alterado@exemplo.test',
        role: 'ADMIN',
        workspace: { id: target.id, name: 'Destino da Mudança' },
      });
      const audit = await auditOf('user.updated', user.id);
      expect(audit?.meta).toMatchObject({
        fields: ['name', 'email', 'role', 'workspaceId'],
        role: { from: 'CLIENT', to: 'ADMIN' },
      });
      // O novo perfil vale na requisição seguinte, sem novo login.
      const promoted = await loginAs(ctx, {
        email: 'alterado@exemplo.test',
        password: DEFAULT_TEST_PASSWORD,
      });
      await promoted.get('/users').expect(200);
      await admin.client.patch(`/users/${user.id}`).send({ role: 'CLIENT' }).expect(200);
      await promoted.get('/users').expect(403);
    });

    it('EMAIL_IN_USE, área inexistente, corpo vazio e usuário inexistente', async () => {
      const first = await createUser(ctx);
      const second = await createUser(ctx);
      const path = `/users/${second.user.id}`;
      expect((await admin.client.patch(path).send({ email: first.user.email }).expect(409)).body.code).toBe(
        'EMAIL_IN_USE',
      );
      expect((await admin.client.patch(path).send({ workspaceId: UNKNOWN_ID }).expect(422)).body.code).toBe(
        'VALIDATION_ERROR',
      );
      expect((await admin.client.patch(path).send({}).expect(422)).body.code).toBe('VALIDATION_ERROR');
      expect(
        (await admin.client.patch(`/users/${UNKNOWN_ID}`).send({ name: 'Fulano' }).expect(404)).body.code,
      ).toBe('NOT_FOUND');
      // Reenviar o próprio e-mail não é conflito.
      await admin.client.patch(path).send({ email: second.user.email }).expect(200);
    });

    it('ninguém tira o próprio perfil de ADMIN (SELF_ACTION_FORBIDDEN)', async () => {
      const response = await admin.client
        .patch(`/users/${admin.user.id}`)
        .send({ role: 'CLIENT' })
        .expect(409);
      expect(response.body.code).toBe('SELF_ACTION_FORBIDDEN');
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: admin.user.id } })).role).toBe('ADMIN');
      // Os outros campos da própria conta podem ser alterados por aqui.
      await admin.client
        .patch(`/users/${admin.user.id}`)
        .send({ name: 'Admin Principal', role: 'ADMIN' })
        .expect(200);
    });
  });

  describe('área desativada', () => {
    it('criar usuário em área desativada é recusado (WORKSPACE_INACTIVE) e nada é gravado', async () => {
      const inactive = await createWorkspace(ctx, { name: 'Área Parada', active: false });
      const body = {
        name: 'Pessoa Sem Acesso',
        email: 'sem.acesso@exemplo.test',
        role: 'CLIENT',
        workspaceId: inactive.id,
        initialPassword: INITIAL_PASSWORD,
      };
      const refused = await admin.client.post('/users').send(body).expect(409);
      expect(refused.body).toMatchObject({
        code: 'WORKSPACE_INACTIVE',
        details: [{ path: 'workspaceId' }],
      });
      expect(refused.body.message).toMatch(/desativada/);
      expect(await ctx.prisma.user.count({ where: { email: body.email } })).toBe(0);

      // Reativada, a mesma requisição passa.
      await ctx.prisma.workspace.update({ where: { id: inactive.id }, data: { active: true } });
      await admin.client.post('/users').send(body).expect(201);
    });

    it('trocar a área de um usuário para uma desativada é recusado — inclusive a do próprio ADMIN', async () => {
      const inactive = await createWorkspace(ctx, { active: false });
      const { user, workspaceId } = await createUser(ctx);

      const refused = await admin.client
        .patch(`/users/${user.id}`)
        .send({ name: 'Nome Que Não Entra', workspaceId: inactive.id })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'WORKSPACE_INACTIVE', details: [{ path: 'workspaceId' }] });
      // Nada foi gravado pela metade.
      expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({
        name: user.name,
        workspaceId,
      });

      // O ADMIN não se tranca para fora: continua na própria área e com acesso.
      const self = await admin.client
        .patch(`/users/${admin.user.id}`)
        .send({ workspaceId: inactive.id })
        .expect(409);
      expect(self.body.code).toBe('WORKSPACE_INACTIVE');
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: admin.user.id } })).workspaceId).toBe(
        admin.workspaceId,
      );
      await admin.client.get('/users').expect(200);
    });

    it('quem já está em área desativada continua editável nos outros campos e pode sair para uma ativa', async () => {
      const inactive = await createWorkspace(ctx, { active: false });
      const { user } = await createUser(ctx, { workspace: inactive });
      const path = `/users/${user.id}`;

      const renamed = await admin.client.patch(path).send({ name: 'Nome Novo' }).expect(200);
      expect(userSchema.parse(renamed.body)).toMatchObject({
        name: 'Nome Novo',
        workspace: { id: inactive.id },
      });
      // Reenviar a MESMA área (o formulário manda todos os campos) não é troca de área.
      await admin.client
        .patch(path)
        .send({ name: 'Outro Nome', role: 'CLIENT', workspaceId: inactive.id })
        .expect(200);

      const active = await createWorkspace(ctx);
      const moved = await admin.client.patch(path).send({ workspaceId: active.id }).expect(200);
      expect(moved.body.workspace.id).toBe(active.id);
    });
  });

  describe('bloqueio', () => {
    it('bloquear derruba as sessões na hora e impede o login; desbloquear devolve o acesso', async () => {
      const target = await createLoggedUser(ctx, 'CLIENT');
      await target.client.get('/me').expect(200);

      const blocked = await admin.client.post(`/users/${target.user.id}/block`).expect(200);
      expect(userSchema.parse(blocked.body).status).toBe('BLOCKED');
      expect((await target.client.get('/me').expect(401)).body.code).toBe('UNAUTHENTICATED');
      const login = await anonymous(ctx)
        .post('/auth/login')
        .send({ email: target.user.email, password: target.password })
        .expect(403);
      expect(login.body.code).toBe('ACCOUNT_BLOCKED');
      expect((await auditOf('user.blocked', target.user.id))?.meta).toEqual({ revokedSessions: 1 });
      // Bloquear de novo não é erro.
      await admin.client.post(`/users/${target.user.id}/block`).expect(200);

      const unblocked = await admin.client.post(`/users/${target.user.id}/unblock`).expect(200);
      expect(unblocked.body.status).toBe('ACTIVE');
      await loginAs(ctx, { email: target.user.email, password: target.password });
      expect(await auditOf('user.unblocked', target.user.id)).not.toBeNull();
      await admin.client.post(`/users/${target.user.id}/unblock`).expect(200);
      expect((await admin.client.post(`/users/${UNKNOWN_ID}/block`).expect(404)).body.code).toBe('NOT_FOUND');
    });

    it('ninguém bloqueia a si mesmo (SELF_ACTION_FORBIDDEN)', async () => {
      const response = await admin.client.post(`/users/${admin.user.id}/block`).expect(409);
      expect(response.body.code).toBe('SELF_ACTION_FORBIDDEN');
      await admin.client.get('/me').expect(200);
    });

    it('um ADMIN pode bloquear ou rebaixar outro enquanto sobrar um ativo', async () => {
      const second = await createLoggedUser(ctx, 'ADMIN');
      const third = await createUser(ctx, { role: 'ADMIN' });
      await admin.client.post(`/users/${second.user.id}/block`).expect(200);
      await second.client.get('/users').expect(401);
      await admin.client.patch(`/users/${third.user.id}`).send({ role: 'CLIENT' }).expect(200);
    });
  });

  describe('nova senha inicial', () => {
    it('define a senha, exige a troca no próximo acesso e derruba as sessões', async () => {
      const target = await createLoggedUser(ctx, 'CLIENT');
      const response = await admin.client
        .post(`/users/${target.user.id}/password`)
        .send({ initialPassword: INITIAL_PASSWORD })
        .expect(200);
      expect(userSchema.parse(response.body).mustChangePassword).toBe(true);
      await target.client.get('/me').expect(401);
      await anonymous(ctx)
        .post('/auth/login')
        .send({ email: target.user.email, password: target.password })
        .expect(401);

      const client = await loginAs(ctx, { email: target.user.email, password: INITIAL_PASSWORD });
      expect((await client.get('/me').expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      const audit = await auditOf('user.password_reset', target.user.id);
      expect(audit?.meta).toEqual({ revokedSessions: 1 });
    });

    it('senha fraca é recusada; a própria senha não se troca por aqui', async () => {
      const { user } = await createUser(ctx, { name: 'Gustavo Nogueira' });
      const weak = await admin.client
        .post(`/users/${user.id}/password`)
        .send({ initialPassword: 'gustavo.nogueira' })
        .expect(422);
      expect(weak.body.code).toBe('WEAK_PASSWORD');
      const short = await admin.client
        .post(`/users/${user.id}/password`)
        .send({ initialPassword: 'curta' })
        .expect(422);
      expect(short.body.code).toBe('VALIDATION_ERROR');

      const self = await admin.client
        .post(`/users/${admin.user.id}/password`)
        .send({ initialPassword: INITIAL_PASSWORD })
        .expect(409);
      expect(self.body.code).toBe('SELF_ACTION_FORBIDDEN');
      await admin.client.get('/me').expect(200);
    });
  });
});

/**
 * LAST_ADMIN só acontece quando quem age deixou de ser um ADMIN ativo DEPOIS de passar pelos guardas (duas
 * requisições simultâneas). Banco próprio: com um único ADMIN ativo o cenário é reproduzido chamando o serviço
 * com o contexto de quem já tinha passado pelos guardas.
 */
describe('usuários: último ADMIN ativo (LAST_ADMIN)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  const contextOf = (user: {
    id: string;
    workspaceId: string;
    name: string;
    email: string;
  }): AuthContext => ({
    user: {
      id: user.id,
      role: 'ADMIN',
      name: user.name,
      email: user.email,
      workspaceId: user.workspaceId,
      mustChangePassword: false,
    },
    session: { id: '018f0000-0000-7000-8000-00000000aaaa', expiresAt: new Date(Date.now() + 60_000) },
    workspace: { id: user.workspaceId, name: 'Área' },
  });

  it('não bloqueia nem rebaixa o último ADMIN ativo', async () => {
    const last = await createUser(ctx, { role: 'ADMIN' });
    const stale = await createUser(ctx, { role: 'ADMIN', status: 'BLOCKED' }); // bloqueado com a requisição em voo
    const users = ctx.app.get(UsersService);
    const request = { ip: '127.0.0.1', headers: {} } as never;

    const blockAttempt = await users
      .block(last.user.id, contextOf(stale.user))
      .catch((error: unknown) => error);
    expect(blockAttempt).toBeInstanceOf(AppException);
    expect((blockAttempt as AppException).code).toBe('LAST_ADMIN');
    expect((blockAttempt as AppException).getStatus()).toBe(409);

    const demoteAttempt = await users
      .update(last.user.id, { role: 'CLIENT' }, contextOf(stale.user), request)
      .catch((error: unknown) => error);
    expect((demoteAttempt as AppException).code).toBe('LAST_ADMIN');

    const unchanged = await ctx.prisma.user.findUniqueOrThrow({ where: { id: last.user.id } });
    expect(unchanged).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
  });

  it('dois ADMINs se bloqueando ao mesmo tempo: só um consegue', async () => {
    const first = await createLoggedUser(ctx, 'ADMIN');
    const second = await createLoggedUser(ctx, 'ADMIN');
    // Deixa só estes dois como ADMINs ativos.
    await ctx.prisma.user.updateMany({
      where: { role: 'ADMIN', id: { notIn: [first.user.id, second.user.id] } },
      data: { status: 'BLOCKED' },
    });
    const users = ctx.app.get(UsersService);
    const results = await Promise.allSettled([
      users.block(second.user.id, contextOf(first.user)),
      users.block(first.user.id, contextOf(second.user)),
    ]);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as AppException).code).toBe('LAST_ADMIN');
    expect(await ctx.prisma.user.count({ where: { role: 'ADMIN', status: 'ACTIVE' } })).toBe(1);
  });
});
