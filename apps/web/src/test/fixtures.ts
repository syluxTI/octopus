import type {
  AppConfigResponse,
  CommentSettings,
  CommentSummary,
  LegalInfoResponse,
  MyAccount,
  Role,
  SessionResponse,
  User,
  UserListResponse,
  Workspace,
  WorkspaceListResponse,
} from '@octopus/shared';

/** Dados de exemplo dos testes, sempre no formato do contrato (packages/shared). */

export const WS_HOME = { id: '11111111-1111-4111-8111-111111111111', name: 'ClickLab' } as const;
export const WS_OTHER = { id: '22222222-2222-4222-8222-222222222222', name: 'Estúdio Aurora' } as const;

export const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const CLIENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const BLOCKED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

export const CSRF = 'csrf-de-teste';

export function sessionFixture(
  role: Role = 'ADMIN',
  overrides: Partial<SessionResponse['user']> & { activeWorkspace?: SessionResponse['activeWorkspace'] } = {},
): SessionResponse {
  const { activeWorkspace, ...user } = overrides;
  const workspace = user.workspace ?? WS_HOME;
  return {
    user: {
      id: role === 'ADMIN' ? ADMIN_ID : CLIENT_ID,
      role,
      name: role === 'ADMIN' ? 'Marina Duarte' : 'Rafael Monteiro',
      email: role === 'ADMIN' ? 'marina@exemplo.com.br' : 'rafael@exemplo.com.br',
      photoUrl: null,
      mustChangePassword: false,
      workspace,
      ...user,
    },
    activeWorkspace: activeWorkspace ?? workspace,
    csrfToken: CSRF,
    expiresAt: '2026-12-03T08:00:00.000Z',
  };
}

export function accountFixture(overrides: Partial<MyAccount> = {}): MyAccount {
  return {
    id: ADMIN_ID,
    role: 'ADMIN',
    name: 'Marina Duarte',
    email: 'marina@exemplo.com.br',
    photoUrl: null,
    workspace: WS_HOME,
    lastLoginAt: '2026-12-02T12:10:00.000Z',
    createdAt: '2026-10-01T13:00:00.000Z',
    ...overrides,
  };
}

export function userFixture(overrides: Partial<User> = {}): User {
  return {
    id: ADMIN_ID,
    role: 'ADMIN',
    status: 'ACTIVE',
    name: 'Marina Duarte',
    email: 'marina@exemplo.com.br',
    photoUrl: null,
    mustChangePassword: false,
    workspace: WS_HOME,
    lastLoginAt: '2026-12-02T12:10:00.000Z',
    createdAt: '2026-10-01T13:00:00.000Z',
    ...overrides,
  };
}

export const usersFixture: User[] = [
  userFixture(),
  userFixture({
    id: CLIENT_ID,
    role: 'CLIENT',
    name: 'Rafael Monteiro',
    email: 'rafael@exemplo.com.br',
    workspace: WS_OTHER,
    lastLoginAt: null,
    mustChangePassword: true,
  }),
  userFixture({
    id: BLOCKED_ID,
    role: 'CLIENT',
    status: 'BLOCKED',
    name: 'Beatriz Nogueira',
    email: 'beatriz@exemplo.com.br',
    lastLoginAt: '2026-11-11T22:05:00.000Z',
  }),
];

export function userListFixture(items: User[] = usersFixture, page = 1, total = items.length, pageSize = 20): UserListResponse {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export function workspaceFixture(overrides: Partial<Workspace> = {}): Workspace {
  return { ...WS_HOME, active: true, userCount: 2, blockCount: 3, createdAt: '2026-10-01T13:00:00.000Z', ...overrides };
}

export const workspacesFixture: WorkspaceListResponse = {
  items: [
    workspaceFixture(),
    workspaceFixture({ ...WS_OTHER, userCount: 1, blockCount: 0, createdAt: '2026-11-05T13:00:00.000Z' }),
  ],
};

export function configFixture(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    appName: 'Octopus',
    timezone: 'America/Sao_Paulo',
    networksConfigured: ['INSTAGRAM', 'TIKTOK'],
    simulation: false,
    aiEnabled: true,
    mediaMaxBytes: 1024 * 1024 * 1024,
    ...overrides,
  };
}

/** GET /comments/summary — por padrão, nada pendente (o selo do menu não aparece). */
export function commentSummaryFixture(overrides: Partial<CommentSummary> = {}): CommentSummary {
  const byStatus = { NEW: 0, SUGGESTED: 0, SENDING: 0, REPLIED: 0, IGNORED: 0, BLOCKED: 0, FAILED: 0, ...overrides.byStatus };
  return {
    pending: byStatus.NEW + byStatus.SUGGESTED + byStatus.FAILED,
    lastSyncAt: null,
    profilesWithoutPermission: [],
    ...overrides,
    byStatus,
  };
}

/** GET /comments/settings — por padrão, coleta e sugestão automática ligadas. */
export function commentSettingsFixture(overrides: Partial<CommentSettings> = {}): CommentSettings {
  return { enabled: true, autoSuggest: true, tone: '', blocklist: [], updatedAt: null, ...overrides };
}

/** GET /public/legal — dados das páginas públicas. */
export function legalFixture(overrides: Partial<LegalInfoResponse> = {}): LegalInfoResponse {
  return {
    appName: 'Octopus',
    companyName: 'Estúdio Exemplo',
    contactEmail: 'privacidade@exemplo.com.br',
    appUrl: 'https://octopus.exemplo.com.br',
    ...overrides,
  };
}
