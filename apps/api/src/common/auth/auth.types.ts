import type { Role } from '@octopus/shared';

/**
 * Contexto de autenticação que o SessionGuard coloca em `request.auth` em toda rota não pública.
 * Pertence à coordenação (é a costura entre os módulos): relate se faltar algo; não altere.
 */
export interface AuthUser {
  id: string;
  role: Role;
  name: string;
  email: string;
  /** Área de trabalho do próprio usuário. */
  workspaceId: string;
  mustChangePassword: boolean;
}

export interface AuthSession {
  id: string;
  /** Limite absoluto da sessão. */
  expiresAt: Date;
}

export interface AuthWorkspace {
  id: string;
  name: string;
}

export interface AuthContext {
  user: AuthUser;
  session: AuthSession;
  /**
   * Área de trabalho EFETIVA da requisição: a do usuário ou, para ADMIN, a indicada no cabeçalho
   * WORKSPACE_HEADER. Toda consulta de dados de negócio filtra por `workspace.id`.
   */
  workspace: AuthWorkspace;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
