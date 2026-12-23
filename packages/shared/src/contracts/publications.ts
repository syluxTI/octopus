import { z } from 'zod';
import {
  type Destination,
  destinationSchema,
  errorKindSchema,
  mediaStatusSchema,
  networkSchema,
  profileKindSchema,
  publicationModeSchema,
  publicationStatusSchema,
  targetStatusSchema,
} from '../enums.js';
import { dateOnlySchema, idSchema, isoDateTimeInputSchema, isoDateTimeSchema } from '../fields.js';
import { pageQuerySchema, paginatedSchema } from '../pagination.js';

/**
 * PUBLICAÇÕES — abas Publicar e Biblioteca (RF-08 a RF-15, RF-22 a RF-25, RN-03). Área de trabalho ativa.
 *
 *   POST /texts/adapt                                  ALL → AdaptTextResponse        (RF-09: texto por destino, pela IA)
 *
 *   POST /publications                                 ALL → 201 CreatePublicationsResponse (RF-12, RF-13)
 *   GET  /publications                                 ALL → PublicationListResponse  (RF-22, RF-24; paginado)
 *   GET  /publications/batches/:batchId                ALL → PublicationBatchResponse (acompanhamento de um lote)
 *   GET  /publications/:id                             ALL → PublicationDetail        (RF-14, RF-23)
 *   PATCH /publications/:id                            ALL → PublicationDetail        (só agendada: horário e textos)
 *   POST /publications/:id/cancel                      ALL → PublicationDetail        (cancela o que ainda não saiu)
 *        (entrega em envio, ou que já começou a ser enviada à rede e espera nova tentativa, segue até o fim; se
 *         nenhuma pôde ser cancelada: 409 PUBLICATION_INVALID_STATE)
 *   POST /publications/:id/retry-failed                ALL → PublicationDetail        (RF-15: só as entregas com erro)
 *   POST /publications/:id/targets/:targetId/retry     ALL → PublicationDetail        (uma entrega com erro)
 *
 * CRIAR (um clique publica tudo — RF-13): o corpo traz de 1 a MAX_ITEMS_PER_REQUEST vídeos (`items`), cada um com
 * seu texto-base e o texto FINAL de cada destino (RN-03: vale o que o usuário deixou na tela, editado ou não), e a
 * lista de destinos (`targets` = perfil + destino), que vale para todos os vídeos do lote. Cada vídeo vira uma
 * Publicação; todas compartilham o `batchId`. Para cada publicação nasce uma ENTREGA por alvo.
 *  - `mode = NOW`: as entregas já nascem vencidas e vão para a fila em instantes.
 *  - `mode = SCHEDULED`: `scheduledAt` obrigatório e no futuro (SCHEDULE_IN_PAST). O horário é escolhido na tela em
 *    horário de Brasília (RNF-05) e trafega em ISO com fuso.
 * Validações: vídeo READY e da mesma área (MEDIA_NOT_READY); todo alvo é um perfil conectado, ligado, com conexão
 * ativa, que aceita aquele destino (TARGET_INVALID, com `meta.targets`); alvo repetido ou corpo fora do schema:
 * VALIDATION_ERROR; nenhum alvo: NO_TARGETS; existe texto para cada destino presente nos alvos (TEXT_MISSING) e
 * dentro dos limites da rede (TEXT_TOO_LONG; os demais problemas de `validateDestinationText` — título obrigatório,
 * hashtags ou menções demais, caracteres recusados — vêm como VALIDATION_ERROR apontando o campo); o vídeo é
 * compatível com cada destino (MEDIA_INVALID com o motivo). Nada é criado se algo falhar. O formato de `meta` de
 * cada erro está no fim deste arquivo ("Detalhes dos erros").
 *
 * ALTERAR (só agendada que ainda não começou a sair): horário e textos. Texto enviado SEM `options` mantém as
 * opções que o destino já tinha (não volta aos padrões); para mudar opções, envie-as.
 *
 * OPÇÕES: as do destino vão junto do texto (`texts[].options`) e valem para todos os perfis daquele destino; um
 * alvo pode trazer as suas (`targets[].options`), que entram por cima. As opções EFETIVAS de cada entrega
 * (`resolveTargetOptions`) precisam passar no schema do destino.
 *
 * TIKTOK COMO RASCUNHO (decisão D15): a entrega do TikTok envia o vídeo para a caixa de entrada da conta e termina
 * em DRAFT_SENT ("Rascunho no TikTok"); a pessoa abre a notificação no aplicativo do TikTok e conclui o post lá,
 * com legenda, privacidade e interações escolhidas no próprio aplicativo. O texto do destino TIKTOK_VIDEO continua
 * sendo gerado e gravado: é a LEGENDA SUGERIDA, que a tela oferece para copiar. O TikTok aceita no máximo 5
 * rascunhos pendentes por conta em 24 horas (limite do destino). Depois de DRAFT_SENT, o worker consulta o TikTok
 * de tempos em tempos; quando o post concluído fica público, a entrega passa a PUBLISHED (com `publishedAt` do
 * momento em que isso foi percebido, link e métricas). DRAFT_SENT não é cancelável nem reenviável.
 *
 * YOUTUBE + SHORTS no mesmo canal (decisão P1 de 22/12/2026, que substitui a D4): quando os dois destinos do mesmo
 * canal estão nos alvos, são DOIS ENVIOS, um para cada destino, cada um com o seu texto. Nenhuma entrega nasce
 * SKIPPED por esse motivo. (O YouTube classifica sozinho como Short todo vídeo vertical de até 3 minutos; a tela
 * avisa que, nesse caso, os dois envios aparecem como Shorts no canal.)
 *
 * VARIAÇÃO POR PERFIL (decisão P2; desligada por padrão): com `varyTextPerProfile = true`, a API pede à IA uma
 * versão diferente do texto de cada destino para CADA perfil (mesma mensagem, redação diferente, dentro dos limites
 * da rede) e grava em cada entrega (`targets[].text`). Destino com um só perfil usa o próprio texto do destino
 * (`text = null`). Sem chave da IA: 409 PROVIDER_NOT_CONFIGURED; IA fora do ar: 503 AI_UNAVAILABLE; nada é criado.
 * Ao ALTERAR o texto de um destino de uma publicação agendada com variação, as versões daquele destino são refeitas.
 *
 * INTERVALO ENTRE PERFIS (decisão P2; 0 = todos ao mesmo tempo, o padrão): com `staggerMinutes = N`, os perfis da
 * MESMA REDE saem escalonados — o 1º no horário da publicação, o 2º N minutos depois, o 3º 2N minutos depois... (na
 * ordem em que os alvos foram enviados; redes diferentes andam em paralelo). Vale para "agora" e para agendadas; ao
 * mudar o horário de uma agendada, o escalonamento é mantido. `dueAt` de cada entrega mostra a hora prevista.
 *
 * FACEBOOK ACIMA DE 90 SEGUNDOS (decisão P8): o destino FACEBOOK_REELS publica como Reel até 90 s; vídeo mais longo
 * sai como VÍDEO COMUM da Página, pelo mesmo destino (a tela avisa antes de publicar).
 *
 * ACOMPANHAR (RF-14): cada entrega mostra a situação, o grupo (na fila | publicado | com erro), o motivo do erro
 * e, quando publicada, o link do post. As mudanças chegam pelos eventos `target.updated` e `publication.updated`
 * do tempo real.
 *
 * REENVIAR (RF-15): recoloca na fila apenas entregas FAILED (NOTHING_TO_RETRY se não houver). Entrega cujo erro foi
 * conexão expirada só volta depois de reconectar (CONNECTION_EXPIRED com `meta.profiles`). Perfil DESLIGADO na aba
 * Conexões depois de a publicação ser criada: a entrega falha com o motivo ("ligue o perfil e reenvie").
 * `retry-failed` com falhas misturadas: as que podem voltar são reenviadas (200, com a publicação atualizada) e as
 * de conexão expirada continuam FAILED; só responde CONNECTION_EXPIRED quando NENHUMA pôde ser reenviada.
 *
 * REUTILIZAR (RF-25): é ação da tela — abre Publicar com o vídeo (`media.id`) e o texto-base já preenchidos.
 */

