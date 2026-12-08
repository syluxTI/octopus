/**
 * FÁBRICAS DE TESTE — gravam direto no banco do app de teste.
 *
 *   const workspace = await createWorkspace(ctx);                          // área ativa
 *   const { user, password } = await createUser(ctx, { role: 'CLIENT', workspace });
 *   const { client, user, workspace } = await createLoggedUser(ctx, 'ADMIN');   // já com login feito
 *   await client.get('/me').expect(200);
 *
 * Todo usuário nasce ACTIVE, sem troca de senha pendente e com a senha DEFAULT_TEST_PASSWORD (a não ser que
 * `password` seja informado). Sem `workspace`, uma área nova é criada para ele.
 */
import type { Role, User, Workspace } from '../../src/generated/prisma/client.js';
import type { TestApp } from './app.js';
import { loginAs, type TestClient } from './client.js';

/** Senha padrão das contas criadas pelas fábricas (passa na política de senha). */
export const DEFAULT_TEST_PASSWORD = 'Tentaculo-Forte-2026!';

let sequence = 0;
const next = (): number => (sequence += 1);

/** Hash Argon2 por senha, em cache: gerar um por usuário deixaria a suíte lenta. */
const hashCache = new Map<string, Promise<string>>();
function hashPassword(ctx: TestApp, password: string): Promise<string> {
  let hash = hashCache.get(password);
  if (!hash) {
    hash = ctx.passwords.hash(password);
    hashCache.set(password, hash);
  }
  return hash;
}

export async function createWorkspace(
  ctx: TestApp,
  overrides: Partial<Pick<Workspace, 'name' | 'active'>> = {},
): Promise<Workspace> {
  return ctx.prisma.workspace.create({ data: { name: `Área de Teste ${next()}`, ...overrides } });
}

export interface CreateUserOptions {
  role?: Role;
  /** Área do usuário. Padrão: cria uma nova. */
  workspace?: Pick<Workspace, 'id'>;
  name?: string;
  email?: string;
  password?: string;
  status?: User['status'];
  mustChangePassword?: boolean;
}

export interface CreatedUser {
  user: User;
  /** Senha em claro (só existe nos testes). */
  password: string;
  workspaceId: string;
}

export async function createUser(ctx: TestApp, options: CreateUserOptions = {}): Promise<CreatedUser> {
  const { role = 'CLIENT', password = DEFAULT_TEST_PASSWORD } = options;
  const n = next();
  const workspaceId = options.workspace?.id ?? (await createWorkspace(ctx)).id;
  const user = await ctx.prisma.user.create({
    data: {
      workspaceId,
      role,
      status: options.status ?? 'ACTIVE',
      name: options.name ?? (role === 'ADMIN' ? `Administrador ${n}` : `Cliente ${n}`),
      email: options.email ?? `${role.toLowerCase()}${n}@exemplo.test`,
      passwordHash: await hashPassword(ctx, password),
      mustChangePassword: options.mustChangePassword ?? false,
    },
  });
  return { user, password, workspaceId };
}

export interface LoggedUser extends CreatedUser {
  /** Cliente HTTP já autenticado (cookie + CSRF). */
  client: TestClient;
}

/** Cria o usuário e faz o login pela API real. */
export async function createLoggedUser(
  ctx: TestApp,
  role: Role = 'CLIENT',
  options: Omit<CreateUserOptions, 'role'> = {},
): Promise<LoggedUser> {
  const created = await createUser(ctx, { ...options, role });
  const client = await loginAs(ctx, { email: created.user.email, password: created.password });
  return { ...created, client };
}
