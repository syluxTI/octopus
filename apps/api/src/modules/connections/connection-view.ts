import {
  type Block as BlockDto,
  type BlockListResponse,
  type Connection as ConnectionDto,
  NETWORKS,
  type Profile as ProfileDto,
  PROFILE_KIND_DESTINATIONS,
} from '@octopus/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { ACCOUNT_ACCESS_EXPIRED_KEY, readMeta } from './connection-utils.js';

/**
 * O que a tela pode ver de blocos, conexões e perfis. As colunas cifradas (`accessTokenEnc`, `refreshTokenEnc`,
 * `tokenEnc`) NUNCA entram nestes `select`: nem chegam a sair do banco nas consultas de leitura.
 */
export const profileViewSelect = {
  id: true,
  blockId: true,
  socialAccountId: true,
  kind: true,
  network: true,
  name: true,
  username: true,
  avatarUrl: true,
  url: true,
  status: true,
  statusReason: true,
  enabled: true,
  followerCount: true,
  block: { select: { name: true } },
} as const satisfies Prisma.ProfileSelect;
export type ProfileView = Prisma.ProfileGetPayload<{ select: typeof profileViewSelect }>;

export const connectionViewSelect = {
  id: true,
  blockId: true,
  network: true,
  displayName: true,
  username: true,
  avatarUrl: true,
  status: true,
  statusReason: true,
  scopes: true,
  refreshTokenExpiresAt: true,
  createdAt: true,
  lastCheckedAt: true,
  // Só para o aviso "acesso da conta do Facebook vencido"; `meta` nunca guarda tokens e não vai para a resposta.
  meta: true,
  profiles: { select: profileViewSelect },
} as const satisfies Prisma.SocialAccountSelect;
export type ConnectionView = Prisma.SocialAccountGetPayload<{ select: typeof connectionViewSelect }>;

export const blockViewSelect = {
  id: true,
  name: true,
  position: true,
  createdAt: true,
  accounts: { select: connectionViewSelect },
} as const satisfies Prisma.BlockSelect;
export type BlockView = Prisma.BlockGetPayload<{ select: typeof blockViewSelect }>;

const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

export function toProfileDto(row: ProfileView): ProfileDto {
  return {
    id: row.id,
    blockId: row.blockId,
    blockName: row.block?.name ?? null,
    connectionId: row.socialAccountId,
    kind: row.kind,
    network: row.network,
    name: row.name,
    username: row.username,
    avatarUrl: row.avatarUrl,
    url: row.url,
    status: row.status,
    statusReason: row.statusReason,
    enabled: row.enabled,
    connected: row.socialAccountId !== null,
    followerCount: row.followerCount,
    destinations: [...PROFILE_KIND_DESTINATIONS[row.kind]],
  };
}

export function sortProfiles<T extends { name: string; id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => NAME_ORDER.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

export function toConnectionDto(row: ConnectionView): ConnectionDto {
  return {
    id: row.id,
    blockId: row.blockId,
    network: row.network,
    displayName: row.displayName,
    username: row.username,
    avatarUrl: row.avatarUrl,
    status: row.status,
    statusReason: row.statusReason,
    scopes: row.scopes,
    // Facebook: o acesso da conta só serve para escolher fanpages; quem publica é o token da Página, sem prazo.
    reconnectBy: row.network === 'FACEBOOK' ? null : (row.refreshTokenExpiresAt?.toISOString() ?? null),
    connectedAt: row.createdAt.toISOString(),
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    accountAccessExpired:
      row.network === 'FACEBOOK' && Boolean(readMeta(row.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]),
    profiles: sortProfiles(row.profiles).map(toProfileDto),
  };
}

export function toBlockDto(row: BlockView): BlockDto {
  const connections = [...row.accounts].sort(
    (a, b) => NETWORKS.indexOf(a.network) - NETWORKS.indexOf(b.network),
  );
  return {
    id: row.id,
    name: row.name,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    connections: connections.map(toConnectionDto),
  };
}

/** Perfil que pode receber publicação agora: conectado, ligado, ativo e com a conexão ativa. */
export function isProfileAvailable(
  profile: Pick<ProfileView, 'socialAccountId' | 'enabled' | 'status'>,
  connection: Pick<ConnectionView, 'status'> | null,
): boolean {
  return (
    profile.socialAccountId !== null &&
    profile.enabled &&
    profile.status === 'ACTIVE' &&
    connection?.status === 'ACTIVE'
  );
}

export function toBlockListResponse(rows: readonly BlockView[]): BlockListResponse {
  let profilesAvailable = 0;
  let connectionsNeedingAttention = 0;
  for (const block of rows) {
    for (const connection of block.accounts) {
      if (connection.status !== 'ACTIVE') connectionsNeedingAttention += 1;
      profilesAvailable += connection.profiles.filter((profile) =>
        isProfileAvailable(profile, connection),
      ).length;
    }
  }
  return {
    items: rows.map(toBlockDto),
    totals: { blocks: rows.length, profilesAvailable, connectionsNeedingAttention },
  };
}
