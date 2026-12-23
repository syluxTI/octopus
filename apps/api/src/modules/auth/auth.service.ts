import { Injectable } from '@nestjs/common';
import type { LoginRequest, SessionResponse } from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext, AuthWorkspace } from '../../common/auth/auth.types.js';
import { KeyedMutex } from '../../common/crypto/keyed-mutex.js';
import { deriveKey, hmacHex } from '../../common/crypto/tokens.js';
import { getClientInfo } from '../../common/http/client-info.js';
import { readSessionCookie } from '../../common/http/cookies.js';
import { AppConfig } from '../../config/app-config.js';
import { PasswordService } from '../../infra/password/password.service.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { toSessionUser, type UserView, userViewSelect } from '../users/user-view.js';
import { SessionService } from './session.service.js';

const GENERIC_LOGIN_ERROR = 'E-mail ou senha incorretos.';
const LOCKED_MESSAGE = 'Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.';

/** Ações de auditoria do login. Só LOGIN_FAILED conta para o bloqueio temporário. */
export const AUDIT_LOGIN = 'auth.login';
export const AUDIT_LOGIN_FAILED = 'auth.login_failed';
export const AUDIT_LOGIN_LOCKED = 'auth.login_locked';
export const AUDIT_LOGIN_DENIED = 'auth.login_denied';
export const AUDIT_LOGOUT = 'auth.logout';
/** `entity` dos registros de tentativa: o `entityId` é o HASH do e-mail digitado (nunca o e-mail). */
export const LOGIN_ATTEMPT_ENTITY = 'login_email';

export interface LoginResult {
  response: SessionResponse;
  /** Token opaco para o cookie (nunca vai no corpo da resposta). */
  token: string;
  expiresAt: Date;
}

interface LockState {
  locked: boolean;
  retryAfterSeconds: number;
  /** Falhas dentro da janela atual (para informar quantas tentativas restam). */
  failuresInWindow: number;
}

@Injectable()
export class AuthService {
  private readonly emailKey: Buffer;
  /** Tentativas com o MESMO e-mail rodam uma por vez: paralelismo não rende palpites além do limite. */
  private readonly attempts = new KeyedMutex();

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {
    this.emailKey = deriveKey(config.env.APP_SECRET, 'login-email');
  }

  /** Identificador estável de um e-mail para a auditoria de tentativas: HMAC com chave do servidor (não reversível). */
  emailHash(email: string): string {
    return hmacHex(this.emailKey, email.trim().toLowerCase());
  }

  /**
   * Login por e-mail + senha.
   *  - Falha sempre igual (INVALID_CREDENTIALS), exista ou não o e-mail, e com o mesmo custo de tempo.
   *  - Após LOGIN_MAX_FAILURES falhas em LOGIN_WINDOW_MINUTES o e-mail fica travado por LOGIN_BLOCK_MINUTES
   *    (ACCOUNT_LOCKED), também exista ou não. As falhas são contadas na auditoria, pelo hash do e-mail.
   *  - Só quem acerta a senha descobre que a conta está bloqueada ou que a área foi desativada.
   *  - Cada login cria uma sessão nova; a sessão do cookie apresentado (se houver) deixa de valer.
   */
  login(input: LoginRequest, request: Request): Promise<LoginResult> {
    const hash = this.emailHash(input.email);
    return this.attempts.run(hash, () => this.attempt(input, hash, request));
  }

