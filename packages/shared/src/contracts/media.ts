import { z } from 'zod';
import { destinationSchema, mediaStatusSchema } from '../enums.js';
import { idSchema, isoDateTimeSchema } from '../fields.js';
import { pageQuerySchema, paginatedSchema } from '../pagination.js';

/**
 * MÍDIA — envio dos vídeos (RF-07, RN-01). Tudo dentro da área de trabalho ativa.
 *
 *   POST   /media/uploads                         ALL → 201 UploadSession   (abre o envio em partes)
 *        (429 RATE_LIMITED com `meta.maxOpenUploads` e `meta.openUploads` quando a área já tem envios demais em
 *         aberto: conclua ou cancele um antes de abrir outro. Cada parte deve ter exatamente o tamanho previsto:
 *         no envio direto ao armazenamento, o endereço assinado recusa corpo de outro tamanho.)
 *   PUT    /media/uploads/:id/parts/:partNumber   ALL → UploadPartResponse  (corpo binário, application/octet-stream;
 *                                                                            só para partes cujo `uploadUrl` veio null)
 *   POST   /media/uploads/:id/complete            ALL → MediaAsset          (monta, lê as propriedades e valida)
 *   DELETE /media/uploads/:id                     ALL → 204                 (cancela e apaga as partes)
 *
 *   GET    /media                                 ALL → MediaListResponse   (paginado; para reutilizar vídeos)
 *   GET    /media/:id                             ALL → MediaAsset
 *   GET    /media/:id/thumbnail                   ALL → image/jpeg          (404 enquanto a miniatura não existe)
 *   GET    /media/:id/content                     ALL → o vídeo (aceita Range) ou 302 para um endereço assinado
 *   DELETE /media/:id                             ALL → 204                 (MEDIA_IN_USE se há publicação com ele)
 *
 * ENVIO EM PARTES: o front corta o arquivo em pedaços de `partSize` bytes (o último pode ser menor) e envia cada
 * parte N (de 1 a `partCount`): se `parts[N].uploadUrl` vier preenchido, faz PUT do pedaço direto nesse endereço
 * (armazenamento S3, sem cabeçalhos extras); se vier null, faz PUT em /media/uploads/:id/parts/N. Partes podem ir
 * em paralelo e ser reenviadas. Ao terminar, chama `complete` (sem corpo): a API confere as partes no
 * armazenamento, monta o arquivo e lê as propriedades do vídeo.
 *
 * CONCLUIR é seguro de repetir: vídeo já READY devolve 200 com o mesmo vídeo; já REJECTED devolve o mesmo 422;
 * enquanto outra chamada ainda conclui o mesmo envio, 409 UPLOAD_INVALID_STATE. Com partes faltando ou de tamanho
 * errado: 409 UPLOAD_INVALID_STATE com `meta.missingParts` e `meta.invalidParts` (listas de números de parte) — o
 * envio continua aberto; basta reenviar essas partes e concluir de novo. Erro de servidor na conclusão devolve o
 * envio à situação de envio em andamento, e `complete` pode ser repetido.
 *
 * ERROS DAS PARTES: parte maior que `partSize`: 413 PAYLOAD_TOO_LARGE (`meta.partNumber`, `meta.maxBytes`); parte
 * além de `partCount` ou vazia: 422 VALIDATION_ERROR; corpo que não é application/octet-stream ou arquivo que não é
 * .mp4/.mov: 415 FILE_TYPE_NOT_ALLOWED; parte ou cancelamento em envio já concluído: 409 UPLOAD_INVALID_STATE.
 * GET /media/:id/content de vídeo que não está READY: 409 MEDIA_NOT_READY.
 *
 * VALIDAÇÃO (na conclusão): precisa ser um vídeo MP4 ou MOV com trilha de vídeo, dentro de MEDIA_MAX_BYTES, e
 * VERTICAL 9:16 (largura/altura = 0,5625, com a tolerância de MEDIA_RATIO_TOLERANCE_PERCENT; a rotação gravada no
 * arquivo é considerada). Fora da regra: o arquivo é apagado, o registro fica REJECTED com `rejectionReason` e a
 * resposta é 422 MEDIA_NOT_VERTICAL ou MEDIA_INVALID com a explicação (RN-01: "recusados com aviso").
 * Aprovado: fica READY; a miniatura é gerada em segundo plano (evento `media.updated` quando fica pronta, e
 * também quando um vídeo é recusado). `mimeType` é o tipo que a leitura do arquivo encontrou, não o informado
 * pelo navegador.
 *
 * `compatibility` informa, para cada um dos 5 destinos, se este arquivo pode ser publicado lá (duração e tamanho
 * dentro do que a rede aceita), com o motivo quando não pode. A tela Publicar usa isso para avisar antes.
 */