export const MAX_ITEMS_PER_REQUEST = 20;
export const MAX_TARGETS_PER_REQUEST = 500;
export const BASE_TEXT_MAX = 5000;
/** Teto do intervalo entre perfis da mesma rede (decisão P2). */
export const MAX_STAGGER_MINUTES = 120;

// ── Opções por destino ──────────────────────────────────────────────────────
export const YOUTUBE_PRIVACY_STATUSES = ['public', 'unlisted', 'private'] as const;
export const YOUTUBE_PRIVACY_LABELS: Record<(typeof YOUTUBE_PRIVACY_STATUSES)[number], string> = {
  public: 'Público',
  unlisted: 'Não listado',
  private: 'Privado',
};

/**
 * TikTok (decisão D15): o vídeo vai como RASCUNHO para a caixa de entrada da conta, e a pessoa conclui o post no
 * aplicativo do TikTok, onde escolhe legenda, privacidade e interações. O envio como rascunho não aceita nenhuma
 * dessas opções, então o destino não tem opções. Opções antigas gravadas em entregas são ignoradas.
 */
export const tiktokOptionsSchema = z.object({});
export type TiktokOptions = z.infer<typeof tiktokOptionsSchema>;

export const youtubeOptionsSchema = z.object({
  privacyStatus: z.enum(YOUTUBE_PRIVACY_STATUSES).default('public'),
  /** O YouTube exige a declaração "feito para crianças". */
  madeForKids: z.boolean().default(false),
  /** Categoria do YouTube (padrão 22 = Pessoas e blogs). */
  categoryId: z.string().trim().regex(/^\d+$/).default('22'),
  notifySubscribers: z.boolean().default(true),
  /** Conteúdo alterado ou sintético que parece real. */
  containsSyntheticMedia: z.boolean().default(false),
  /** Promoção paga (parceria, patrocínio). O YouTube exige a declaração explícita, mesmo quando é "não". */
  paidProductPlacement: z.boolean().default(false),
});
export type YoutubeOptions = z.infer<typeof youtubeOptionsSchema>;

