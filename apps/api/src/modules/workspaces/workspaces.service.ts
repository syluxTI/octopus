import { Injectable } from '@nestjs/common';
import type {
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  Workspace as WorkspaceDto,
  WorkspaceListResponse,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';

const workspaceSelect = {
  id: true,
  name: true,
  active: true,
  createdAt: true,
  _count: { select: { users: true, blocks: true } },
} as const satisfies Prisma.WorkspaceSelect;

const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

type WorkspaceRow = Prisma.WorkspaceGetPayload<{ select: typeof workspaceSelect }>;

function toWorkspaceDto(row: WorkspaceRow): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    active: row.active,
    userCount: row._count.users,
    blockCount: row._count.blocks,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Áreas de trabalho — só ADMIN. Regras no cabeçalho de packages/shared/src/contracts/users.ts. */
@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<WorkspaceListResponse> {
    const rows = await this.prisma.workspace.findMany({ select: workspaceSelect, orderBy: { id: 'asc' } });
    // Ordem alfabética em português feita aqui (lista pequena, sem paginação): a ordenação do banco depende da
    // "collation" da instalação e pode separar maiúsculas, minúsculas e letras acentuadas.
    rows.sort((a, b) => NAME_ORDER.compare(a.name, b.name));
    return { items: rows.map(toWorkspaceDto) };
  }

  async create(input: CreateWorkspaceRequest, auth: AuthContext, request: Request): Promise<WorkspaceDto> {
    await this.assertNameFree(input.name);
    const created = await this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({ data: { name: input.name }, select: workspaceSelect });
      await this.audit.record(
        {
          action: 'workspace.created',
          auth,
          workspaceId: workspace.id,
          entity: 'workspace',
          entityId: workspace.id,
          meta: { name: workspace.name },
          request,
        },
        tx,
      );
      return workspace;
    });
    return toWorkspaceDto(created);
  }

  /**
   * Nome e ativa/inativa. Desativar derruba na hora as sessões dos usuários da área (eles não entram mais:
   * WORKSPACE_INACTIVE). O Admin não desativa a própria área.
   */
  async update(
    id: string,
    input: UpdateWorkspaceRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<WorkspaceDto> {
    const before = await this.prisma.workspace.findUnique({ where: { id }, select: workspaceSelect });
    if (!before) throw new AppException('NOT_FOUND', 404, 'Área de trabalho não encontrada.');

    const renaming = input.name !== undefined && input.name !== before.name;
    const toggling = input.active !== undefined && input.active !== before.active;
    if (toggling && input.active === false && id === auth.user.workspaceId) {
      throw new AppException(
        'SELF_ACTION_FORBIDDEN',
        409,
        'Você não pode desativar a sua própria área de trabalho.',
      );
    }
    if (renaming) await this.assertNameFree(input.name as string, id);
    if (!renaming && !toggling) return toWorkspaceDto(before);

    const updated = await this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.update({
        where: { id },
        data: { ...(renaming ? { name: input.name } : {}), ...(toggling ? { active: input.active } : {}) },
        select: workspaceSelect,
      });
      const revokedSessions =
        toggling && !workspace.active ? await this.sessions.revokeAllForWorkspace(id, tx) : undefined;
      const action = !toggling
        ? 'workspace.updated'
        : workspace.active
          ? 'workspace.activated'
          : 'workspace.deactivated';
      await this.audit.record(
        {
          action,
          auth,
          workspaceId: id,
          entity: 'workspace',
          entityId: id,
          meta: {
            ...(renaming ? { name: { from: before.name, to: workspace.name } } : {}),
            ...(revokedSessions !== undefined ? { revokedSessions } : {}),
          },
          request,
        },
        tx,
      );
      return workspace;
    });
    return toWorkspaceDto(updated);
  }

  /** Duas áreas com o mesmo nome se confundiriam no seletor do Admin: o nome é único (sem diferenciar maiúsculas). */
  private async assertNameFree(name: string, exceptId?: string): Promise<void> {
    const taken = await this.prisma.workspace.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken) throw new AppException('CONFLICT', 409, 'Já existe uma área de trabalho com este nome.');
  }
}
