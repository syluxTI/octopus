import { Injectable } from '@nestjs/common';
import {
  type ChangePasswordRequest,
  type MyAccount,
  PHOTO_MAX_BYTES,
  type SessionResponse,
  type UpdateMyAccountRequest,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { clearSessionCookie } from '../../common/http/cookies.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import { AppConfig } from '../../config/app-config.js';
import { PasswordService } from '../../infra/password/password.service.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RateCounterService } from '../../infra/redis/rate-counter.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { SessionService } from '../auth/session.service.js';
import { toMyAccount, userViewSelect } from '../users/user-view.js';
import { PHOTO_TOO_LARGE_MESSAGE, PHOTO_TYPE_MESSAGE, sniffPhotoMime } from './photo.js';

export const EMAIL_IN_USE_MESSAGE = 'Este e-mail já está em uso.';
const CURRENT_PASSWORD_MESSAGE = 'A senha atual não confere.';
const CURRENT_PASSWORD_LOCKED_MESSAGE =
  'Muitas tentativas com a senha atual incorreta. Por segurança, esta sessão foi encerrada: entre novamente.';
const CURRENT_PASSWORD_WAIT_MESSAGE =
  'Muitas tentativas com a senha atual incorreta. Aguarde alguns minutos e tente de novo.';

/**
 * Limite de tentativas da senha atual (troca de senha e de e-mail), por USUÁRIO — vale para todas as sessões dele:
 * no máximo `maxAttempts` senhas erradas a cada `windowSeconds` (janela deslizante no Redis). Os testes ajustam.
 */
export const CURRENT_PASSWORD_GUARD = {
  maxAttempts: 5,
  windowSeconds: 15 * 60,
};

/** Minha conta (RF-26, RF-27) — contrato em packages/shared/src/contracts/me.ts. */
@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly rate: RateCounterService,
    private readonly config: AppConfig,
  ) {}

  async get(auth: AuthContext): Promise<MyAccount> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.user.id },
      select: userViewSelect,
    });
    return toMyAccount(user);
  }

  /** Nome e/ou e-mail. Trocar o e-mail exige a senha atual. */
  async update(auth: AuthContext, input: UpdateMyAccountRequest, request: Request): Promise<MyAccount> {
    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.user.id },
      select: { name: true, email: true, passwordHash: true },
    });
    const nameChanged = input.name !== undefined && input.name !== current.name;
    const emailChanged = input.email !== undefined && input.email !== current.email;
    if (emailChanged) {
      if (!input.currentPassword) {
        throw new AppException('VALIDATION_ERROR', 422, 'Informe a senha atual para trocar o e-mail.', {
          details: [{ path: 'currentPassword', message: 'Informe a senha atual para trocar o e-mail' }],
        });
      }
      await this.assertCurrentPassword(auth, current.passwordHash, input.currentPassword, request);
      const taken = await this.prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true },
      });
      if (taken && taken.id !== auth.user.id)
        throw new AppException('EMAIL_IN_USE', 409, EMAIL_IN_USE_MESSAGE);
    }
    if (!nameChanged && !emailChanged) return this.get(auth);

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id: auth.user.id },
          data: {
            ...(nameChanged ? { name: input.name } : {}),
            ...(emailChanged ? { email: input.email } : {}),
          },
          select: userViewSelect,
        });
        await this.audit.record(
          {
            action: 'me.updated',
            auth,
            entity: 'user',
            entityId: auth.user.id,
            meta: { fields: [...(nameChanged ? ['name'] : []), ...(emailChanged ? ['email'] : [])] },
            request,
          },
          tx,
        );
        return user;
      });
      return toMyAccount(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppException('EMAIL_IN_USE', 409, EMAIL_IN_USE_MESSAGE);
      throw error;
    }
  }

  /** Foto de perfil: o tipo vem do conteúdo (assinatura), não do que o navegador declarou. */
  async setPhoto(auth: AuthContext, bytes: Buffer, request: Request): Promise<MyAccount> {
    if (bytes.length > PHOTO_MAX_BYTES)
      throw new AppException('FILE_TOO_LARGE', 413, PHOTO_TOO_LARGE_MESSAGE);
    const mime = sniffPhotoMime(bytes);
    if (!mime) throw new AppException('FILE_TYPE_NOT_ALLOWED', 415, PHOTO_TYPE_MESSAGE);
    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: auth.user.id },
        data: { photo: new Uint8Array(bytes), photoMime: mime, photoUpdatedAt: new Date() },
        select: userViewSelect,
      });
      await this.audit.record(
        {
          action: 'me.photo_updated',
          auth,
          entity: 'user',
          entityId: auth.user.id,
          meta: { mime, bytes: bytes.length },
          request,
        },
        tx,
      );
      return user;
    });
    return toMyAccount(updated);
  }

  async removePhoto(auth: AuthContext, request: Request): Promise<MyAccount> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUniqueOrThrow({
        where: { id: auth.user.id },
        select: { photoUpdatedAt: true },
      });
      const user = await tx.user.update({
        where: { id: auth.user.id },
        data: { photo: null, photoMime: null, photoUpdatedAt: null },
        select: userViewSelect,
      });
      if (before.photoUpdatedAt) {
        await this.audit.record(
          { action: 'me.photo_removed', auth, entity: 'user', entityId: auth.user.id, request },
          tx,
        );
      }
      return user;
    });
    return toMyAccount(updated);
  }

  /**
   * Troca a própria senha: confere a atual, aplica a política, derruba as OUTRAS sessões e devolve a sessão
   * atual já com mustChangePassword = false.
   */
  async changePassword(
    auth: AuthContext,
    input: ChangePasswordRequest,
    request: Request,
  ): Promise<SessionResponse> {
    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.user.id },
      select: { name: true, email: true, passwordHash: true },
    });
    await this.assertCurrentPassword(auth, current.passwordHash, input.currentPassword, request);
    if (input.newPassword === input.currentPassword) {
      throw new AppException('WEAK_PASSWORD', 422, 'A nova senha precisa ser diferente da atual.');
    }
    this.passwords.validatePolicy(input.newPassword, { email: current.email, name: current.name });
    const passwordHash = await this.passwords.hash(input.newPassword);

    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: auth.user.id },
        data: { passwordHash, mustChangePassword: false },
        select: userViewSelect,
      });
      const revokedSessions = await this.sessions.revokeAllForUser(auth.user.id, auth.session.id, tx);
      await this.audit.record(
        {
          action: 'me.password_changed',
          auth,
          entity: 'user',
          entityId: auth.user.id,
          meta: { revokedSessions, wasRequired: auth.user.mustChangePassword },
          request,
        },
        tx,
      );
      return user;
    });
    return this.auth.buildSessionResponse(updated, auth.session, auth.workspace);
  }

  /**
   * Confere a senha atual com limite de tentativas (CURRENT_PASSWORD_GUARD). Quem pega uma sessão aberta não pode
   * usar estas rotas para descobrir a senha por tentativa e erro.
   *
   * A tentativa é contada ANTES de conferir a senha: requisições disparadas em paralelo não rendem palpites além
   * do limite. Acerto zera o contador. Na senha errada que esgota o limite, a sessão atual é revogada (o mesmo
   * mecanismo do logout), o fato vai para a auditoria e a resposta é a de sessão encerrada (401). Enquanto o
   * limite estiver esgotado, nenhuma senha é conferida para este usuário (429), em qualquer sessão dele.
   */
  private async assertCurrentPassword(
    auth: AuthContext,
    passwordHash: string,
    candidate: string,
    request: Request,
  ): Promise<void> {
    const { maxAttempts, windowSeconds } = CURRENT_PASSWORD_GUARD;
    const key = `me-current-password:${auth.user.id}`;
    const attempt = await this.rate.hit(key, maxAttempts, windowSeconds);
    if (!attempt.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((attempt.resetAt.getTime() - Date.now()) / 1000));
      throw new AppException('RATE_LIMITED', 429, CURRENT_PASSWORD_WAIT_MESSAGE, { retryAfterSeconds });
    }
    if (await this.passwords.verify(passwordHash, candidate)) {
      await this.rate.reset(key);
      return;
    }
    await this.audit.record({
      action: 'me.password_check_failed',
      auth,
      entity: 'user',
      entityId: auth.user.id,
      request,
    });
    if (attempt.remaining > 0) {
      throw new AppException('CURRENT_PASSWORD_INVALID', 400, CURRENT_PASSWORD_MESSAGE);
    }
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revoke(auth.session.id, tx);
      await this.audit.record(
        {
          action: 'me.password_check_locked',
          auth,
          workspaceId: auth.user.workspaceId,
          entity: 'user',
          entityId: auth.user.id,
          meta: { sessionId: auth.session.id, attempts: maxAttempts, windowSeconds },
          request,
        },
        tx,
      );
    });
    if (request.res) clearSessionCookie(this.config, request.res);
    throw new AppException('UNAUTHENTICATED', 401, CURRENT_PASSWORD_LOCKED_MESSAGE);
  }

  /**
   * Etiqueta (ETag) da foto de um usuário, sem carregar os bytes. CLIENT só enxerga fotos da própria área; para
   * ele, usuário de outra área é indistinguível de usuário inexistente ou sem foto (404).
   */
  async photoEtag(auth: AuthContext, userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { workspaceId: true, photoUpdatedAt: true },
    });
    const visible = user && (auth.user.role === 'ADMIN' || user.workspaceId === auth.user.workspaceId);
    if (!user || !visible || !user.photoUpdatedAt) throw photoNotFound();
    return `"${userId}-${user.photoUpdatedAt.getTime().toString(36)}"`;
  }

  /** Bytes da foto (chame `photoEtag` antes: é ele que confere a permissão). */
  async photoBytes(userId: string): Promise<{ bytes: Buffer; mime: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { photo: true, photoMime: true },
    });
    if (!user?.photo || !user.photoMime) throw photoNotFound();
    return { bytes: Buffer.from(user.photo), mime: user.photoMime };
  }
}

function photoNotFound(): AppException {
  return new AppException('NOT_FOUND', 404, 'Foto não encontrada.');
}
