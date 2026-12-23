import { z } from 'zod';

/**
 * Enums do Octopus — idênticos aos de apps/api/prisma/schema.prisma — com os rótulos pt-BR usados nas telas
 * e os mapas que relacionam rede, destino e tipo de perfil.
 */

// ── Acesso ──────────────────────────────────────────────────────────────────
export const ROLES = ['ADMIN', 'CLIENT'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;
export const ROLE_LABELS: Record<Role, string> = { ADMIN: 'Administrador', CLIENT: 'Cliente' };

/** Grupos para @Roles(...): toda rota autenticada declara um. */
export const ROLE_GROUPS = {
  ALL: ['ADMIN', 'CLIENT'],
  ADMIN_ONLY: ['ADMIN'],
} as const satisfies Record<string, readonly Role[]>;

export const USER_STATUSES = ['ACTIVE', 'BLOCKED'] as const;
export const userStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof userStatusSchema>;
export const USER_STATUS_LABELS: Record<UserStatus, string> = { ACTIVE: 'Ativo', BLOCKED: 'Bloqueado' };

// ── Redes, destinos e perfis ────────────────────────────────────────────────
/** Rede = onde se faz o login oficial. */
export const NETWORKS = ['FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE'] as const;
export const networkSchema = z.enum(NETWORKS);
export type Network = z.infer<typeof networkSchema>;
export const NETWORK_LABELS: Record<Network, string> = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube',
};

/** Destino = formato publicado. São as 5 saídas do Octopus, nesta ordem nas telas. */
export const DESTINATIONS = [
  'INSTAGRAM_REELS',
  'TIKTOK_VIDEO',
  'FACEBOOK_REELS',
  'YOUTUBE_VIDEO',
  'YOUTUBE_SHORTS',
] as const;
export const destinationSchema = z.enum(DESTINATIONS);
export type Destination = z.infer<typeof destinationSchema>;
export const DESTINATION_LABELS: Record<Destination, string> = {
  INSTAGRAM_REELS: 'Instagram',
  TIKTOK_VIDEO: 'TikTok',
  FACEBOOK_REELS: 'Facebook',
  YOUTUBE_VIDEO: 'YouTube',
  YOUTUBE_SHORTS: 'YouTube Shorts',
};
/** Nome do formato dentro da rede (aparece como detalhe: "Instagram · Reels"). */
export const DESTINATION_FORMAT_LABELS: Record<Destination, string> = {
  INSTAGRAM_REELS: 'Reels',
  TIKTOK_VIDEO: 'Vídeo',
  FACEBOOK_REELS: 'Reels',
  YOUTUBE_VIDEO: 'Vídeo',
  YOUTUBE_SHORTS: 'Shorts',
};

export const PROFILE_KINDS = ['FACEBOOK_PAGE', 'INSTAGRAM_ACCOUNT', 'TIKTOK_ACCOUNT', 'YOUTUBE_CHANNEL'] as const;
export const profileKindSchema = z.enum(PROFILE_KINDS);
export type ProfileKind = z.infer<typeof profileKindSchema>;
export const PROFILE_KIND_LABELS: Record<ProfileKind, string> = {
  FACEBOOK_PAGE: 'Fanpage',
  INSTAGRAM_ACCOUNT: 'Conta do Instagram',
  TIKTOK_ACCOUNT: 'Conta do TikTok',
  YOUTUBE_CHANNEL: 'Canal do YouTube',
};

export const DESTINATION_NETWORK: Record<Destination, Network> = {
  INSTAGRAM_REELS: 'INSTAGRAM',
  TIKTOK_VIDEO: 'TIKTOK',
  FACEBOOK_REELS: 'FACEBOOK',
  YOUTUBE_VIDEO: 'YOUTUBE',
  YOUTUBE_SHORTS: 'YOUTUBE',
};

export const NETWORK_PROFILE_KIND: Record<Network, ProfileKind> = {
  FACEBOOK: 'FACEBOOK_PAGE',
  INSTAGRAM: 'INSTAGRAM_ACCOUNT',
  TIKTOK: 'TIKTOK_ACCOUNT',
  YOUTUBE: 'YOUTUBE_CHANNEL',
};

