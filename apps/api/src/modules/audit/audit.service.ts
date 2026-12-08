import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { getClientInfo } from '../../common/http/client-info.js';
import { Prisma } from '../../generated/prisma/client.js';
import { type DbClient, PrismaService } from '../../infra/prisma/prisma.service.js';
import { sanitizeMetaObject } from './audit-sanitize.js';

/**
 * Um evento da auditoria (tabela audit_logs).
 *
 * `action` segue "<domínio>.<evento>" em inglês, no passado: "auth.login", "user.blocked", "connection.created",
 * "publication.created"... `entity`/`entityId` dizem sobre o que foi a ação ("user" + id, "workspace" + id).
 */
export interface AuditEntry {
  action: string;
  /**
   * Contexto da requisição autenticada (`@Auth()`): preenche quem fez (`userId`) e a área de trabalho EFETIVA
   * (`workspaceId`). Os campos `userId`/`workspaceId` abaixo, quando informados, têm prioridade.
   */
  auth?: AuthContext;
  userId?: string | null;
  workspaceId?: string | null;
  entity?: string;
  entityId?: string;
  /**
   * Dados extras, SEM segredos. O serviço ainda saneia (descarta chaves como password, token, secret, code, hash),
   * mas não confie nisso: nunca passe senha, token de rede, código OAuth nem e-mail digitado em tentativa de login.
   */
  meta?: Record<string, unknown>;
  /** Requisição HTTP: dela sai o IP. Fora de uma requisição (worker, CLI) use `ip` ou omita. */
  request?: Request;
  ip?: string | null;
  /** Momento do evento. Padrão: agora (relógio do banco). Raramente necessário. */
  occurredAt?: Date;
}

/**
 * Trilha de auditoria. Módulo GLOBAL: injete `AuditService` em qualquer serviço, sem importar o módulo.
 *
 *   await this.audit.record({ action: 'block.created', auth, entity: 'block', entityId: block.id, request });
 *   await this.audit.record({ action: 'publication.created', auth, entity: 'publication', entityId: id }, tx);
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Grava um evento. Passe o cliente da transação (`tx`) para o registro entrar (ou ser desfeito) junto com a
   * operação auditada.
   */
  async record(entry: AuditEntry, tx: DbClient = this.prisma): Promise<void> {
    const meta = sanitizeMetaObject(entry.meta);
    const ip = entry.ip !== undefined ? entry.ip : entry.request ? getClientInfo(entry.request).ip : null;
    await tx.auditLog.create({
      data: {
        action: entry.action,
        userId: entry.userId !== undefined ? entry.userId : (entry.auth?.user.id ?? null),
        workspaceId: entry.workspaceId !== undefined ? entry.workspaceId : (entry.auth?.workspace.id ?? null),
        entity: entry.entity ?? null,
        entityId: entry.entityId ?? null,
        meta: meta === null ? Prisma.DbNull : (meta as Prisma.InputJsonObject),
        ip,
        ...(entry.occurredAt ? { createdAt: entry.occurredAt } : {}),
      },
    });
  }
}