export const instagramOptionsSchema = z.object({
  /** Mostrar o Reel também no feed do perfil. */
  shareToFeed: z.boolean().default(true),
});
export type InstagramOptions = z.infer<typeof instagramOptionsSchema>;

export const facebookOptionsSchema = z.object({});
export type FacebookOptions = z.infer<typeof facebookOptionsSchema>;

/** Opções completas de cada destino: é por este schema que passam as opções EFETIVAS de uma entrega. */
export const DESTINATION_OPTIONS_SCHEMAS = {
  INSTAGRAM_REELS: instagramOptionsSchema,
  TIKTOK_VIDEO: tiktokOptionsSchema,
  FACEBOOK_REELS: facebookOptionsSchema,
  YOUTUBE_VIDEO: youtubeOptionsSchema,
  YOUTUBE_SHORTS: youtubeOptionsSchema,
} as const;
// Opções do TikTok e do Facebook são o mesmo tipo vazio: o primeiro já está coberto por `FacebookOptions`.
export type DestinationOptions = YoutubeOptions | InstagramOptions | FacebookOptions;

/** Mesmas opções com tudo opcional: valida um PEDAÇO (o que vem no texto do destino ou no alvo). */
const DESTINATION_OPTIONS_PARTIAL_SCHEMAS = {
  INSTAGRAM_REELS: instagramOptionsSchema.partial(),
  TIKTOK_VIDEO: tiktokOptionsSchema.partial(),
  FACEBOOK_REELS: facebookOptionsSchema.partial(),
  YOUTUBE_VIDEO: youtubeOptionsSchema.partial(),
  YOUTUBE_SHORTS: youtubeOptionsSchema.partial(),
} as const;

const optionsRecordSchema = z.record(z.string(), z.unknown());
type OptionsRecord = z.infer<typeof optionsRecordSchema>;

function refinePartialOptions(
  value: { destination: Destination; options?: OptionsRecord | undefined },
  ctx: z.RefinementCtx,
): void {
  const parsed = DESTINATION_OPTIONS_PARTIAL_SCHEMAS[value.destination].safeParse(value.options ?? {});
  if (parsed.success) return;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: 'custom', path: ['options', ...issue.path], message: issue.message });
  }
}

