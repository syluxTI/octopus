import type { CliContext } from '../context.js';

export interface BootstrapResult {
  /**
   * created  = administrador inicial criado agora
   * existing = já havia um ADMIN: nada foi alterado
   * skipped  = faltam variáveis (ADMIN_EMAIL / ADMIN_INITIAL_PASSWORD): só avisou
   * conflict = o e-mail de ADMIN_EMAIL já pertence a um usuário que não é ADMIN: nada foi alterado
   */
  admin: 'created' | 'existing' | 'skipped' | 'conflict';
  /** created = área WORKSPACE_NAME criada agora; existing = já existia; untouched = nem foi consultada. */
  workspace: 'created' | 'existing' | 'untouched';
}

type Log = (message: string) => void;
const defaultLog: Log = (message) => console.log(`[bootstrap] ${message}`);

/**
 * Administrador e área de trabalho iniciais. IDEMPOTENTE: só age enquanto não existir NENHUM usuário ADMIN e
 * nunca sobrescreve nada (nome, senha, área ou perfil de quem já existe). O administrador nasce com
 * mustChangePassword = true: troca a senha no primeiro acesso. Sem as variáveis, avisa e termina com sucesso.
 */
export async function runBootstrap(ctx: CliContext, log: Log = defaultLog): Promise<BootstrapResult> {
  const { prisma, env, passwords, audit } = ctx;

  const hasAdmin = async (): Promise<boolean> =>
    (await prisma.user.findFirst({ where: { role: 'ADMIN' }, select: { id: true } })) !== null;
  if (await hasAdmin()) {
    log('já existe administrador: nada a fazer.');
    return { admin: 'existing', workspace: 'untouched' };
  }

  const email = env.ADMIN_EMAIL;
  const password = env.ADMIN_INITIAL_PASSWORD;
  if (!email || !password) {
    const missing = [!email ? 'ADMIN_EMAIL' : null, !password ? 'ADMIN_INITIAL_PASSWORD' : null].filter(
      Boolean,
    );
    log(`aviso: nenhum administrador existe e falta definir ${missing.join(' e ')}. Nada foi criado.`);
    return { admin: 'skipped', workspace: 'untouched' };
  }
  const name = env.ADMIN_NAME;

  const clash = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (clash) {
    log(
      'aviso: o e-mail de ADMIN_EMAIL já pertence a um usuário que não é administrador. Nada foi alterado.',
    );
    return { admin: 'conflict', workspace: 'untouched' };
  }

  const violation = passwords.policyViolation(password, { email, name });
  if (violation) throw new Error(`ADMIN_INITIAL_PASSWORD recusada pela política de senhas: ${violation}`);
  const passwordHash = await passwords.hash(password);

  return prisma.$transaction(async (tx) => {
    // Duas instâncias subindo ao mesmo tempo: só uma cria (a outra espera aqui e encontra o ADMIN pronto).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('octopus:bootstrap'))`;
    if ((await tx.user.findFirst({ where: { role: 'ADMIN' }, select: { id: true } })) !== null) {
      log('já existe administrador: nada a fazer.');
      return { admin: 'existing', workspace: 'untouched' } as const;
    }

    let workspace = await tx.workspace.findFirst({
      where: { name: env.WORKSPACE_NAME },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    });
    const workspaceOutcome = workspace ? 'existing' : 'created';
    workspace ??= await tx.workspace.create({
      data: { name: env.WORKSPACE_NAME },
      select: { id: true, name: true },
    });
    if (workspaceOutcome === 'created') {
      log(`área de trabalho criada: "${workspace.name}".`);
      await audit.record(
        {
          action: 'bootstrap.workspace_created',
          workspaceId: workspace.id,
          entity: 'workspace',
          entityId: workspace.id,
        },
        tx,
      );
    }

    const admin = await tx.user.create({
      data: {
        workspaceId: workspace.id,
        role: 'ADMIN',
        status: 'ACTIVE',
        name,
        email,
        passwordHash,
        mustChangePassword: true,
      },
      select: { id: true },
    });
    await audit.record(
      {
        action: 'bootstrap.admin_created',
        userId: admin.id,
        workspaceId: workspace.id,
        entity: 'user',
        entityId: admin.id,
      },
      tx,
    );
    log(`administrador criado: ${email} (troca a senha no primeiro acesso).`);
    return { admin: 'created', workspace: workspaceOutcome } as const;
  });
}