export const MEDIA_MIME_TYPES = ['video/mp4', 'video/quicktime'] as const;
export const MEDIA_EXTENSIONS = ['.mp4', '.mov'] as const;
/** Proporção exigida (RN-01): largura / altura. */
export const VERTICAL_RATIO = 9 / 16;

export const destinationCompatibilitySchema = z.object({
  destination: destinationSchema,
  ok: z.boolean(),
  /** Motivos em pt-BR quando `ok = false` (ex.: "O YouTube Shorts aceita vídeos de até 3 minutos"). */
  reasons: z.array(z.string()),
});
export type DestinationCompatibility = z.infer<typeof destinationCompatibilitySchema>;

export const mediaAssetSchema = z.object({
  id: idSchema,
  originalName: z.string(),
  sizeBytes: z.number().int(),
  mimeType: z.string(),
  status: mediaStatusSchema,
  rejectionReason: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  fps: z.number().nullable(),
  videoCodec: z.string().nullable(),
  audioCodec: z.string().nullable(),
  /** "/api/v1/media/<id>/thumbnail?v=<carimbo>" ou null enquanto não existe. */
  thumbnailUrl: z.string().nullable(),
  /** "/api/v1/media/<id>/content" — para a prévia na tela. */
  contentUrl: z.string(),
  /** Em quantas publicações este vídeo já foi usado. */
  publicationCount: z.number().int(),
  /** Vazio enquanto o vídeo não está READY. */
  compatibility: z.array(destinationCompatibilitySchema),
  /**
   * Quando o ARQUIVO foi removido para liberar espaço (decisão P6); null = o arquivo existe. Vídeo removido continua
   * no histórico, com miniatura e métricas, mas não pode ser reproduzido nem reutilizado: GET /media/:id/content
   * responde 410 MEDIA_PURGED e criar publicação com ele responde 409 MEDIA_NOT_READY. A API sempre preenche.
   */
  purgedAt: isoDateTimeSchema.nullable().optional(),
  createdAt: isoDateTimeSchema,
});
export type MediaAsset = z.infer<typeof mediaAssetSchema>;

export const createUploadRequestSchema = z.object({
  fileName: z.string().trim().min(1, 'Informe o nome do arquivo').max(255),
  sizeBytes: z.number().int().positive('Arquivo vazio'),
  mimeType: z.enum(MEDIA_MIME_TYPES, { error: 'Envie um vídeo MP4 ou MOV' }),
});
export type CreateUploadRequest = z.infer<typeof createUploadRequestSchema>;

export const uploadPartTargetSchema = z.object({
  partNumber: z.number().int().min(1),
  /** Endereço para PUT direto no armazenamento, ou null (envie para a API). */
  uploadUrl: z.string().nullable(),
});

export const uploadSessionSchema = z.object({
  /** Id do vídeo (MediaAsset em UPLOADING). */
  id: idSchema,
  partSize: z.number().int(),
  partCount: z.number().int(),
  parts: z.array(uploadPartTargetSchema),
  /** Depois disso o envio incompleto é descartado. */
  expiresAt: isoDateTimeSchema,
});
export type UploadSession = z.infer<typeof uploadSessionSchema>;

export const uploadPartParamsSchema = z.object({
  id: idSchema,
  partNumber: z.coerce.number().int().min(1).max(10_000),
});

export const uploadPartResponseSchema = z.object({
  partNumber: z.number().int(),
  received: z.number().int(),
});
export type UploadPartResponse = z.infer<typeof uploadPartResponseSchema>;

export const mediaListQuerySchema = pageQuerySchema.extend({
  /** Busca pelo nome do arquivo. */
  search: z.string().trim().max(120).optional(),
  status: mediaStatusSchema.optional(),
});
export type MediaListQuery = z.infer<typeof mediaListQuerySchema>;

export const mediaListResponseSchema = paginatedSchema(mediaAssetSchema);
export type MediaListResponse = z.infer<typeof mediaListResponseSchema>;