export type ResolvedTargetOptions =
  | { success: true; options: DestinationOptions }
  | { success: false; issues: { path: PropertyKey[]; message: string }[] };

/**
 * Opções EFETIVAS de uma entrega: as do destino (texto) com as do alvo por cima, com os padrões aplicados.
 * É o que o adaptador da rede recebe e o que a resposta mostra em cada entrega.
 */
export function resolveTargetOptions(
  destination: Destination,
  textOptions: OptionsRecord | null | undefined,
  targetOptions: OptionsRecord | null | undefined,
): ResolvedTargetOptions {
  const parsed = DESTINATION_OPTIONS_SCHEMAS[destination].safeParse({
    ...(textOptions ?? {}),
    ...(targetOptions ?? {}),
  });
  if (parsed.success) return { success: true, options: parsed.data };
  return {
    success: false,
    issues: parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
  };
}

// ── Texto por destino ───────────────────────────────────────────────────────
export const baseTextSchema = z
  .string({ error: 'Escreva o texto-base' })
  .trim()
  .min(1, 'Escreva o texto-base')
  .max(BASE_TEXT_MAX, 'Texto-base muito longo');

/** Texto final de um destino. Limites de tamanho por rede conferidos na API (platforms.ts). */
export const destinationTextInputSchema = z
  .object({
    destination: destinationSchema,
    /** Só YouTube e Shorts (obrigatório neles). */
    title: z.string().trim().max(200).nullable().default(null),
    /** Legenda ou descrição, já com as hashtags. */
    body: z.string().trim().max(10_000),
    /** Opções do destino, para todos os perfis dele; ausente = padrões. Um alvo pode trazer as suas por cima. */
    options: optionsRecordSchema.optional(),
    /** O texto veio da IA (true) ou foi copiado/escrito à mão (false). */
    aiGenerated: z.boolean().default(false),
    /** O usuário alterou o texto depois de gerado. */
    edited: z.boolean().default(false),
  })
  .superRefine(refinePartialOptions);
export type DestinationTextInput = z.infer<typeof destinationTextInputSchema>;

export const destinationTextSchema = z.object({
  destination: destinationSchema,
  title: z.string().nullable(),
  body: z.string(),
  options: optionsRecordSchema,
  aiGenerated: z.boolean(),
  edited: z.boolean(),
});
export type DestinationText = z.infer<typeof destinationTextSchema>;

// ── Adaptação por IA (RF-09, RF-10) ─────────────────────────────────────────
/**
 * Sem chave de IA no servidor: responde 200 com o texto-base copiado para cada destino e `aiGenerated = false`
 * (para YouTube, o título é a primeira linha do texto, cortada no limite). Com a IA fora do ar: 503 AI_UNAVAILABLE,
 * e a tela oferece copiar o texto-base.
 */
export const adaptTextRequestSchema = z.object({
  baseText: baseTextSchema,
  destinations: z
    .array(destinationSchema)
    .min(1, 'Escolha ao menos um destino')
    .refine((items) => new Set(items).size === items.length, { error: 'Destino repetido' }),
  /** Orientação opcional de tom/voz ("descontraído, sem emojis", "foco em chamada para ação"...). */
  guidance: z.string().trim().max(500).optional(),
});
export type AdaptTextRequest = z.infer<typeof adaptTextRequestSchema>;

export const adaptedTextSchema = z.object({
  destination: destinationSchema,
  title: z.string().nullable(),
  body: z.string(),
  /**
   * Este texto veio da IA? A API sempre informa. Pode ser false com `aiGenerated = true` na resposta: quando a IA
   * não entrega um dos destinos, ele recebe a cópia do texto-base. Ausente (cliente antigo) = vale o da resposta.
   */
  aiGenerated: z.boolean().optional(),
});
export type AdaptedText = z.infer<typeof adaptedTextSchema>;

