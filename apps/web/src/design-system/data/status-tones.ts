import type { ConnectionStatus, MediaStatus, PublicationStatus, TargetStatus, UserStatus } from '@octopus/shared';

/**
 * Tons da pílula de situação. Economia cromática (guia §1): só `alert` usa cor saturada, e só para pendências
 * reais (conexão expirada, publicação com erro).
 *   success = concluído/ativo · progress = em andamento · warning = aguardando algo externo ·
 *   alert = pendência que pede ação · neutral = ainda vai acontecer · muted = encerrado sem efeito ·
 *   handoff = o Octopus terminou a parte dele e falta a pessoa concluir fora dele (rascunho no app da rede)
 */
export type StatusTone = 'success' | 'progress' | 'warning' | 'alert' | 'neutral' | 'muted' | 'handoff';

// ── Situações do contrato → tom ──────────────────────────────────────────────
export const CONNECTION_STATUS_TONE: Record<ConnectionStatus, StatusTone> = {
  ACTIVE: 'success',
  EXPIRED: 'alert',
  ERROR: 'alert',
};
export const TARGET_STATUS_TONE: Record<TargetStatus, StatusTone> = {
  SCHEDULED: 'neutral',
  QUEUED: 'neutral',
  PUBLISHING: 'progress',
  WAITING_LIMIT: 'warning',
  PUBLISHED: 'success',
  // Rascunho na caixa de entrada do TikTok (D15): aguarda a pessoa concluir o post no app. Nem erro nem publicado.
  DRAFT_SENT: 'handoff',
  FAILED: 'alert',
  CANCELED: 'muted',
  SKIPPED: 'muted',
};
export const PUBLICATION_STATUS_TONE: Record<PublicationStatus, StatusTone> = {
  SCHEDULED: 'neutral',
  PROCESSING: 'progress',
  PUBLISHED: 'success',
  PARTIAL: 'warning',
  FAILED: 'alert',
  CANCELED: 'muted',
};
export const MEDIA_STATUS_TONE: Record<MediaStatus, StatusTone> = {
  UPLOADING: 'progress',
  PROCESSING: 'progress',
  READY: 'success',
  REJECTED: 'alert',
  FAILED: 'alert',
};
export const USER_STATUS_TONE: Record<UserStatus, StatusTone> = {
  ACTIVE: 'success',
  BLOCKED: 'muted',
};
