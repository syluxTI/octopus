import { z } from 'zod';
import { commentStatusSchema, destinationSchema, networkSchema } from '../enums.js';
import { dateOnlySchema, idSchema, isoDateTimeSchema } from '../fields.js';
import { pageQuerySchema, paginatedSchema } from '../pagination.js';

/**
 * COMENTÁRIOS — aba Comentários (Onda 6; decisão P3 de 22/12/2026: modo "sugerir e aprovar"). Área de trabalho ativa.
 *
 *   GET  /comments                 ALL → CommentListResponse   (paginado; mais recentes primeiro)
 *   GET  /comments/summary         ALL → CommentSummary        (contagem por situação; alimenta o selo do menu)
 *   POST /comments/sync            ALL → 202 CommentSyncResponse (pede a coleta agora, sem esperar o ciclo)
 *   POST /comments/:id/suggest     ALL → Comment               (gera ou refaz a sugestão da IA)
 *   POST /comments/:id/reply       ALL → Comment               (APROVA e envia: o texto do corpo vai para a rede)
 *   POST /comments/:id/ignore      ALL → Comment               (não responder)
 *   POST /comments/:id/restore     ALL → Comment               (volta um IGNORED, BLOCKED ou FAILED para a caixa)
 *   GET  /comments/settings        ALL → CommentSettings
 *   PUT  /comments/settings        ALL → CommentSettings
 *
 * COLETA: o worker lê, de tempos em tempos, os comentários de PRIMEIRO NÍVEL das entregas PUBLISHED de Instagram,
 * Facebook e YouTube (o TikTok não tem API de comentários). Comentários do próprio perfil não entram. Cada
 * comentário novo é gravado uma vez (único por área + rede + id externo) e gera o evento `comment.updated`.
 * Só coleta quando `settings.enabled = true` e a conexão concedeu a permissão de comentários; conexão antiga, sem a
 * permissão, aparece em `summary.profilesWithoutPermission` e a tela pede para reconectar.
 *
 * SUGESTÃO: com `settings.autoSuggest = true` e chave da IA, o worker pede a sugestão logo após coletar (situação
 * SUGGESTED). Comentário que contém um termo de `settings.blocklist` (sem diferenciar maiúsculas e acentos) fica
 * BLOCKED, com `blockedTerm`, e NÃO vai para a IA. `suggest` manual: 409 PROVIDER_NOT_CONFIGURED sem chave da IA;
 * 503 AI_UNAVAILABLE se a IA falhar; 409 COMMENT_INVALID_STATE se o comentário está SENDING ou REPLIED.
 *
 * APROVAR (`reply`): vale o texto enviado no corpo (a pessoa pode editar a sugestão — é o texto aprovado que vai ao
 * ar). O comentário passa a SENDING e a resposta sai pela fila; ao publicar, REPLIED (com `repliedAt` e quem
 * aprovou); se a rede recusar, FAILED com o motivo, e pode ser aprovado de novo. Só a partir de NEW, SUGGESTED,
 * BLOCKED ou FAILED (senão 409 COMMENT_INVALID_STATE). Conexão sem a permissão: 409 COMMENTS_NOT_AUTHORIZED.
 * NADA é respondido automaticamente: toda resposta passa por `reply`. O envio é idempotente (a fila não publica a
 * mesma resposta duas vezes).
 */

export const COMMENT_TEXT_MAX = 10_000;
/** Limite da resposta (o menor entre as redes: Instagram aceita 2.200 caracteres). */
export const COMMENT_REPLY_MAX = 2200;
export const COMMENT_TONE_MAX = 600;
export const COMMENT_BLOCKLIST_MAX_TERMS = 200;
export const COMMENT_BLOCKLIST_TERM_MAX = 60;