export const adaptTextResponseSchema = z.object({
  texts: z.array(adaptedTextSchema),
  /** Ao menos um dos textos veio da IA. */
  aiGenerated: z.boolean(),
  /** Modelo usado (null quando o texto foi apenas copiado). */
  model: z.string().nullable(),
});
export type AdaptTextResponse = z.infer<typeof adaptTextResponseSchema>;

// ── Criar ───────────────────────────────────────────────────────────────────
export const publicationItemInputSchema = z.object({
  mediaAssetId: idSchema,
  baseText: baseTextSchema,
  texts: z
    .array(destinationTextInputSchema)
    .min(1)
    .refine((items) => new Set(items.map((item) => item.destination)).size === items.length, {
      error: 'Há mais de um texto para o mesmo destino',
    }),
});
export type PublicationItemInput = z.infer<typeof publicationItemInputSchema>;

export const targetInputSchema = z
  .object({
    profileId: idSchema,
    destination: destinationSchema,
    /** Opções só deste perfil, por cima das do destino. No TikTok, a privacidade vem sempre aqui. */
    options: optionsRecordSchema.optional(),
  })
  .superRefine(refinePartialOptions);
export type TargetInput = z.infer<typeof targetInputSchema>;

export const createPublicationsRequestSchema = z
  .object({
    items: z
      .array(publicationItemInputSchema)
      .min(1, 'Envie ao menos um vídeo')
      .max(MAX_ITEMS_PER_REQUEST, `Envie no máximo ${MAX_ITEMS_PER_REQUEST} vídeos por vez`),
    targets: z
      .array(targetInputSchema)
      .min(1, 'Selecione ao menos um perfil')
      .max(MAX_TARGETS_PER_REQUEST, 'Perfis demais em uma única publicação'),
    mode: publicationModeSchema,
    scheduledAt: isoDateTimeInputSchema.optional(),
    /** Texto diferente para cada perfil, gerado pela IA (decisão P2). */
    varyTextPerProfile: z.boolean().default(false),
    /** Minutos entre perfis da mesma rede (decisão P2). 0 = todos ao mesmo tempo. */
    staggerMinutes: z
      .number()
      .int()
      .min(0)
      .max(MAX_STAGGER_MINUTES, `O intervalo pode ser de até ${MAX_STAGGER_MINUTES} minutos`)
      .default(0),
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'SCHEDULED' && !value.scheduledAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['scheduledAt'],
        message: 'Informe a data e a hora do agendamento',
      });
    }
    const seen = new Set<string>();
    value.targets.forEach((target, index) => {
      const key = `${target.profileId}:${target.destination}`;
      if (seen.has(key))
        ctx.addIssue({ code: 'custom', path: ['targets', index], message: 'Perfil repetido' });
      seen.add(key);
      // As opções efetivas (destino + alvo) precisam fechar para cada vídeo; basta apontar o primeiro problema.
      for (const item of value.items) {
        const text = item.texts.find((entry) => entry.destination === target.destination);
        if (!text) continue; // texto ausente é conferido pela API (TEXT_MISSING)
        const resolved = resolveTargetOptions(target.destination, text.options, target.options);
        if (resolved.success) continue;
        for (const issue of resolved.issues) {
          ctx.addIssue({
            code: 'custom',
            path: ['targets', index, 'options', ...issue.path],
            message: issue.message,
          });
        }
        break;
      }
    });
  });
export type CreatePublicationsRequest = z.infer<typeof createPublicationsRequestSchema>;

// ── Ler ─────────────────────────────────────────────────────────────────────
export const targetCountsSchema = z.object({
  total: z.number().int(),
  /** Agendadas, na fila, publicando ou aguardando limite. */
  queue: z.number().int(),
  published: z.number().int(),
  failed: z.number().int(),
  /** Canceladas ou não enviadas de propósito. */
  other: z.number().int(),
});
export type TargetCounts = z.infer<typeof targetCountsSchema>;

export const publicationMediaSchema = z.object({
  id: idSchema,
  originalName: z.string(),
  thumbnailUrl: z.string().nullable(),
  contentUrl: z.string(),
  durationMs: z.number().int().nullable(),
  /** Arquivo removido para liberar espaço (ver `MediaAsset.purgedAt`): não dá para reproduzir nem reutilizar. */
  purgedAt: isoDateTimeSchema.nullable().optional(),
});

