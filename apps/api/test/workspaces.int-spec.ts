/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { workspaceListResponseSchema, workspaceSchema } from '@octopus/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  anonymous,
  createLoggedUser,
  createTestApp,
  createUser,
  createWorkspace,
  type LoggedUser,
  loginAs,
  type TestApp,
} from './helpers/index.js';

const UNKNOWN_ID = '018f0000-0000-7000-8000-000000000000';

describe('áreas de trabalho (só ADMIN)', () => {
  let ctx: TestApp;
  let admin: LoggedUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createLoggedUser(ctx, 'ADMIN');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('lista todas com as contagens reais de usuários e de blocos', async () => {
    const workspace = await createWorkspace(ctx, { name: 'Área com Contagens' });
    await createUser(ctx, { workspace });
    await createUser(ctx, { workspace, status: 'BLOCKED' });
    await ctx.prisma.block.createMany({
      data: [
        { workspaceId: workspace.id, name: 'Bloco 1' },
        { workspaceId: workspace.id, name: 'Bloco 2' },
        { workspaceId: workspace.id, name: 'Bloco 3' },
      ],
    });
    const empty = await createWorkspace(ctx, { name: 'Área Vazia', active: false });

    const response = await admin.client.get('/workspaces').expect(200);
    const { items } = workspaceListResponseSchema.parse(response.body);
    expect(items.find((item) => item.id === workspace.id)).toMatchObject({
      name: 'Área com Contagens',
      active: true,
      userCount: 2,
      blockCount: 3,
    });
    expect(items.find((item) => item.id === empty.id)).toMatchObject({
      active: false,
      userCount: 0,
      blockCount: 0,
    });
    expect(items.find((item) => item.id === admin.workspaceId)).toMatchObject({
      userCount: 1,
      blockCount: 0,
    });
    // Ordem alfabética em português: maiúsculas e acentos não separam os nomes.
    const names = items.map((item) => item.name);
    expect(names.indexOf('Área com Contagens')).toBeLessThan(names.indexOf('Área Vazia'));
    expect(names).toEqual(
      [...names].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base', numeric: true })),
    );
    await anonymous(ctx).get('/workspaces').expect(401);
  });

  it('cria uma área; nome repetido é CONFLICT; nome inválido é validação', async () => {
    const response = await admin.client.post('/workspaces').send({ name: '  Cliente Boreal ' }).expect(201);
    const created = workspaceSchema.parse(response.body);
    expect(created).toMatchObject({ name: 'Cliente Boreal', active: true, userCount: 0, blockCount: 0 });
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'workspace.created', entityId: created.id },
    });
    expect(audit).toMatchObject({ userId: admin.user.id, workspaceId: created.id, entity: 'workspace' });

    expect(
      (await admin.client.post('/workspaces').send({ name: 'cliente boreal' }).expect(409)).body.code,
    ).toBe('CONFLICT');
    const invalid = await admin.client.post('/workspaces').send({ name: 'A' }).expect(422);
    expect(invalid.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'name' }] });
    expect((await admin.client.post('/workspaces').send({}).expect(422)).body.code).toBe('VALIDATION_ERROR');
  });

  it('renomeia; inexistente é NOT_FOUND; corpo vazio é validação', async () => {
    const workspace = await createWorkspace(ctx, { name: 'Nome Antigo' });
    const taken = await createWorkspace(ctx, { name: 'Nome Ocupado' });
    const response = await admin.client
      .patch(`/workspaces/${workspace.id}`)
      .send({ name: 'Nome Novo' })
      .expect(200);
    expect(workspaceSchema.parse(response.body)).toMatchObject({
      id: workspace.id,
      name: 'Nome Novo',
      active: true,
    });

    expect(
      (await admin.client.patch(`/workspaces/${workspace.id}`).send({ name: taken.name }).expect(409)).body
        .code,
    ).toBe('CONFLICT');
    // Mudar só as maiúsculas do próprio nome não é conflito.
    await admin.client.patch(`/workspaces/${workspace.id}`).send({ name: 'NOME NOVO' }).expect(200);
    expect(
      (await admin.client.patch(`/workspaces/${UNKNOWN_ID}`).send({ name: 'Qualquer' }).expect(404)).body
        .code,
    ).toBe('NOT_FOUND');
    expect((await admin.client.patch(`/workspaces/${workspace.id}`).send({}).expect(422)).body.code).toBe(
      'VALIDATION_ERROR',
    );
    expect(
      (await admin.client.patch('/workspaces/abc').send({ name: 'Qualquer' }).expect(422)).body.code,
    ).toBe('VALIDATION_ERROR');
  });

  it('desativar derruba as sessões da área e impede o login; reativar devolve o acesso', async () => {
    const member = await createLoggedUser(ctx, 'CLIENT');
    const outsider = await createLoggedUser(ctx, 'CLIENT');
    await member.client.get('/me').expect(200);

    const response = await admin.client
      .patch(`/workspaces/${member.workspaceId}`)
      .send({ active: false })
      .expect(200);
    expect(response.body.active).toBe(false);
    await member.client.get('/me').expect(401);
    await outsider.client.get('/me').expect(200);
    const login = await anonymous(ctx)
      .post('/auth/login')
      .send({ email: member.user.email, password: member.password })
      .expect(403);
    expect(login.body.code).toBe('WORKSPACE_INACTIVE');
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'workspace.deactivated', entityId: member.workspaceId },
    });
    expect(audit.meta).toEqual({ revokedSessions: 1 });

    // O ADMIN continua podendo operar na área desativada (para consultar e reativar).
    const switched = await admin.client.inWorkspace(member.workspaceId).get('/auth/session').expect(200);
    expect(switched.body.activeWorkspace.id).toBe(member.workspaceId);

    await admin.client.patch(`/workspaces/${member.workspaceId}`).send({ active: true }).expect(200);
    await loginAs(ctx, { email: member.user.email, password: member.password });
    expect(
      await ctx.prisma.auditLog.count({
        where: { action: 'workspace.activated', entityId: member.workspaceId },
      }),
    ).toBe(1);
  });

  it('o ADMIN não desativa a própria área (SELF_ACTION_FORBIDDEN), mas pode renomeá-la', async () => {
    const response = await admin.client
      .patch(`/workspaces/${admin.workspaceId}`)
      .send({ active: false })
      .expect(409);
    expect(response.body.code).toBe('SELF_ACTION_FORBIDDEN');
    expect((await ctx.prisma.workspace.findUniqueOrThrow({ where: { id: admin.workspaceId } })).active).toBe(
      true,
    );
    await admin.client
      .patch(`/workspaces/${admin.workspaceId}`)
      .send({ name: 'Sede Renomeada', active: true })
      .expect(200);
    await admin.client.get('/me').expect(200);
  });
});