  private async attempt(input: LoginRequest, emailHash: string, request: Request): Promise<LoginResult> {
    const client = getClientInfo(request);
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        ...userViewSelect,
        passwordHash: true,
        workspace: { select: { id: true, name: true, active: true } },
      },
    });
    const attemptAudit = {
      entity: LOGIN_ATTEMPT_ENTITY,
      entityId: emailHash,
      userId: user?.id ?? null,
      workspaceId: user?.workspace.id ?? null,
      ip: client.ip,
      occurredAt: now,
    };

    const lock = await this.lockState(emailHash, user?.lastLoginAt ?? null, now);
    if (lock.locked) {
      await this.audit.record({ ...attemptAudit, action: AUDIT_LOGIN_LOCKED });
      throw new AppException('ACCOUNT_LOCKED', 429, LOCKED_MESSAGE, {
        retryAfterSeconds: lock.retryAfterSeconds,
      });
    }

    const passwordOk = await this.passwords.verifyOrPhantom(user?.passwordHash, input.password);
    if (!user || !passwordOk) {
      await this.audit.record({ ...attemptAudit, action: AUDIT_LOGIN_FAILED });
      const attemptsRemaining = Math.max(0, this.config.env.LOGIN_MAX_FAILURES - (lock.failuresInWindow + 1));
      throw new AppException('INVALID_CREDENTIALS', 401, GENERIC_LOGIN_ERROR, {
        meta: { attemptsRemaining },
      });
    }

    if (user.status === 'BLOCKED') {
      await this.audit.record({
        ...attemptAudit,
        action: AUDIT_LOGIN_DENIED,
        entity: 'user',
        entityId: user.id,
        meta: { reason: 'account_blocked' },
      });
      throw new AppException('ACCOUNT_BLOCKED', 403, 'Seu acesso está bloqueado. Fale com o administrador.');
    }
    if (!user.workspace.active) {
      await this.audit.record({
        ...attemptAudit,
        action: AUDIT_LOGIN_DENIED,
        entity: 'user',
        entityId: user.id,
        meta: { reason: 'workspace_inactive' },
      });
      throw new AppException(
        'WORKSPACE_INACTIVE',
        403,
        'Sua área de trabalho está desativada. Fale com o administrador.',
      );
    }

    const rehash = this.passwords.needsRehash(user.passwordHash)
      ? await this.passwords.hash(input.password)
      : null;
    const presented = readSessionCookie(this.config, request);
    const created = await this.prisma.$transaction(async (tx) => {
      if (presented) await this.sessions.revokeByToken(presented, tx);
      const result = await this.sessions.create({ userId: user.id, client }, tx);
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now, ...(rehash ? { passwordHash: rehash } : {}) },
      });
      await this.audit.record(
        {
          action: AUDIT_LOGIN,
          userId: user.id,
          workspaceId: user.workspace.id,
          entity: 'user',
          entityId: user.id,
          meta: { sessionId: result.session.id },
          ip: client.ip,
          occurredAt: now,
        },
        tx,
      );
      return result;
    });

    const response = this.buildSessionResponse(user, created.session, user.workspace);
    return { response, token: created.token, expiresAt: created.session.expiresAt };
  }

  /**
   * Situação do bloqueio temporário de um e-mail. Travado quando as LOGIN_MAX_FAILURES falhas mais recentes
   * cabem em LOGIN_WINDOW_MINUTES e a última tem menos de LOGIN_BLOCK_MINUTES. Falhas anteriores ao último
   * login bem-sucedido (`resetAt`) não contam. Tentativas feitas durante o bloqueio não o prolongam.
   */
  private async lockState(emailHash: string, resetAt: Date | null, now: Date): Promise<LockState> {
    const { env } = this.config;
    const max = env.LOGIN_MAX_FAILURES;
    const windowMs = env.LOGIN_WINDOW_MINUTES * 60_000;
    const blockMs = env.LOGIN_BLOCK_MINUTES * 60_000;
    const since = new Date(Math.max(now.getTime() - (windowMs + blockMs), resetAt?.getTime() ?? 0));
    const recent = await this.prisma.auditLog.findMany({
      where: { action: AUDIT_LOGIN_FAILED, entityId: emailHash, createdAt: { gt: since } },
      orderBy: { createdAt: 'desc' },
      take: max,
      select: { createdAt: true },
    });
    const newest = recent[0]?.createdAt.getTime();
    const oldest = recent[max - 1]?.createdAt.getTime();
    if (newest !== undefined && oldest !== undefined && newest - oldest <= windowMs) {
      const until = newest + blockMs;
      if (now.getTime() < until) {
        return {
          locked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((until - now.getTime()) / 1000)),
          failuresInWindow: max,
        };
      }
    }
    const windowStart = now.getTime() - windowMs;
    return {
      locked: false,
      retryAfterSeconds: 0,
      failuresInWindow: recent.filter((row) => row.createdAt.getTime() > windowStart).length,
    };
  }

  /** Corpo de SessionResponse para uma sessão já autenticada (GET /auth/session). */
  async currentSession(auth: AuthContext): Promise<SessionResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.user.id },
      select: userViewSelect,
    });
    return this.buildSessionResponse(user, auth.session, auth.workspace);
  }

  async logout(auth: AuthContext, request: Request): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revoke(auth.session.id, tx);
      await this.audit.record(
        {
          action: AUDIT_LOGOUT,
          auth,
          workspaceId: auth.user.workspaceId,
          entity: 'user',
          entityId: auth.user.id,
          meta: { sessionId: auth.session.id },
          request,
        },
        tx,
      );
    });
  }

  /** Monta o SessionResponse (também usado pela troca de senha). */
  buildSessionResponse(
    user: UserView,
    session: { id: string; expiresAt: Date },
    activeWorkspace: AuthWorkspace,
  ): SessionResponse {
    return {
      user: toSessionUser(user),
      activeWorkspace: { id: activeWorkspace.id, name: activeWorkspace.name },
      csrfToken: this.sessions.csrfTokenFor(session.id),
      expiresAt: session.expiresAt.toISOString(),
    };
  }
}