/** Totais acumulados coletados até agora (null = nenhuma rede forneceu ainda). */
export const publicationMetricsSchema = z.object({
  views: z.number().int().nullable(),
  likes: z.number().int().nullable(),
  comments: z.number().int().nullable(),
  shares: z.number().int().nullable(),
  saves: z.number().int().nullable(),
  updatedAt: isoDateTimeSchema.nullable(),
});
export type PublicationMetrics = z.infer<typeof publicationMetricsSchema>;

export const publicationSchema = z.object({
  id: idSchema,
  batchId: idSchema.nullable(),
  baseText: z.string(),
  mode: publicationModeSchema,
  scheduledAt: isoDateTimeSchema.nullable(),
  status: publicationStatusSchema,
  /** Decisão P2. A API sempre preenche (ausente em cliente antigo = desligado). */
  varyTextPerProfile: z.boolean().optional(),
  staggerMinutes: z.number().int().optional(),
  media: publicationMediaSchema,
  /** Destinos presentes nas entregas. */
  destinations: z.array(destinationSchema),
  counts: targetCountsSchema,
  metrics: publicationMetricsSchema,
  createdByName: z.string(),
  createdAt: isoDateTimeSchema,
  firstPublishedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
});
export type Publication = z.infer<typeof publicationSchema>;

export const targetProfileSchema = z.object({
  id: idSchema,
  kind: profileKindSchema,
  network: networkSchema,
  name: z.string(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  blockId: idSchema.nullable(),
  blockName: z.string().nullable(),
});

export const publicationTargetSchema = z.object({
  id: idSchema,
  destination: destinationSchema,
  profile: targetProfileSchema,
  status: targetStatusSchema,
  /** Quando vai (ou volta) para a fila: horário agendado, próxima tentativa ou liberação do limite. */
  dueAt: isoDateTimeSchema,
  attempts: z.number().int(),
  errorKind: errorKindSchema.nullable(),
  /**
   * Código curto do erro, para a tela distinguir casos do mesmo tipo (ex.: PROFILE_DISABLED dentro de PERMISSION).
   * Pode ser um código do Octopus ou o que a rede devolveu; não é texto para o usuário. A API sempre preenche.
   */
  errorCode: z.string().nullable().optional(),
  /** Motivo legível (RF-14). */
  errorMessage: z.string().nullable(),
  skippedReason: z.string().nullable(),
  publishedAt: isoDateTimeSchema.nullable(),
  /** Quando a entrega chegou a uma situação final (publicada, com erro, cancelada, não enviada). A API sempre preenche. */
  finishedAt: isoDateTimeSchema.nullable().optional(),
  /** Link do post na rede (RF-23). */
  permalink: z.string().nullable(),
  /** Opções efetivas desta entrega (as do destino com as do perfil por cima). */
  options: optionsRecordSchema,
  /**
   * Texto próprio deste perfil (variação por perfil, decisão P2); null = vale o texto do destino. A API sempre
   * preenche.
   */
  text: z.object({ title: z.string().nullable(), body: z.string() }).nullable().optional(),
  metrics: publicationMetricsSchema,
});
export type PublicationTarget = z.infer<typeof publicationTargetSchema>;

export const publicationDetailSchema = publicationSchema.extend({
  texts: z.array(destinationTextSchema),
  targets: z.array(publicationTargetSchema),
});
export type PublicationDetail = z.infer<typeof publicationDetailSchema>;

export const createPublicationsResponseSchema = z.object({
  batchId: idSchema,
  publications: z.array(publicationDetailSchema),
});
export type CreatePublicationsResponse = z.infer<typeof createPublicationsResponseSchema>;

export const publicationBatchResponseSchema = z.object({
  batchId: idSchema,
  publications: z.array(publicationDetailSchema),
});
export type PublicationBatchResponse = z.infer<typeof publicationBatchResponseSchema>;

// ── Listar (Biblioteca: RF-22, RF-24) ───────────────────────────────────────
export const publicationListQuerySchema = pageQuerySchema.extend({
  /** Busca no texto-base e no nome do arquivo. */
  search: z.string().trim().max(120).optional(),
  status: publicationStatusSchema.optional(),
  /** Dias de Brasília, inclusive; pela data de criação. */
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
  destination: destinationSchema.optional(),
  profileId: idSchema.optional(),
  mediaAssetId: idSchema.optional(),
});
export type PublicationListQuery = z.infer<typeof publicationListQuerySchema>;

export const publicationListResponseSchema = paginatedSchema(publicationSchema);
export type PublicationListResponse = z.infer<typeof publicationListResponseSchema>;

// ── Alterar agendada ────────────────────────────────────────────────────────
export const updatePublicationRequestSchema = z
  .object({
    scheduledAt: isoDateTimeInputSchema.optional(),
    /** Substitui o texto dos destinos informados (os demais ficam como estão). */
    texts: z.array(destinationTextInputSchema).min(1).optional(),
  })
  .refine((value) => value.scheduledAt !== undefined || value.texts !== undefined, {
    error: 'Informe o que deseja alterar',
  });
export type UpdatePublicationRequest = z.infer<typeof updatePublicationRequestSchema>;

// ── Detalhes dos erros (`meta`) ─────────────────────────────────────────────
// O que a API coloca em `meta` nos erros desta área, para a tela apontar exatamente o que corrigir.
export const TARGET_INVALID_REASONS = [
  'NOT_FOUND', // perfil inexistente ou de outra área de trabalho
  'DISCONNECTED', // perfil desconectado
  'DISABLED', // perfil desligado na aba Conexões
  'CONNECTION_INACTIVE', // conexão ou perfil expirado/com erro: reconectar
  'DESTINATION_NOT_SUPPORTED', // o tipo do perfil não publica neste destino
] as const;
export type TargetInvalidReason = (typeof TARGET_INVALID_REASONS)[number];

/** 422 TARGET_INVALID */
export const targetInvalidMetaSchema = z.object({
  targets: z.array(
    z.object({
      profileId: idSchema,
      destination: destinationSchema,
      reason: z.enum(TARGET_INVALID_REASONS),
      /** pt-BR, pronto para exibição. */
      message: z.string(),
      profileName: z.string().optional(),
    }),
  ),
});
export type TargetInvalidMeta = z.infer<typeof targetInvalidMetaSchema>;

/** 422 TEXT_MISSING — `index` é a posição do vídeo em `items`. */
export const textMissingMetaSchema = z.object({
  destinations: z.array(destinationSchema),
  items: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      mediaAssetId: idSchema,
      destinations: z.array(destinationSchema),
    }),
  ),
});
export type TextMissingMeta = z.infer<typeof textMissingMetaSchema>;

