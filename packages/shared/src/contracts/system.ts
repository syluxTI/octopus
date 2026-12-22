import { z } from 'zod';
import { commentStatusSchema, destinationSchema, networkSchema, targetStatusSchema } from '../enums.js';
import { idSchema, isoDateTimeSchema } from '../fields.js';

/**
 * SISTEMA — saúde, configuração pública e tempo real.
 *
 *   GET /health          público → HealthResponse        (o processo está de pé; não consulta dependências)
 *   GET /health/ready    público → ReadinessResponse     (200 se banco, Redis e RabbitMQ respondem; senão 503)
 *   GET /config          ALL     → AppConfigResponse     (o que a interface precisa saber do servidor)
 *   GET /stream          ALL     → text/event-stream     (RF-14; eventos abaixo, só da área de trabalho ativa)
 *
 * TEMPO REAL (SSE): cada evento tem `event: <type>` e `data: <JSON do evento>`. O servidor manda um comentário
 * de ping a cada 25 s. Ao reconectar, a tela refaz as consultas (os eventos não são reenviados).
 * O worker publica em um canal do Redis (`${REDIS_PREFIX}:realtime`) e todas as instâncias da API repassam aos
 * seus clientes. O fluxo é encerrado pelo servidor quando a sessão deixa de valer.
 */

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
  /** api | worker | all */
  role: z.string(),
  uptimeSeconds: z.number(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const dependencyStatusSchema = z.enum(['up', 'down']);
export const readinessResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  checks: z.object({
    database: dependencyStatusSchema,
    redis: dependencyStatusSchema,
    rabbitmq: dependencyStatusSchema,
  }),
});
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;

export const appConfigResponseSchema = z.object({
  appName: z.string(),
  /** Sempre "America/Sao_Paulo" (RNF-05). */
  timezone: z.string(),
  /**
   * Redes com aplicativo configurado, pelo Admin em Configurações → Integrações ou pelo ambiente do servidor (as
   * outras mostram "não configurada"). Com a simulação ligada, todas.
   */
  networksConfigured: z.array(networkSchema),
  /** true quando o provedor de simulação está ligado (só fora de produção): a tela mostra um aviso fixo. */
  simulation: z.boolean(),
  /** true quando há chave da IA (do painel ou do ambiente): senão a tela avisa que o texto será copiado sem adaptação. */
  aiEnabled: z.boolean(),
  /** Tamanho máximo de um vídeo, em bytes. */
  mediaMaxBytes: z.number().int(),
  /**
   * Espaço dos vídeos (decisão P6): os arquivos ficam guardados até o armazenamento chegar perto do teto; aí os
   * mais antigos, já publicados, têm o arquivo removido (histórico, miniatura e métricas continuam).
   * `quotaBytes` null = sem teto configurado (nada é removido sozinho). A API sempre preenche.
   */
  storage: z
    .object({ usedBytes: z.number().int(), quotaBytes: z.number().int().nullable() })
    .optional(),
});

/**
 *   GET /public/legal   público → LegalInfoResponse   (dados das páginas públicas de Privacidade, Termos e Exclusão
 *                                                      de dados, exigidas pelas plataformas para aprovar os aplicativos)
 */
export const legalInfoResponseSchema = z.object({
  appName: z.string(),
  /** Quem opera o serviço (razão social ou nome fantasia). */
  companyName: z.string(),
  /** E-mail de contato para privacidade e pedidos de exclusão. null = não configurado. */
  contactEmail: z.string().nullable(),
  /** Endereço público do sistema (APP_URL). */
  appUrl: z.string(),
});
export type LegalInfoResponse = z.infer<typeof legalInfoResponseSchema>;
export type AppConfigResponse = z.infer<typeof appConfigResponseSchema>;

// ── Tempo real ──────────────────────────────────────────────────────────────
/**
 * O EventSource do navegador não envia cabeçalhos: no GET /stream (e só nele) o ADMIN informa a área de trabalho
 * em que está operando por este parâmetro de consulta, com as mesmas regras do WORKSPACE_HEADER.
 */
export const STREAM_WORKSPACE_PARAM = 'workspace';

const baseEvent = { workspaceId: idSchema, at: isoDateTimeSchema };

/** Uma entrega mudou de situação (na fila → publicando → publicado/erro...). */
export const targetUpdatedEventSchema = z.object({
  type: z.literal('target.updated'),
  ...baseEvent,
  publicationId: idSchema,
  targetId: idSchema,
  profileId: idSchema,
  destination: destinationSchema,
  status: targetStatusSchema,
});

/** A situação geral ou os contadores de uma publicação mudaram. */
export const publicationUpdatedEventSchema = z.object({
  type: z.literal('publication.updated'),
  ...baseEvent,
  publicationId: idSchema,
});

/**
 * Um bloco, uma conexão ou um perfil mudou (bloco criado, renomeado ou reordenado; conta conectada, expirada,
 * reconectada ou removida). `network` é null quando a mudança é só do bloco.
 */
export const connectionUpdatedEventSchema = z.object({
  type: z.literal('connection.updated'),
  ...baseEvent,
  blockId: idSchema.nullable(),
  network: networkSchema.nullable(),
});

/** Um vídeo terminou de processar (miniatura pronta, recusado ou falhou). */
export const mediaUpdatedEventSchema = z.object({
  type: z.literal('media.updated'),
  ...baseEvent,
  mediaAssetId: idSchema,
});

/** Chegaram métricas novas: o Dashboard pode recarregar. */
export const metricsUpdatedEventSchema = z.object({
  type: z.literal('metrics.updated'),
  ...baseEvent,
});

/** Um comentário foi coletado ou mudou de situação (sugestão pronta, resposta publicada, erro). */
export const commentUpdatedEventSchema = z.object({
  type: z.literal('comment.updated'),
  ...baseEvent,
  commentId: idSchema,
  status: commentStatusSchema,
});

export const realtimeEventSchema = z.discriminatedUnion('type', [
  targetUpdatedEventSchema,
  publicationUpdatedEventSchema,
  connectionUpdatedEventSchema,
  mediaUpdatedEventSchema,
  metricsUpdatedEventSchema,
  commentUpdatedEventSchema,
]);
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;
export type RealtimeEventType = RealtimeEvent['type'];