/** Destinos que cada tipo de perfil aceita. O canal do YouTube atende os dois (vídeo e Shorts). */
export const PROFILE_KIND_DESTINATIONS: Record<ProfileKind, readonly Destination[]> = {
  FACEBOOK_PAGE: ['FACEBOOK_REELS'],
  INSTAGRAM_ACCOUNT: ['INSTAGRAM_REELS'],
  TIKTOK_ACCOUNT: ['TIKTOK_VIDEO'],
  YOUTUBE_CHANNEL: ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'],
};

/** RF-17: fanpages por conta de Facebook em um bloco. */
export const MAX_FACEBOOK_PAGES_PER_BLOCK = 5;

export const CONNECTION_STATUSES = ['ACTIVE', 'EXPIRED', 'ERROR'] as const;
export const connectionStatusSchema = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;
export const CONNECTION_STATUS_LABELS: Record<ConnectionStatus, string> = {
  ACTIVE: 'Ativa',
  EXPIRED: 'Expirada',
  ERROR: 'Com erro',
};

// ── Mídia ───────────────────────────────────────────────────────────────────
export const MEDIA_STATUSES = ['UPLOADING', 'PROCESSING', 'READY', 'REJECTED', 'FAILED'] as const;
export const mediaStatusSchema = z.enum(MEDIA_STATUSES);
export type MediaStatus = z.infer<typeof mediaStatusSchema>;
export const MEDIA_STATUS_LABELS: Record<MediaStatus, string> = {
  UPLOADING: 'Enviando',
  PROCESSING: 'Processando',
  READY: 'Pronto',
  REJECTED: 'Recusado',
  FAILED: 'Falhou',
};

// ── Publicações ─────────────────────────────────────────────────────────────
export const PUBLICATION_MODES = ['NOW', 'SCHEDULED'] as const;
export const publicationModeSchema = z.enum(PUBLICATION_MODES);
export type PublicationMode = z.infer<typeof publicationModeSchema>;

export const PUBLICATION_STATUSES = [
  'SCHEDULED',
  'PROCESSING',
  'PUBLISHED',
  'PARTIAL',
  'FAILED',
  'CANCELED',
] as const;
export const publicationStatusSchema = z.enum(PUBLICATION_STATUSES);
export type PublicationStatus = z.infer<typeof publicationStatusSchema>;
export const PUBLICATION_STATUS_LABELS: Record<PublicationStatus, string> = {
  SCHEDULED: 'Agendada',
  PROCESSING: 'Publicando',
  PUBLISHED: 'Publicada',
  PARTIAL: 'Publicada com falhas',
  FAILED: 'Com erro',
  CANCELED: 'Cancelada',
};

export const TARGET_STATUSES = [
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'WAITING_LIMIT',
  'PUBLISHED',
  /**
   * TikTok (decisão D15): o vídeo chegou como rascunho à caixa de entrada da conta e falta a pessoa concluir o post
   * no aplicativo do TikTok. Fim do trabalho da fila (não é cancelável nem reenviável). Quando o TikTok informa
   * que o post foi concluído e está público, a entrega passa a PUBLISHED, com link e métricas.
   */
  'DRAFT_SENT',
  'FAILED',
  'CANCELED',
  'SKIPPED',
] as const;
export const targetStatusSchema = z.enum(TARGET_STATUSES);
export type TargetStatus = z.infer<typeof targetStatusSchema>;
export const TARGET_STATUS_LABELS: Record<TargetStatus, string> = {
  SCHEDULED: 'Agendado',
  QUEUED: 'Na fila',
  PUBLISHING: 'Publicando',
  WAITING_LIMIT: 'Aguardando liberação do limite',
  PUBLISHED: 'Publicado',
  DRAFT_SENT: 'Rascunho no TikTok',
  FAILED: 'Com erro',
  CANCELED: 'Cancelado',
  SKIPPED: 'Não enviado',
};