/** 422 TEXT_TOO_LONG */
export const textTooLongMetaSchema = z.object({
  destination: destinationSchema,
  field: z.enum(['title', 'body']),
  limit: z.number().int().nullable(),
  unit: z.enum(['chars', 'bytes']),
});
export type TextTooLongMeta = z.infer<typeof textTooLongMetaSchema>;

/** 422 MEDIA_INVALID — o vídeo não cabe nas regras de um destino (duração, tamanho). */
export const mediaInvalidMetaSchema = z.object({
  media: z.array(
    z.object({ mediaAssetId: idSchema, destination: destinationSchema, reasons: z.array(z.string()) }),
  ),
});
export type MediaInvalidMeta = z.infer<typeof mediaInvalidMetaSchema>;

/** 409 MEDIA_NOT_READY (ao criar a publicação) */
export const mediaNotReadyMetaSchema = z.object({
  media: z.array(z.object({ mediaAssetId: idSchema, status: mediaStatusSchema })),
});
export type MediaNotReadyMeta = z.infer<typeof mediaNotReadyMetaSchema>;

/** 409 CONNECTION_EXPIRED (ao reenviar): perfis que precisam ser reconectados antes. */
export const connectionExpiredMetaSchema = z.object({
  profiles: z.array(z.object({ id: idSchema, name: z.string(), network: networkSchema, reason: z.string() })),
});
export type ConnectionExpiredMeta = z.infer<typeof connectionExpiredMetaSchema>;
