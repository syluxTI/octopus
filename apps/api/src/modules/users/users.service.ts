import { Injectable } from '@nestjs/common';
import {
  buildPaginated,
  type CreateUserRequest,
  type ResetUserPasswordRequest,
  type UpdateUserRequest,
  type User as UserDto,
  type UserListQuery,
  type UserListResponse,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PasswordService } from '../../infra/password/password.service.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';
import { toUserDto, type UserView, userViewSelect } from './user-view.js';

const EMAIL_IN_USE_MESSAGE = 'Este e-mail já está em uso.';
const LAST_ADMIN_MESSAGE = 'Este é o último administrador ativo: o sistema precisa de pelo menos um.';
const WORKSPACE_INACTIVE_MESSAGE =
  'Esta área de trabalho está desativada. Reative a área ou escolha outra para o usuário.';

/** Usuários — só ADMIN, em todas as áreas. Regras no cabeçalho de packages/shared/src/contracts/users.ts. */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(query: UserListQuery): Promise<UserListResponse> {
    const where: Prisma.UserWhereInput = {
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      ...(query.role ? { role: query.role } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: userViewSelect,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return buildPaginated(rows.map(toUserDto), total, query.page, query.pageSize);
  }

  async get(id: string): Promise<UserDto> {
    return toUserDto(await this.find(id));
  }

  /** Cria o usuário com a senha inicial definida pelo Admin; ele é obrigado a trocá-la no primeiro acesso. */
  async create(input: CreateUserRequest, auth: AuthContext, request: Request): Promise<UserDto> {
    this.passwords.validatePolicy(input.initialPassword, { email: input.email, name: input.name });
    await this.assertEmailFree(input.email);
    await this.assertWorkspaceUsable(input.workspaceId);
    const passwordHash = await this.passwords.hash(input.initialPassword);
    const created = await this.emailGuard(() =>
      this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            name: input.name,
            email: input.email,
            role: input.role,
            workspaceId: input.workspaceId,
            passwordHash,
            mustChangePassword: true,
          },
          select: userViewSelect,
        });
        await this.audit.record(
          {
            action: 'user.created',
            auth,
            workspaceId: user.workspace.id,
            entity: 'user',
            entityId: user.id,
            meta: { role: user.role },
            request,
          },
          tx,
        );
        return user;
      }),
    );
    return toUserDto(created);
  }

  /** Nome, e-mail, perfil e área. Ninguém tira o próprio perfil de ADMIN nem rebaixa o último ADMIN ativo. */
  async update(id: string, input: UpdateUserRequest, auth: AuthContext, request: Request): Promise<UserDto> {
    const before = await this.find(id);
    const changes: Prisma.UserUncheckedUpdateInput = {};
    const meta: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== before.name) changes.name = input.name;
    if (input.email !== undefined && input.email !== before.email) {
      await this.assertEmailFree(input.email, id);
      changes.email = input.email;
    }
    if (input.role !== undefined && input.role !== before.role) {
      if (id === auth.user.id) {
        throw new AppException(
          'SELF_ACTION_FORBIDDEN',
          409,
          'Você não pode tirar o seu próprio perfil de administrador.',
        );
      }
      changes.role = input.role;
      meta['role'] = { from: before.role, to: input.role };
    }
    // Só a TROCA de área é conferida: quem já está em uma área desativada continua podendo ter os outros campos
    // editados (inclusive reenviando a mesma área).
    if (input.workspaceId !== undefined && input.workspaceId !== before.workspace.id) {
      await this.assertWorkspaceUsable(input.workspaceId);
      changes.workspaceId = input.workspaceId;
      meta['workspace'] = { from: before.workspace.id, to: input.workspaceId };
    }
    const fields = Object.keys(changes);
    if (fields.length === 0) return toUserDto(before);

    const demotingAdmin = changes.role !== undefined && before.role === 'ADMIN';
    const updated = await this.emailGuard(() =>
      this.prisma.$transaction(async (tx) => {
        if (demotingAdmin) await this.assertAnotherActiveAdmin(tx, id);
        const user = await tx.user.update({ where: { id }, data: changes, select: userViewSelect });
        await this.audit.record(
          {
            action: 'user.updated',
            auth,
            workspaceId: user.workspace.id,
            entity: 'user',
            entityId: id,
            meta: { fields, ...meta },
            request,
          },
          tx,
        );
        return user;
      }),
    );
    return toUserDto(updated);
  }

  /** Bloqueia o acesso e derruba as sessões na hora. */
  async block(id: string, auth: AuthContext, request?: Request): Promise<UserDto> {
    if (id === auth.user.id) {
      throw new AppException('SELF_ACTION_FORBIDDEN', 409, 'Você não pode bloquear a si mesmo.');
    }
    const before = await this.find(id);
    const updated = await this.prisma.$transaction(async (tx) => {
      if (before.role === 'ADMIN') await this.assertAnotherActiveAdmin(tx, id);
      const user = await tx.user.update({
        where: { id },
        data: { status: 'BLOCKED' },
        select: userViewSelect,
      });
      const revokedSessions = await this.sessions.revokeAllForUser(id, undefined, tx);
      if (before.status !== 'BLOCKED' || revokedSessions > 0) {
        await this.audit.record(
          {
            action: 'user.blocked',
            auth,
            workspaceId: user.workspace.id,
            entity: 'user',
            entityId: id,
            meta: { revokedSessions },
            ...(request ? { request } : {}),
          },
          tx,
        );
      }
      return user;
    });
    return toUserDto(updated);
  }

  async unblock(id: string, auth: AuthContext, request: Request): Promise<UserDto> {
    const before = await this.find(id);
    if (before.status === 'ACTIVE') return toUserDto(before);
    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { status: 'ACTIVE' },
        select: userViewSelect,
      });
      await this.audit.record(
        {
          action: 'user.unblocked',
          auth,
          workspaceId: user.workspace.id,
          entity: 'user',
          entityId: id,
          request,
        },
        tx,
      );
      return user;
    });
    return toUserDto(updated);
  }

  /**
   * Nova senha inicial definida pelo Admin: o usuário troca no próximo acesso e as sessões dele caem.
   * A própria senha se troca em "Minha conta" (que confere a senha atual), não por aqui.
   */
  async resetPassword(
    id: string,
    input: ResetUserPasswordRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<UserDto> {
    if (id === auth.user.id) {
      throw new AppException(
        'SELF_ACTION_FORBIDDEN',
        409,
        'Para trocar a sua própria senha, use "Minha conta".',
      );
    }
    const before = await this.find(id);
    this.passwords.validatePolicy(input.initialPassword, { email: before.email, name: before.name });
    const passwordHash = await this.passwords.hash(input.initialPassword);
    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { passwordHash, mustChangePassword: true },
        select: userViewSelect,
      });
      const revokedSessions = await this.sessions.revokeAllForUser(id, undefined, tx);
      await this.audit.record(
        {
          action: 'user.password_reset',
          auth,
          workspaceId: user.workspace.id,
          entity: 'user',
          entityId: id,
          meta: { revokedSessions },
          request,
        },
        tx,
      );
      return user;
    });
    return toUserDto(updated);
  }

  private async find(id: string): Promise<UserView> {
    const user = await this.prisma.user.findUnique({ where: { id }, select: userViewSelect });
    if (!user) throw new AppException('NOT_FOUND', 404, 'Usuário não encontrado.');
    return user;
  }

  private async assertEmailFree(email: string, exceptUserId?: string): Promise<void> {
    const taken = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (taken && taken.id !== exceptUserId) throw new AppException('EMAIL_IN_USE', 409, EMAIL_IN_USE_MESSAGE);
  }

  /**
   * A área de destino precisa existir e estar ATIVA. Em área desativada ninguém entra (o guard de sessão responde
   * WORKSPACE_INACTIVE a tudo): um usuário colocado lá ficaria sem acesso, e o único ADMIN que se movesse para uma
   * deixaria o sistema sem administrador.
   */
  private async assertWorkspaceUsable(workspaceId: string): Promise<void> {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, active: true },
    });
    if (!workspace) {
      throw new AppException('VALIDATION_ERROR', 422, 'Área de trabalho não encontrada.', {
        details: [{ path: 'workspaceId', message: 'Área de trabalho não encontrada' }],
      });
    }
    if (!workspace.active) {
      throw new AppException('WORKSPACE_INACTIVE', 409, WORKSPACE_INACTIVE_MESSAGE, {
        details: [{ path: 'workspaceId', message: 'Esta área de trabalho está desativada' }],
      });
    }
  }

  /**
   * LAST_ADMIN: precisa sobrar outro ADMIN ativo além de `userId`. Trava as linhas dos administradores ativos
   * (FOR UPDATE) para que duas operações simultâneas não derrubem, juntas, os dois últimos.
   */
  private async assertAnotherActiveAdmin(tx: TxClient, userId: string): Promise<void> {
    const admins = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE' ORDER BY id FOR UPDATE`;
    if (!admins.some((admin) => admin.id !== userId)) {
      throw new AppException('LAST_ADMIN', 409, LAST_ADMIN_MESSAGE);
    }
  }

  /** A conferência prévia do e-mail não cobre duas requisições simultâneas: o índice único decide. */
  private async emailGuard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppException('EMAIL_IN_USE', 409, EMAIL_IN_USE_MESSAGE);
      throw error;
    }
  }
}
