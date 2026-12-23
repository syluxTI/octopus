import { Injectable } from '@nestjs/common';
import type {
  Block as BlockDto,
  BlockListResponse,
  CreateBlockRequest,
  UpdateBlockRequest,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import { blockViewSelect, toBlockDto, toBlockListResponse } from './connection-view.js';
import { ConnectionsService, type PendingRevocation } from './connections.service.js';

const BLOCK_NOT_FOUND = 'Bloco não encontrado.';
const NAME_IN_USE = 'Já existe um bloco com este nome.';

/**
 * Blocos de conexão (RF-16, RF-21). Sempre dentro da área de trabalho ativa.
 *
 *  - Nome único na área, sem diferenciar maiúsculas de minúsculas (BLOCK_NAME_IN_USE).
 *  - `position` é o índice do bloco na lista: mudar a posição de um bloco reposiciona os demais (0, 1, 2...).
 *    Bloco novo entra no fim.
 *  - Apagar um bloco desconecta todas as contas dele; os perfis ficam, desligados, para o histórico.
 */
@Injectable()
export class BlocksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: ConnectionStateService,
    private readonly connections: ConnectionsService,
  ) {}

  async list(workspaceId: string): Promise<BlockListResponse> {
    const rows = await this.prisma.block.findMany({
      where: { workspaceId },
      select: blockViewSelect,
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return toBlockListResponse(rows);
  }

  async create(input: CreateBlockRequest, auth: AuthContext, request: Request): Promise<BlockDto> {
    const workspaceId = auth.workspace.id;
    await this.assertNameFree(workspaceId, input.name);
    const created = await this.nameGuard(() =>
      this.prisma.$transaction(async (tx) => {
        const last = await tx.block.aggregate({ where: { workspaceId }, _max: { position: true } });
        const block = await tx.block.create({
          data: { workspaceId, name: input.name, position: (last._max.position ?? -1) + 1 },
          select: blockViewSelect,
        });
        await this.audit.record(
          {
            action: 'block.created',
            auth,
            entity: 'block',
            entityId: block.id,
            meta: { name: block.name },
            request,
          },
          tx,
        );
        return block;
      }),
    );
    await this.state.notify(workspaceId, created.id, null);
    return toBlockDto(created);
  }

  async update(
    id: string,
    input: UpdateBlockRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<BlockDto> {
    const workspaceId = auth.workspace.id;
    const before = await this.prisma.block.findFirst({
      where: { id, workspaceId },
      select: { id: true, name: true, position: true },
    });
    if (!before) throw new AppException('NOT_FOUND', 404, BLOCK_NOT_FOUND);
    const renaming = input.name !== undefined && input.name !== before.name;
    if (renaming) await this.assertNameFree(workspaceId, input.name as string, id);

    await this.nameGuard(() =>
      this.prisma.$transaction(async (tx) => {
        if (renaming) {
          await tx.block.updateMany({ where: { id, workspaceId }, data: { name: input.name as string } });
          await this.audit.record(
            {
              action: 'block.renamed',
              auth,
              entity: 'block',
              entityId: id,
              meta: { from: before.name, to: input.name },
              request,
            },
            tx,
          );
        }
        if (input.position !== undefined) await this.moveTo(tx, workspaceId, id, input.position);
      }),
    );
    const row = await this.prisma.block.findFirst({ where: { id, workspaceId }, select: blockViewSelect });
    if (!row) throw new AppException('NOT_FOUND', 404, BLOCK_NOT_FOUND);
    // Mudança só do bloco (nome ou ordem): evento sem rede.
    if (renaming || row.position !== before.position) await this.state.notify(workspaceId, id, null);
    return toBlockDto(row);
  }

  /** Desconecta todas as contas do bloco e o apaga. A revogação nas redes é em melhor esforço, depois de gravar. */
  async remove(id: string, auth: AuthContext, request: Request): Promise<void> {
    const workspaceId = auth.workspace.id;
    const block = await this.prisma.block.findFirst({
      where: { id, workspaceId },
      select: { id: true, name: true, accounts: { select: { id: true } } },
    });
    if (!block) throw new AppException('NOT_FOUND', 404, BLOCK_NOT_FOUND);
    const accounts = await Promise.all(
      block.accounts.map((account) => this.connections.findAccount(account.id, workspaceId)),
    );
    const revocations: (PendingRevocation | null)[] = [];
    for (const account of accounts) revocations.push(await this.connections.prepareRevocation(account));

    await this.prisma.$transaction(async (tx) => {
      for (const account of accounts) await this.connections.removeInTx(tx, account, auth, request);
      // Perfis que ainda apontem para o bloco (não deveria haver) também ficam só como histórico.
      await this.connections.detachProfiles(tx, { workspaceId, blockId: id });
      const removed = await tx.block.deleteMany({ where: { id, workspaceId } });
      if (removed.count === 0) throw new AppException('NOT_FOUND', 404, BLOCK_NOT_FOUND);
      await this.audit.record(
        {
          action: 'block.deleted',
          auth,
          entity: 'block',
          entityId: id,
          meta: { name: block.name, connections: accounts.map((account) => account.network) },
          request,
        },
        tx,
      );
    });
    // Um evento por conexão removida (os perfis daquela rede saíram) e um do bloco, que deixou de existir.
    for (const account of accounts) {
      if (account.network === 'FACEBOOK') await this.connections.forgetPages(account.id);
    }
    for (const account of accounts) await this.state.notify(workspaceId, id, account.network);
    await this.state.notify(workspaceId, id, null);
    for (const revocation of revocations) await this.connections.revokeBestEffort(revocation);
  }

  /** Coloca o bloco no índice pedido (limitado ao fim da lista) e renumera os blocos da área. */
  private async moveTo(tx: TxClient, workspaceId: string, id: string, position: number): Promise<void> {
    const rows = await tx.block.findMany({
      where: { workspaceId },
      select: { id: true, position: true },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const order = rows.map((row) => row.id).filter((blockId) => blockId !== id);
    order.splice(Math.min(position, order.length), 0, id);
    const current = new Map(rows.map((row) => [row.id, row.position]));
    for (const [index, blockId] of order.entries()) {
      if (current.get(blockId) === index) continue;
      await tx.block.updateMany({ where: { id: blockId, workspaceId }, data: { position: index } });
    }
  }

  private async assertNameFree(workspaceId: string, name: string, exceptId?: string): Promise<void> {
    const taken = await this.prisma.block.findFirst({
      where: {
        workspaceId,
        name: { equals: name, mode: 'insensitive' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (taken) throw new AppException('BLOCK_NAME_IN_USE', 409, NAME_IN_USE);
  }

  /** Duas requisições simultâneas com o mesmo nome passam pela conferência; o índice único barra a segunda. */
  private async nameGuard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppException('BLOCK_NAME_IN_USE', 409, NAME_IN_USE);
      throw error;
    }
  }
}