export const commentProfileSchema = z.object({
  id: idSchema,
  network: networkSchema,
  name: z.string(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});

export const commentPublicationSchema = z.object({
  id: idSchema,
  /** Início do texto-base, para a pessoa reconhecer o vídeo. */
  baseTextExcerpt: z.string(),
  thumbnailUrl: z.string().nullable(),
});

export const commentSchema = z.object({
  id: idSchema,
  network: networkSchema,
  destination: destinationSchema,
  /** Entrega (publicação × perfil × destino) em que o comentário foi feito. */
  targetId: idSchema,
  profile: commentProfileSchema,
  publication: commentPublicationSchema,
  /** Link do post na rede (o da entrega). */
  postPermalink: z.string().nullable(),
  authorName: z.string(),
  authorAvatarUrl: z.string().nullable(),
  text: z.string(),
  /** Quando o comentário foi feito na rede. */
  postedAt: isoDateTimeSchema,
  status: commentStatusSchema,
  /** Sugestão da IA (null enquanto não existe). */
  suggestion: z.string().nullable(),
  suggestionModel: z.string().nullable(),
  /** Termo da lista de bloqueio que o comentário contém (situação BLOCKED). */
  blockedTerm: z.string().nullable(),
  /** Texto aprovado (o que foi ou está sendo enviado). */
  replyText: z.string().nullable(),
  repliedAt: isoDateTimeSchema.nullable(),
  repliedByName: z.string().nullable(),
  /** Motivo legível quando FAILED. Sem tokens. */
  errorMessage: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export type Comment = z.infer<typeof commentSchema>;

export const commentListQuerySchema = pageQuerySchema.extend({
  /** Uma situação, ou "PENDING" (NEW, SUGGESTED e FAILED). Ausente = todas. */
  status: z.union([commentStatusSchema, z.literal('PENDING')]).optional(),
  network: networkSchema.optional(),
  profileId: idSchema.optional(),
  publicationId: idSchema.optional(),
  /** Busca no texto do comentário e no nome do autor. */
  search: z.string().trim().max(120).optional(),
  /** Dias de Brasília, inclusive; pela data do comentário na rede. */
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
});
export type CommentListQuery = z.infer<typeof commentListQuerySchema>;

export const commentListResponseSchema = paginatedSchema(commentSchema);
export type CommentListResponse = z.infer<typeof commentListResponseSchema>;

export const commentSummarySchema = z.object({
  /** NEW + SUGGESTED + FAILED. */
  pending: z.number().int(),
  byStatus: z.object({
    NEW: z.number().int(),
    SUGGESTED: z.number().int(),
    SENDING: z.number().int(),
    REPLIED: z.number().int(),
    IGNORED: z.number().int(),
    BLOCKED: z.number().int(),
    FAILED: z.number().int(),
  }),
  /** Última coleta concluída na área (null = nunca coletou). */
  lastSyncAt: isoDateTimeSchema.nullable(),
  /** Perfis conectados de rede com comentários cuja conexão não concedeu a permissão: precisam reconectar. */
  profilesWithoutPermission: z.array(commentProfileSchema),
});
export type CommentSummary = z.infer<typeof commentSummarySchema>;

export const commentSyncResponseSchema = z.object({
  /** Entregas colocadas na fila de coleta. */
  queued: z.number().int(),
});
export type CommentSyncResponse = z.infer<typeof commentSyncResponseSchema>;

export const replyCommentRequestSchema = z.object({
  text: z
    .string({ error: 'Escreva a resposta' })
    .trim()
    .min(1, 'Escreva a resposta')
    .max(COMMENT_REPLY_MAX, `A resposta pode ter até ${COMMENT_REPLY_MAX} caracteres`),
});
export type ReplyCommentRequest = z.infer<typeof replyCommentRequestSchema>;

export const commentSettingsSchema = z.object({
  /** Coletar comentários das publicações desta área. */
  enabled: z.boolean(),
  /** Pedir a sugestão da IA assim que o comentário chega (senão, só quando a pessoa pedir). */
  autoSuggest: z.boolean(),
  /** Tom e orientações para a IA ("simpático e breve, sem emojis, trate por você"). */
  tone: z.string(),
  /** Termos que bloqueiam a sugestão (ofensas, concorrentes, assuntos sensíveis). */
  blocklist: z.array(z.string()),
  updatedAt: isoDateTimeSchema.nullable(),
});
export type CommentSettings = z.infer<typeof commentSettingsSchema>;

export const updateCommentSettingsRequestSchema = z.object({
  enabled: z.boolean(),
  autoSuggest: z.boolean(),
  tone: z.string().trim().max(COMMENT_TONE_MAX, 'Orientação muito longa'),
  blocklist: z
    .array(z.string().trim().min(1).max(COMMENT_BLOCKLIST_TERM_MAX, 'Termo muito longo'))
    .max(COMMENT_BLOCKLIST_MAX_TERMS, 'Termos demais na lista de bloqueio'),
});
export type UpdateCommentSettingsRequest = z.infer<typeof updateCommentSettingsRequestSchema>;
