import { z } from 'zod';
import {
  connectionStatusSchema,
  destinationSchema,
  MAX_FACEBOOK_PAGES_PER_BLOCK,
  networkSchema,
  profileKindSchema,
} from '../enums.js';
import { idSchema, isoDateTimeSchema } from '../fields.js';

/**
 * CONEXÕES — aba Conexões (RF-16 a RF-21, RN-02). Tudo dentro da área de trabalho ativa.
 *
 *   GET    /blocks                                      ALL → BlockListResponse (blocos com suas conexões e perfis)
 *   POST   /blocks                                      ALL → 201 Block
 *   PATCH  /blocks/:id                                  ALL → Block            (nome e/ou posição)
 *   DELETE /blocks/:id                                  ALL → 204              (desconecta as contas do bloco)
 *
 *   POST   /blocks/:id/connections/:network/authorize   ALL → AuthorizeResponse (endereço do login oficial da rede)
 *   GET    /oauth/:network/callback                     público → 302 para o front (ver OAUTH_RETURN_PATH)
 *   POST   /connections/:id/reconnect                   ALL → AuthorizeResponse (RF-20; mesmo fluxo de login)
 *   POST   /connections/:id/check                       ALL → Connection        (consulta a rede agora e atualiza a situação)
 *   DELETE /connections/:id                             ALL → 204              (RF-21)
 *
 *   GET    /connections/:id/facebook-pages              ALL → FacebookPagesResponse (fanpages que a conta administra)
 *   PUT    /connections/:id/facebook-pages              ALL → Connection        (RF-17: escolhe até 5)
 *        (as idas à rede têm teto por conexão: `check` dentro do intervalo mínimo devolve a situação já gravada; a
 *         lista de fanpages pode vir de cache curto; além do teto, as duas rotas de fanpages respondem 429
 *         RATE_LIMITED com `retryAfterSeconds`)
 *
 *   GET    /profiles                                    ALL → ProfileListResponse (lista plana para escolher destinos)
 *   PATCH  /profiles/:id                                ALL → Profile           (ligar/desligar na seleção de destinos)
 *
 * `:network` na URL é o nome da rede em minúsculas: facebook | instagram | tiktok | youtube.
 *
 * LOGIN OFICIAL (RF-19): `authorize` devolve o endereço da tela de consentimento da rede; o navegador vai para lá.
 * A rede devolve o usuário em /oauth/:network/callback. A rota é pública porque o cookie de sessão (SameSite=Strict)
 * não acompanha uma navegação que vem do site da rede; ela é protegida por: `state` de uso único, guardado no
 * servidor por 10 minutos junto com a sessão, o usuário, a área e o bloco que iniciaram; e um cookie próprio do
 * fluxo (HttpOnly, SameSite=Lax, 10 minutos) que prende o retorno ao MESMO navegador que pediu o login — sem ele,
 * alguém poderia induzir outra pessoa a conectar a conta dela na área de quem montou o link. A sessão que iniciou
 * precisa continuar válida. A API troca o código por tokens, grava-os CIFRADOS, cria/atualiza a conexão e os
 * perfis, e redireciona o navegador para o front:
 *     `${APP_URL}${OAUTH_RETURN_PATH}?bloco=<blockId>&rede=<network>&resultado=ok`
 *     `${APP_URL}${OAUTH_RETURN_PATH}?bloco=<blockId>&rede=<network>&resultado=erro&codigo=<ErrorCode>`
 * `rede` vai em minúsculas, como na URL. `bloco` só aparece quando o retorno foi validado (com `state` inválido ou
 * vencido não há bloco a informar). Códigos possíveis em `codigo`: OAUTH_STATE_INVALID (retorno inválido, vencido
 * ou de outro navegador), OAUTH_DENIED (o usuário negou o acesso na rede), NETWORK_ALREADY_CONNECTED,
 * ACCOUNT_IN_ANOTHER_BLOCK, CONFLICT (reconexão com outra conta), SINGLE_ACCOUNT_REQUIRED (Instagram: o login liberou
 * nenhuma ou mais de uma conta nova), PROVIDER_NOT_CONFIGURED, NOT_FOUND (bloco ou
 * conexão apagados durante o login), CONNECTION_EXPIRED (a rede recusou a autorização recém-concedida: basta
 * tentar de novo) e PROVIDER_ERROR (a rede respondeu com erro).
 * O Octopus nunca vê nem guarda a senha do usuário na rede.
 *
 * REGRAS
 *  - Uma conta por rede em cada bloco (NETWORK_ALREADY_CONNECTED); a mesma conta não entra em dois blocos da área
 *    (ACCOUNT_IN_ANOTHER_BLOCK).
 *  - Instagram, TikTok e YouTube: a conexão já nasce com seu único perfil. O canal do YouTube atende os destinos
 *    YOUTUBE_VIDEO e YOUTUBE_SHORTS (RF-18).
 *  - Facebook: a conexão nasce sem perfis; o usuário escolhe até 5 fanpages (TOO_MANY_PAGES, com `meta.max`; quem
 *    confere a quantidade é o serviço, não o schema do corpo). RN-02: uma fanpage pertence a um único bloco
 *    (PAGE_IN_ANOTHER_BLOCK, com `meta.pages` no formato de `pageConflictSchema`).
 *  - Reconectar exige entrar com a MESMA conta da rede; outra conta devolve ACCOUNT_IN_ANOTHER_BLOCK ou CONFLICT.
 *  - Desconectar apaga os tokens. Os perfis continuam existindo, desligados (`connected: false`), para o histórico
 *    de publicações e métricas não se perder; ao reconectar, o mesmo perfil volta. `connection.profiles` traz só os
 *    perfis ligados àquela conexão (fanpage retirada da escolha deixa a lista).
 *  - Situação (RF-20): ACTIVE, EXPIRED (precisa reconectar) ou ERROR, com `statusReason` legível.
 *  - Facebook: quem publica é o token de cada fanpage, que não vence. O acesso da CONTA (cerca de 60 dias) só
 *    serve para listar e escolher fanpages: quando ele vence, a conexão continua ACTIVE, `accountAccessExpired`
 *    passa a true e as rotas de fanpages respondem CONNECTION_EXPIRED (reconectar para alterar as fanpages).
 *    `reconnectBy` é null.
 *  - Tempo real: toda mudança em bloco, conexão ou perfil emite `connection.updated` (com `network` null quando a
 *    mudança é só do bloco: criado, renomeado, reordenado).
 *  - Rede sem credenciais de aplicativo no servidor: PROVIDER_NOT_CONFIGURED (a tela mostra "não configurada").
 *  - Tokens NUNCA aparecem em nenhuma resposta.
 */

