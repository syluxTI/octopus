import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { type CliContext, createCliContext } from '../src/cli/context.js';
import { runBootstrap } from '../src/cli/lib/bootstrap.js';
import {
  buildTestEnv,
  createTestApp,
  createTestDatabase,
  type EnvOverrides,
  loginAs,
  type TestApp,
  type TestDatabase,
} from './helpers/index.js';

const ADMIN = {
  ADMIN_EMAIL: 'Chefe@Octopus.Test',
  ADMIN_NAME: 'Chefe do Octopus',
  ADMIN_INITIAL_PASSWORD: 'Tentaculos-Iniciais-2026',
  WORKSPACE_NAME: 'Agência Central',
} satisfies EnvOverrides;

describe('comando bootstrap (área e administrador iniciais)', () => {
  const databases: TestDatabase[] = [];
  const contexts: CliContext[] = [];
  const logs: string[] = [];
  const log = (message: string): void => void logs.push(message);

  /** Contexto de CLI (sem Nest) apontando para um banco: novo, ou o informado. */
  async function cli(env: EnvOverrides, database?: TestDatabase): Promise<CliContext> {
    const target = database ?? (await createTestDatabase());
    if (!database) databases.push(target);
    const ctx = createCliContext(buildTestEnv(target, env));
    contexts.push(ctx);
    return ctx;
  }

  afterEach(async () => {
    logs.length = 0;
    for (const ctx of contexts.splice(0)) await ctx.prisma.$disconnect();
  });
  afterAll(async () => {
    for (const database of databases) await database.drop();
  });

  it('sem as variáveis só avisa e não cria nada', async () => {
    const ctx = await cli({ WORKSPACE_NAME: 'Agência Central' });
    await expect(runBootstrap(ctx, log)).resolves.toEqual({ admin: 'skipped', workspace: 'untouched' });
    expect(logs.join('\n')).toMatch(/ADMIN_EMAIL e ADMIN_INITIAL_PASSWORD/);
    expect(await ctx.prisma.user.count()).toBe(0);
    expect(await ctx.prisma.workspace.count()).toBe(0);

    const onlyEmail = await cli({ ADMIN_EMAIL: 'chefe@octopus.test' }, databases[0]);
    await expect(runBootstrap(onlyEmail, log)).resolves.toMatchObject({ admin: 'skipped' });
    expect(await onlyEmail.prisma.user.count()).toBe(0);
  });

  it('cria a área e o ADMIN com troca de senha obrigatória; rodar de novo não muda nada', async () => {
    const ctx = await cli(ADMIN);
    await expect(runBootstrap(ctx, log)).resolves.toEqual({ admin: 'created', workspace: 'created' });

    const admin = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'chefe@octopus.test' },
      include: { workspace: true },
    });
    expect(admin).toMatchObject({
      role: 'ADMIN',
      status: 'ACTIVE',
      name: 'Chefe do Octopus',
      mustChangePassword: true,
      workspace: { name: 'Agência Central', active: true },
    });
    expect(admin.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await ctx.passwords.verify(admin.passwordHash, ADMIN.ADMIN_INITIAL_PASSWORD)).toBe(true);
    expect(logs.join('\n')).not.toContain(ADMIN.ADMIN_INITIAL_PASSWORD);
    const audit = await ctx.prisma.auditLog.findMany({ orderBy: { id: 'asc' } });
    expect(audit.map((row) => row.action)).toEqual([
      'bootstrap.workspace_created',
      'bootstrap.admin_created',
    ]);
    expect(JSON.stringify(audit.map((row) => row.meta))).not.toContain(ADMIN.ADMIN_INITIAL_PASSWORD);

    // Segunda execução, até com variáveis diferentes: nada é criado nem sobrescrito.
    const again = await cli(
      {
        ...ADMIN,
        ADMIN_EMAIL: 'outro@octopus.test',
        ADMIN_NAME: 'Outro Nome',
        ADMIN_INITIAL_PASSWORD: 'Outra-Senha-Inicial-22',
        WORKSPACE_NAME: 'Outra Área',
      },
      databases.at(-1),
    );
    await expect(runBootstrap(again, log)).resolves.toEqual({ admin: 'existing', workspace: 'untouched' });
    await expect(runBootstrap(again, log)).resolves.toEqual({ admin: 'existing', workspace: 'untouched' });
    const after = await again.prisma.user.findMany();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: admin.id,
      name: 'Chefe do Octopus',
      passwordHash: admin.passwordHash,
      updatedAt: admin.updatedAt,
    });
    expect(await again.prisma.workspace.count()).toBe(1);
    expect(await again.prisma.auditLog.count()).toBe(2);
  });

  it('reaproveita a área que já existe com o nome de WORKSPACE_NAME', async () => {
    const ctx = await cli(ADMIN);
    const existing = await ctx.prisma.workspace.create({ data: { name: 'Agência Central' } });
    await expect(runBootstrap(ctx, log)).resolves.toEqual({ admin: 'created', workspace: 'existing' });
    expect(await ctx.prisma.workspace.count()).toBe(1);
    expect((await ctx.prisma.user.findFirstOrThrow()).workspaceId).toBe(existing.id);
  });

  it('ADMIN bloqueado também conta como "já existe"; e-mail de um CLIENT nunca é promovido', async () => {
    const ctx = await cli(ADMIN);
    const workspace = await ctx.prisma.workspace.create({ data: { name: 'Área Qualquer' } });
    const client = await ctx.prisma.user.create({
      data: {
        workspaceId: workspace.id,
        role: 'CLIENT',
        name: 'Cliente',
        email: 'chefe@octopus.test',
        passwordHash: 'x',
      },
    });
    await expect(runBootstrap(ctx, log)).resolves.toEqual({ admin: 'conflict', workspace: 'untouched' });
    expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id: client.id } })).toMatchObject({
      role: 'CLIENT',
      passwordHash: 'x',
    });

    await ctx.prisma.user.create({
      data: {
        workspaceId: workspace.id,
        role: 'ADMIN',
        status: 'BLOCKED',
        name: 'Antigo',
        email: 'antigo@octopus.test',
        passwordHash: 'x',
      },
    });
    await expect(runBootstrap(ctx, log)).resolves.toMatchObject({ admin: 'existing' });
    expect(await ctx.prisma.user.count()).toBe(2);
  });

  it('recusa senha inicial fraca (erro, nada criado)', async () => {
    const ctx = await cli({ ...ADMIN, ADMIN_INITIAL_PASSWORD: 'administrador123' });
    await expect(runBootstrap(ctx, log)).rejects.toThrow(/ADMIN_INITIAL_PASSWORD recusada/);
    expect(await ctx.prisma.user.count()).toBe(0);
    expect(await ctx.prisma.workspace.count()).toBe(0);
  });

  it('duas execuções ao mesmo tempo criam um único ADMIN', async () => {
    const first = await cli(ADMIN);
    const second = await cli(ADMIN, databases.at(-1));
    const results = await Promise.all([runBootstrap(first, log), runBootstrap(second, log)]);
    expect(results.map((result) => result.admin).sort()).toEqual(['created', 'existing']);
    expect(await first.prisma.user.count({ where: { role: 'ADMIN' } })).toBe(1);
    expect(await first.prisma.workspace.count()).toBe(1);
  });

  describe('com a API', () => {
    let ctx: TestApp;
    afterAll(async () => {
      await ctx.close();
    });

    it('o ADMIN criado entra pela API e é obrigado a trocar a senha', async () => {
      ctx = await createTestApp();
      const cliCtx = await cli(ADMIN, ctx.database);
      await runBootstrap(cliCtx, log);

      const client = await loginAs(ctx, {
        email: 'chefe@octopus.test',
        password: ADMIN.ADMIN_INITIAL_PASSWORD,
      });
      expect(client.session.user).toMatchObject({ role: 'ADMIN', mustChangePassword: true });
      expect(client.session.activeWorkspace.name).toBe('Agência Central');
      await client.get('/users').expect(403);
      await client
        .post('/me/password')
        .send({ currentPassword: ADMIN.ADMIN_INITIAL_PASSWORD, newPassword: 'Senha-Definitiva-Forte-2' })
        .expect(200);
      await client.get('/users').expect(200);
    });
  });
});
