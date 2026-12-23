import { Injectable } from '@nestjs/common';
import {
  NETWORKS,
  type Profile as ProfileDto,
  type ProfileListQuery,
  type ProfileListResponse,
  type UpdateProfileRequest,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import { profileViewSelect, sortProfiles, toProfileDto } from './connection-view.js';

/** Perfis da área ativa: a lista plana para escolher destinos e a chave liga/desliga de cada um. */
@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: ConnectionStateService,
  ) {}

  /**
   * `onlyAvailable` (padrão): só os perfis que podem receber publicação agora — conectados, ligados, ativos e com
   * a conexão ativa. Com `false` entram também os desligados, os expirados e os desconectados (histórico).
   */
  async list(query: ProfileListQuery, workspaceId: string): Promise<ProfileListResponse> {
    const where: Prisma.ProfileWhereInput = {
      workspaceId,
      ...(query.network ? { network: query.network } : {}),
      ...(query.blockId ? { blockId: query.blockId } : {}),
      ...(query.onlyAvailable
        ? { enabled: true, status: 'ACTIVE', socialAccount: { is: { status: 'ACTIVE' } } }
        : {}),
    };
    const rows = await this.prisma.profile.findMany({ where, select: profileViewSelect });
    const sorted = sortProfiles(rows).sort(
      (a, b) => NETWORKS.indexOf(a.network) - NETWORKS.indexOf(b.network),
    );
    return { items: sorted.map(toProfileDto) };
  }

  /** Liga/desliga o perfil na seleção de destinos. Não mexe na conexão nem nos tokens. */
  async update(
    id: string,
    input: UpdateProfileRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<ProfileDto> {
    const workspaceId = auth.workspace.id;
    const before = await this.prisma.profile.findFirst({
      where: { id, workspaceId },
      select: profileViewSelect,
    });
    if (!before) throw new AppException('NOT_FOUND', 404, 'Perfil não encontrado.');
    if (before.enabled === input.enabled) return toProfileDto(before);

    await this.prisma.$transaction(async (tx) => {
      await tx.profile.updateMany({ where: { id, workspaceId }, data: { enabled: input.enabled } });
      await this.audit.record(
        {
          action: input.enabled ? 'profile.enabled' : 'profile.disabled',
          auth,
          entity: 'profile',
          entityId: id,
          meta: { network: before.network, blockId: before.blockId, name: before.name },
          request,
        },
        tx,
      );
    });
    await this.state.notify(workspaceId, before.blockId, before.network);
    return toProfileDto({ ...before, enabled: input.enabled });
  }
}
