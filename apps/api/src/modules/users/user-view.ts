import type { MyAccount, SessionUser, User as UserDto } from '@octopus/shared';
import { GLOBAL_PREFIX } from '../../app.setup.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * Colunas de usuário que podem ser lidas para montar respostas. NUNCA inclui `photo` (bytes) nem `passwordHash`:
 * use sempre este `select` em vez de carregar o registro inteiro.
 */
export const userViewSelect = {
  id: true,
  role: true,
  status: true,
  name: true,
  email: true,
  mustChangePassword: true,
  photoUpdatedAt: true,
  lastLoginAt: true,
  createdAt: true,
  workspace: { select: { id: true, name: true } },
} as const satisfies Prisma.UserSelect;

export type UserView = Prisma.UserGetPayload<{ select: typeof userViewSelect }>;

/** "/api/v1/users/<id>/photo?v=<carimbo>" ou null. O carimbo muda a cada troca de foto (quebra o cache). */
export function userPhotoUrl(user: { id: string; photoUpdatedAt: Date | null }): string | null {
  if (!user.photoUpdatedAt) return null;
  return `/${GLOBAL_PREFIX}/users/${user.id}/photo?v=${user.photoUpdatedAt.getTime().toString(36)}`;
}

export function toUserDto(user: UserView): UserDto {
  return {
    id: user.id,
    role: user.role,
    status: user.status,
    name: user.name,
    email: user.email,
    photoUrl: userPhotoUrl(user),
    mustChangePassword: user.mustChangePassword,
    workspace: { id: user.workspace.id, name: user.workspace.name },
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
  };
}

export function toMyAccount(user: UserView): MyAccount {
  return {
    id: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    photoUrl: userPhotoUrl(user),
    workspace: { id: user.workspace.id, name: user.workspace.name },
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
  };
}

export function toSessionUser(user: UserView): SessionUser {
  return {
    id: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    photoUrl: userPhotoUrl(user),
    mustChangePassword: user.mustChangePassword,
    workspace: { id: user.workspace.id, name: user.workspace.name },
  };
}
