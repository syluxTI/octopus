import { COMMENT_NETWORKS } from '@octopus/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { commentScopeAccountFilters } from '../../providers/comments/comment-scopes.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Início da janela de coleta: posts publicados antes disto não têm mais os comentários lidos. */
export function collectWindowStart(now: Date, collectDays: number): Date {
  return new Date(now.getTime() - collectDays * DAY_MS);
}

/**
 * ENTREGAS CUJOS COMENTÁRIOS PODEM SER COLETADOS AGORA — o mesmo filtro para o agendador e para `POST
 * /comments/sync`: entrega PUBLISHED de rede com comentários, com post identificado, publicada dentro da janela,
 * de área ATIVA com a coleta ligada, com o perfil conectado (perfil e conta ACTIVE) e a permissão de comentários
 * concedida no login.
 */
export function collectableTargetsWhere(now: Date, collectDays: number): Prisma.PublicationTargetWhereInput {
  return {
    status: 'PUBLISHED',
    network: { in: [...COMMENT_NETWORKS] },
    externalId: { not: null },
    publishedAt: { gte: collectWindowStart(now, collectDays) },
    publication: { workspace: { active: true, commentSettings: { enabled: true } } },
    profile: {
      status: 'ACTIVE',
      removedAt: null,
      socialAccount: { status: 'ACTIVE', OR: commentScopeAccountFilters() },
    },
  };
}