/** Caminho do front para onde o retorno do OAuth redireciona. */
export const OAUTH_RETURN_PATH = '/conexoes';

/** Rede na URL (minúsculas). */
export const networkParamSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(networkSchema);

// ── Perfis ──────────────────────────────────────────────────────────────────
export const profileSchema = z.object({
  id: idSchema,
  /** null quando o perfil está desconectado (bloco removido ou conta desconectada). */
  blockId: idSchema.nullable(),
  blockName: z.string().nullable(),
  connectionId: idSchema.nullable(),
  kind: profileKindSchema,
  network: networkSchema,
  name: z.string(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** Endereço público do perfil na rede. */
  url: z.string().nullable(),
  status: connectionStatusSchema,
  statusReason: z.string().nullable(),
  /** false = desligado pelo usuário: não aparece na seleção de destinos. */
  enabled: z.boolean(),
  /** true enquanto houver conta conectada por trás do perfil. */
  connected: z.boolean(),
  followerCount: z.number().int().nullable(),
  /** Destinos que o perfil aceita (o canal do YouTube aceita dois). */
  destinations: z.array(destinationSchema),
});
export type Profile = z.infer<typeof profileSchema>;

export const profileListQuerySchema = z.object({
  network: networkSchema.optional(),
  blockId: idSchema.optional(),
  /** true (padrão) = só perfis conectados, ligados e com conexão ativa: os que podem receber publicação agora. */
  onlyAvailable: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
});
export type ProfileListQuery = z.infer<typeof profileListQuerySchema>;

export const profileListResponseSchema = z.object({ items: z.array(profileSchema) });
export type ProfileListResponse = z.infer<typeof profileListResponseSchema>;

export const updateProfileRequestSchema = z.object({ enabled: z.boolean() });
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

// ── Conexões ────────────────────────────────────────────────────────────────
export const connectionSchema = z.object({
  id: idSchema,
  blockId: idSchema,
  network: networkSchema,
  displayName: z.string(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  status: connectionStatusSchema,
  statusReason: z.string().nullable(),
  /** Permissões concedidas pelo usuário na rede. */
  scopes: z.array(z.string()),
  /**
   * Quando o acesso deixa de poder ser renovado sozinho e o usuário terá de reconectar (null = a rede não informa
   * ou não expira). A renovação automática do token de acesso acontece antes, sem ação do usuário (RNF-02).
   */
  reconnectBy: isoDateTimeSchema.nullable(),
  connectedAt: isoDateTimeSchema,
  lastCheckedAt: isoDateTimeSchema.nullable(),
  /**
   * Só Facebook: o acesso da CONTA venceu ou foi recusado. As fanpages já escolhidas continuam publicando; para
   * listar ou trocar fanpages é preciso reconectar. A tela avisa sem tom de erro. Sempre false nas outras redes.
   */
  accountAccessExpired: z.boolean().default(false),
  /** 1 perfil para Instagram/TikTok/YouTube; de 0 a 5 fanpages para Facebook. */
  profiles: z.array(profileSchema),
});
export type Connection = z.infer<typeof connectionSchema>;

export const authorizeResponseSchema = z.object({
  /** Endereço do login oficial da rede: o navegador deve ir para ele (location.assign). */
  authorizeUrl: z.string(),
});
export type AuthorizeResponse = z.infer<typeof authorizeResponseSchema>;

// ── Blocos ──────────────────────────────────────────────────────────────────
export const blockNameSchema = z
  .string({ error: 'Informe o nome do bloco' })
  .trim()
  .min(1, 'Informe o nome do bloco')
  .max(60, 'Nome muito longo');

export const blockSchema = z.object({
  id: idSchema,
  name: z.string(),
  position: z.number().int(),
  createdAt: isoDateTimeSchema,
  /** Conexões existentes (no máximo uma por rede). Rede ausente = ainda não conectada. */
  connections: z.array(connectionSchema),
});
export type Block = z.infer<typeof blockSchema>;

export const blockListResponseSchema = z.object({
  items: z.array(blockSchema),
  totals: z.object({
    blocks: z.number().int(),
    /** Perfis que podem receber publicação agora. */
    profilesAvailable: z.number().int(),
    /** Conexões EXPIRED ou ERROR (pedem atenção). */
    connectionsNeedingAttention: z.number().int(),
  }),
});
export type BlockListResponse = z.infer<typeof blockListResponseSchema>;

export const createBlockRequestSchema = z.object({ name: blockNameSchema });
export type CreateBlockRequest = z.infer<typeof createBlockRequestSchema>;

export const updateBlockRequestSchema = z
  .object({ name: blockNameSchema.optional(), position: z.number().int().min(0).optional() })
  .refine((value) => value.name !== undefined || value.position !== undefined, {
    error: 'Informe o que deseja alterar',
  });
export type UpdateBlockRequest = z.infer<typeof updateBlockRequestSchema>;

// ── Fanpages do Facebook ────────────────────────────────────────────────────
export const facebookPageOptionSchema = z.object({
  /** Identificador da Página no Facebook. */
  externalId: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  category: z.string().nullable(),
  /** Já escolhida neste bloco. */
  selected: z.boolean(),
  /** RN-02: preenchido quando a Página já pertence a outro bloco (não pode ser escolhida aqui). */
  inOtherBlock: z.object({ id: idSchema, name: z.string() }).nullable(),
  /** false quando a conta não tem permissão para publicar nesta Página (a tela explica e desabilita). */
  canPublish: z.boolean(),
});
export type FacebookPageOption = z.infer<typeof facebookPageOptionSchema>;

export const facebookPagesResponseSchema = z.object({
  items: z.array(facebookPageOptionSchema),
  max: z.literal(MAX_FACEBOOK_PAGES_PER_BLOCK),
});
export type FacebookPagesResponse = z.infer<typeof facebookPagesResponseSchema>;

export const selectFacebookPagesRequestSchema = z.object({
  /**
   * Lista COMPLETA das fanpages do bloco (as que saírem da lista são desligadas). Mais de
   * MAX_FACEBOOK_PAGES_PER_BLOCK: a API responde TOO_MANY_PAGES (o teto de 100 aqui é só proteção do corpo).
   */
  pageIds: z
    .array(z.string().trim().min(1).max(64))
    .max(100, 'Fanpages demais')
    .refine((ids) => new Set(ids).size === ids.length, { error: 'Fanpage repetida' }),
});
export type SelectFacebookPagesRequest = z.infer<typeof selectFacebookPagesRequestSchema>;

/** Item de `meta.pages` no erro PAGE_IN_ANOTHER_BLOCK: a fanpage pedida e o bloco que já a tem (RN-02). */
export const pageConflictSchema = z.object({
  externalId: z.string(),
  name: z.string(),
  /** null quando o bloco dono não pôde ser identificado. */
  block: z.object({ id: idSchema, name: z.string() }).nullable(),
});
export type PageConflict = z.infer<typeof pageConflictSchema>;