/** RF-14: na tela, cada entrega aparece em um destes três grupos (CANCELED e SKIPPED ficam à parte). */
export const TARGET_STATUS_GROUPS = ['QUEUE', 'PUBLISHED', 'ERROR', 'OTHER'] as const;
export type TargetStatusGroup = (typeof TARGET_STATUS_GROUPS)[number];
export const TARGET_STATUS_GROUP: Record<TargetStatus, TargetStatusGroup> = {
  SCHEDULED: 'QUEUE',
  QUEUED: 'QUEUE',
  PUBLISHING: 'QUEUE',
  WAITING_LIMIT: 'QUEUE',
  // Rascunho entregue conta como sucesso do envio (contadores `published` e situação da publicação).
  PUBLISHED: 'PUBLISHED',
  DRAFT_SENT: 'PUBLISHED',
  FAILED: 'ERROR',
  CANCELED: 'OTHER',
  SKIPPED: 'OTHER',
};
export const TARGET_STATUS_GROUP_LABELS: Record<TargetStatusGroup, string> = {
  QUEUE: 'Na fila',
  PUBLISHED: 'Publicado',
  ERROR: 'Com erro',
  OTHER: 'Não enviado',
};
/** Situações finais: a entrega não muda mais sozinha. */
export const TARGET_FINAL_STATUSES: readonly TargetStatus[] = ['PUBLISHED', 'DRAFT_SENT', 'FAILED', 'CANCELED', 'SKIPPED'];

export const ERROR_KINDS = ['TRANSIENT', 'RATE_LIMIT', 'AUTH', 'CONTENT', 'PERMISSION', 'UNKNOWN'] as const;
export const errorKindSchema = z.enum(ERROR_KINDS);
export type ErrorKind = z.infer<typeof errorKindSchema>;
export const ERROR_KIND_LABELS: Record<ErrorKind, string> = {
  TRANSIENT: 'Falha passageira',
  RATE_LIMIT: 'Limite da plataforma atingido',
  AUTH: 'Conexão expirada',
  CONTENT: 'Conteúdo recusado pela rede',
  PERMISSION: 'Permissão ausente',
  UNKNOWN: 'Erro inesperado',
};

// ── Comentários (Onda 6) ────────────────────────────────────────────────────
/** Redes cuja API oficial lê e responde comentários. O TikTok não oferece (docs/integracoes.md §3.7). */
export const COMMENT_NETWORKS = ['INSTAGRAM', 'FACEBOOK', 'YOUTUBE'] as const satisfies readonly Network[];
export type CommentNetwork = (typeof COMMENT_NETWORKS)[number];
export function supportsComments(network: Network): network is CommentNetwork {
  return (COMMENT_NETWORKS as readonly Network[]).includes(network);
}

/**
 * Situação de um comentário coletado (modo "sugerir e aprovar": nada é respondido sem uma pessoa aprovar).
 * NEW (coletado, sem sugestão) · SUGGESTED (a IA sugeriu uma resposta; aguarda aprovação) · SENDING (aprovado; na
 * fila de envio) · REPLIED (resposta publicada na rede) · IGNORED (a pessoa decidiu não responder) · BLOCKED (bateu
 * na lista de bloqueio: sem sugestão da IA) · FAILED (a rede recusou a resposta; ver `errorMessage`).
 */
export const COMMENT_STATUSES = ['NEW', 'SUGGESTED', 'SENDING', 'REPLIED', 'IGNORED', 'BLOCKED', 'FAILED'] as const;
export const commentStatusSchema = z.enum(COMMENT_STATUSES);
export type CommentStatus = z.infer<typeof commentStatusSchema>;
export const COMMENT_STATUS_LABELS: Record<CommentStatus, string> = {
  NEW: 'Novo',
  SUGGESTED: 'Resposta sugerida',
  SENDING: 'Enviando resposta',
  REPLIED: 'Respondido',
  IGNORED: 'Ignorado',
  BLOCKED: 'Bloqueado',
  FAILED: 'Com erro',
};
/** Situações que ainda pedem uma decisão da pessoa (a caixa "Pendentes" da tela). */
export const COMMENT_PENDING_STATUSES: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'FAILED'];
