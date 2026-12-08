import { Injectable } from '@nestjs/common';
import type { ClientInfo } from '../../common/http/client-info.js';
import { deriveKey, hmacBase64Url, randomToken, sha256Hex } from '../../common/crypto/tokens.js';
import { AppConfig } from '../../config/app-config.js';
import type { Role, Session, UserStatus } from '../../generated/prisma/client.js';
import { type DbClient, PrismaService } from '../../infra/prisma/prisma.service.js';

/** Renovação da atividade no máximo 1x por minuto (evita uma escrita a cada requisição). */
export const SESSION_TOUCH_INTERVAL_MS = 60_000;

const HOUR_MS = 3_600_000;

export interface CreatedSession {
  /** Token opaco entregue ao navegador no cookie. Só o hash (SHA-256) vai para o banco. */
  token: string;
  session: Session;
}

/** Sessão encontrada pelo token do cookie, com o dono e a área dele (sem a foto: nunca carregue os bytes aqui). */
export interface SessionWithUser {
  id: string;
  expiresAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
  user: {
    id: string;
    role: Role;
    status: UserStatus;
    name: string;
    email: string;
    workspaceId: string;
    mustChangePassword: boolean;
    workspace: { id: string; name: string; active: boolean };
  };
}

@Injectable()
export class SessionService {
  private readonly csrfKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {
    this.csrfKey = deriveKey(config.env.APP_SECRET, 'csrf');
  }

  /** Prazos configurados: inatividade (a partir de lastSeenAt) e limite absoluto (expiresAt). */
  ttl(): { idleMs: number; absoluteMs: number } {
    const { env } = this.config;
    return { idleMs: env.SESSION_IDLE_HOURS * HOUR_MS, absoluteMs: env.SESSION_ABSOLUTE_HOURS * HOUR_MS };
  }

  /** Cria uma sessão NOVA (nunca reaproveita token: previne fixação de sessão). Aceita cliente de transação. */
  async create(
    input: { userId: string; client?: ClientInfo },
    tx: DbClient = this.prisma,
  ): Promise<CreatedSession> {
    const token = randomToken(32);
    const now = Date.now();
    const session = await tx.session.create({
      data: {
        userId: input.userId,
        tokenHash: sha256Hex(token),
        lastSeenAt: new Date(now),
        expiresAt: new Date(now + this.ttl().absoluteMs),
        ip: input.client?.ip ?? null,
        userAgent: input.client?.userAgent ?? null,
      },
    });
    return { token, session };
  }

  /** Sessão pelo token do cookie (qualquer situação: quem chama decide se ainda vale com `isAlive`). */
  findByToken(token: string): Promise<SessionWithUser | null> {
    return this.prisma.session.findUnique({
      where: { tokenHash: sha256Hex(token) },
      select: {
        id: true,
        expiresAt: true,
        lastSeenAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            role: true,
            status: true,
            name: true,
            email: true,
            workspaceId: true,
            mustChangePassword: true,
            workspace: { select: { id: true, name: true, active: true } },
          },
        },
      },
    });
  }

  /** Não revogada, dentro do limite absoluto e sem passar do tempo de inatividade. */
  isAlive(
    session: Pick<SessionWithUser, 'expiresAt' | 'lastSeenAt' | 'revokedAt'>,
    now: Date = new Date(),
  ): boolean {
    if (session.revokedAt) return false;
    if (session.expiresAt.getTime() <= now.getTime()) return false;
    return session.lastSeenAt.getTime() + this.ttl().idleMs > now.getTime();
  }

  /** Marca atividade (renovação deslizante da inatividade), no máximo 1x por minuto. */
  async touch(session: Pick<SessionWithUser, 'id' | 'lastSeenAt'>, now: Date = new Date()): Promise<void> {
    if (now.getTime() - session.lastSeenAt.getTime() < SESSION_TOUCH_INTERVAL_MS) return;
    await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { lastSeenAt: now },
    });
  }

  async revoke(sessionId: string, tx: DbClient = this.prisma): Promise<void> {
    await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoga a sessão do token informado, se existir (rotação no login: o cookie antigo deixa de valer). */
  async revokeByToken(token: string, tx: DbClient = this.prisma): Promise<void> {
    await tx.session.updateMany({
      where: { tokenHash: sha256Hex(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Encerra as sessões ativas do usuário (exceto, opcionalmente, uma). Devolve quantas encerrou. */
  async revokeAllForUser(
    userId: string,
    exceptSessionId?: string,
    tx: DbClient = this.prisma,
  ): Promise<number> {
    const result = await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  /** Encerra as sessões de todos os usuários de uma área (área desativada). Devolve quantas encerrou. */
  async revokeAllForWorkspace(workspaceId: string, tx: DbClient = this.prisma): Promise<number> {
    const result = await tx.session.updateMany({
      where: { revokedAt: null, user: { workspaceId } },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  /** Token CSRF da sessão: HMAC do id da sessão com chave derivada de APP_SECRET (nada a guardar no banco). */
  csrfTokenFor(sessionId: string): string {
    return hmacBase64Url(this.csrfKey, sessionId);
  }
}
