import { Injectable } from '@nestjs/common';
import type { ConnectionStatus, Network } from '@octopus/shared';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { AuditService } from '../audit/audit.service.js';
import { safeReason } from './connection-utils.js';

type FailedStatus = Exclude<ConnectionStatus, 'ACTIVE'>;

export interface StatusChange {
  /** false quando já estava nessa situação (nada foi gravado, auditado nem avisado). */
  changed: boolean;
  workspaceId: string;
  blockId: string | null;
  network: Network;
}

/**
 * Mudanças de situação de conexões e perfis feitas FORA de uma requisição do usuário (renovação automática,
 * conferência na rede, recusa de token durante publicação/coleta) e o aviso de tempo real `connection.updated`.
 * Todas as marcações são idempotentes: repetir não duplica auditoria nem evento.
 */
@Injectable()
export class ConnectionStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeBus,
  ) {}

  /** `connection.updated`: a tela Conexões (e a seleção de destinos) refaz as consultas. Nunca lança. */
  async notify(workspaceId: string, blockId: string | null, network: Network | null): Promise<void> {
    await this.realtime.publish({
      type: 'connection.updated',
      workspaceId,
      at: new Date().toISOString(),
      blockId,
      network,
    });
  }

  /**
   * Conexão (e os perfis ligados a ela) passa a EXPIRED ou ERROR, com o motivo que a tela mostra.
   * `source` diz quem descobriu (auditoria): "refresh", "check", "publish"...
   */
  async markAccount(
    accountId: string,
    status: FailedStatus,
    reason: string,
    source: string,
    options: { includeProfiles?: boolean } = {},
  ): Promise<StatusChange | null> {
    const statusReason = safeReason(reason);
    const includeProfiles = options.includeProfiles ?? true;
    const result = await this.prisma.$transaction(async (tx): Promise<StatusChange | null> => {
      const account = await tx.socialAccount.findUnique({
        where: { id: accountId },
        select: { id: true, workspaceId: true, blockId: true, network: true, status: true },
      });
      if (!account) return null;
      const base = { workspaceId: account.workspaceId, blockId: account.blockId, network: account.network };
      if (account.status === status) return { ...base, changed: false };
      await tx.socialAccount.updateMany({
        where: { id: accountId, workspaceId: account.workspaceId },
        data: { status, statusReason },
      });
      if (includeProfiles) {
        await tx.profile.updateMany({
          where: { socialAccountId: accountId, workspaceId: account.workspaceId, status: 'ACTIVE' },
          data: { status, statusReason },
        });
      }
      await this.audit.record(
        {
          action: status === 'EXPIRED' ? 'connection.expired' : 'connection.error',
          workspaceId: account.workspaceId,
          entity: 'connection',
          entityId: accountId,
          meta: { network: account.network, blockId: account.blockId, reason: statusReason, source },
        },
        tx,
      );
      return { ...base, changed: true };
    });
    if (result?.changed) await this.notify(result.workspaceId, result.blockId, result.network);
    return result;
  }

  /** Um perfil (fanpage) passa a EXPIRED ou ERROR. Perfil desconectado é ignorado. */
  async markProfile(
    profileId: string,
    status: FailedStatus,
    reason: string,
    source: string,
  ): Promise<StatusChange | null> {
    const statusReason = safeReason(reason);
    const result = await this.prisma.$transaction(async (tx): Promise<StatusChange | null> => {
      const profile = await tx.profile.findUnique({
        where: { id: profileId },
        select: {
          id: true,
          workspaceId: true,
          blockId: true,
          network: true,
          status: true,
          socialAccountId: true,
          name: true,
        },
      });
      if (!profile || profile.socialAccountId === null) return null;
      const base = { workspaceId: profile.workspaceId, blockId: profile.blockId, network: profile.network };
      if (profile.status === status) return { ...base, changed: false };
      await tx.profile.updateMany({
        where: { id: profileId, workspaceId: profile.workspaceId, socialAccountId: profile.socialAccountId },
        data: { status, statusReason },
      });
      await this.audit.record(
        {
          action: status === 'EXPIRED' ? 'profile.expired' : 'profile.error',
          workspaceId: profile.workspaceId,
          entity: 'profile',
          entityId: profileId,
          meta: {
            network: profile.network,
            blockId: profile.blockId,
            connectionId: profile.socialAccountId,
            name: profile.name,
            reason: statusReason,
            source,
          },
        },
        tx,
      );
      return { ...base, changed: true };
    });
    if (result?.changed) await this.notify(result.workspaceId, result.blockId, result.network);
    return result;
  }

  /**
   * Facebook: a conexão vale pelo que as fanpages valem. Com fanpages ligadas e NENHUMA ativa, a conexão fica
   * EXPIRED; havendo alguma ativa (ou nenhuma fanpage escolhida), volta a ACTIVE.
   */
  async syncFacebookStatus(accountId: string, source: string): Promise<void> {
    const account = await this.prisma.socialAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        workspaceId: true,
        blockId: true,
        network: true,
        status: true,
        profiles: { select: { status: true } },
      },
    });
    if (!account || account.network !== 'FACEBOOK') return;
    const total = account.profiles.length;
    const active = account.profiles.filter((profile) => profile.status === 'ACTIVE').length;
    if (total > 0 && active === 0) {
      // Só fanpages sem permissão (ERROR): reconectar não resolve; é preciso escolher outras.
      const onlyErrors = account.profiles.every((profile) => profile.status === 'ERROR');
      await this.markAccount(
        accountId,
        onlyErrors ? 'ERROR' : 'EXPIRED',
        onlyErrors
          ? 'A conta não pode mais publicar nas fanpages escolhidas. Escolha outras fanpages.'
          : 'O acesso às fanpages desta conta expirou ou foi revogado. Reconecte a conta.',
        source,
        { includeProfiles: false },
      );
      return;
    }
    if (account.status === 'ACTIVE') return;
    const updated = await this.prisma.socialAccount.updateMany({
      where: { id: accountId, workspaceId: account.workspaceId, status: { not: 'ACTIVE' } },
      data: { status: 'ACTIVE', statusReason: null },
    });
    if (updated.count > 0) await this.notify(account.workspaceId, account.blockId, account.network);
  }
}
