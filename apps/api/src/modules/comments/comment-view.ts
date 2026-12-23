import type { Comment, CommentSettings, commentProfileSchema } from '@octopus/shared';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { mediaThumbnailUrl } from '../media/media-access.js';
import { excerpt } from './comments.utils.js';

export const commentProfileSelect = {
  id: true,
  network: true,
  name: true,
  username: true,
  avatarUrl: true,
} as const satisfies Prisma.ProfileSelect;

/** Colunas da resposta de um comentário. Nunca inclui tokens nem identificadores internos da rede. */
export const commentViewSelect = {
  id: true,
  network: true,
  destination: true,
  targetId: true,
  authorName: true,
  authorAvatarUrl: true,
  text: true,
  postedAt: true,
  status: true,
  suggestion: true,
  suggestionModel: true,
  blockedTerm: true,
  replyText: true,
  repliedAt: true,
  errorMessage: true,
  createdAt: true,
  profile: { select: commentProfileSelect },
  target: {
    select: {
      permalink: true,
      publication: {
        select: {
          id: true,
          baseText: true,
          mediaAsset: { select: { id: true, thumbnailKey: true, updatedAt: true } },
        },
      },
    },
  },
  repliedBy: { select: { name: true } },
} as const satisfies Prisma.CommentSelect;
export type CommentView = Prisma.CommentGetPayload<{ select: typeof commentViewSelect }>;

export type CommentProfile = z.infer<typeof commentProfileSchema>;

type ProfileView = Prisma.ProfileGetPayload<{ select: typeof commentProfileSelect }>;

export function toCommentProfileDto(profile: ProfileView): CommentProfile {
  return {
    id: profile.id,
    network: profile.network,
    name: profile.name,
    username: profile.username,
    avatarUrl: profile.avatarUrl,
  };
}

export function toCommentDto(row: CommentView): Comment {
  const { publication } = row.target;
  return {
    id: row.id,
    network: row.network,
    destination: row.destination,
    targetId: row.targetId,
    profile: toCommentProfileDto(row.profile),
    publication: {
      id: publication.id,
      baseTextExcerpt: excerpt(publication.baseText),
      thumbnailUrl: mediaThumbnailUrl(publication.mediaAsset),
    },
    postPermalink: row.target.permalink,
    authorName: row.authorName,
    authorAvatarUrl: row.authorAvatarUrl,
    text: row.text,
    postedAt: row.postedAt.toISOString(),
    status: row.status,
    suggestion: row.suggestion,
    suggestionModel: row.suggestionModel,
    blockedTerm: row.blockedTerm,
    replyText: row.replyText,
    repliedAt: row.repliedAt?.toISOString() ?? null,
    repliedByName: row.replyText === null ? null : (row.repliedBy?.name ?? null),
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toCommentSettingsDto(
  row: { enabled: boolean; autoSuggest: boolean; tone: string; blocklist: string[]; updatedAt: Date } | null,
): CommentSettings {
  // Área que nunca gravou preferências: os padrões do banco (coleta desligada, sugestão automática ligada).
  if (!row) return { enabled: false, autoSuggest: true, tone: '', blocklist: [], updatedAt: null };
  return {
    enabled: row.enabled,
    autoSuggest: row.autoSuggest,
    tone: row.tone,
    blocklist: row.blocklist,
    updatedAt: row.updatedAt.toISOString(),
  };
}
