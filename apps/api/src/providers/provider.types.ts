import type { Readable } from 'node:stream';
import type { Destination, DestinationOptions, ErrorKind, Network, ProfileKind } from '@octopus/shared';

/**
 * INTERFACE COM AS REDES — a costura entre o Octopus e Instagram, Facebook, TikTok e YouTube.
 *
 * Pertence à coordenação: os agentes implementam e consomem; se faltar algo, relatam.
 *
 * Três capacidades por rede, entregues em ondas diferentes:
 *   OAuthProvider   (Onda 2) login oficial, tokens, conta e perfis
 *   PublishAdapter  (Onda 3) envio do vídeo em um destino
 *   MetricsAdapter  (Onda 4) números de um post e de um perfil
 * Cada uma tem um registro injetável (classes abstratas no fim do arquivo). Com PROVIDERS_SIMULATION=true os
 * registros devolvem as implementações de simulação para as quatro redes.
 *
 * REGRAS PARA QUEM IMPLEMENTA
 *  - Só APIs oficiais, conforme docs/integracoes.md.
 *  - Todo erro da rede vira `ProviderError` com o tipo certo: é o tipo que decide o que o worker faz.
 *  - Mensagens de erro em pt-BR, legíveis para o usuário final, SEM tokens, códigos de autorização ou URLs assinadas.
 *  - Nunca registrar tokens em log.
 */

// ── Erros ───────────────────────────────────────────────────────────────────
export interface ProviderErrorOptions {
  /** Código/subcódigo devolvido pela rede (para diagnóstico e para a coluna errorCode). */
  code?: string;
  /** Quando a rede diz em quanto tempo dá para tentar de novo (limites). */
  retryAfterSeconds?: number;
  httpStatus?: number;
  cause?: unknown;
}

/**
 * Erro de uma rede, já classificado:
 *   TRANSIENT   falha passageira (rede, 5xx, tempo esgotado)   → nova tentativa com espera crescente
 *   RATE_LIMIT  limite da plataforma atingido                  → espera `retryAfterSeconds` (ou o padrão da rede)
 *   AUTH        token inválido, expirado ou revogado           → conexão marcada EXPIRED; usuário reconecta
 *   CONTENT     a rede recusou o vídeo ou o texto              → erro definitivo, com o motivo
 *   PERMISSION  falta permissão/escopo ou papel na Página      → erro definitivo; conexão marcada ERROR
 *   UNKNOWN     não classificado                               → erro definitivo; registrar o corpo (sem segredos)
 */
export class ProviderError extends Error {
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  readonly httpStatus?: number;

  constructor(
    readonly kind: ErrorKind,
    message: string,
    options: ProviderErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.httpStatus = options.httpStatus;
  }
}

// ── OAuth (Onda 2) ──────────────────────────────────────────────────────────
export interface TokenSet {
  accessToken: string;
  /** null quando a rede não usa refresh token (o próprio token de longa duração é renovado). */
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  /**
   * Prazo FIXO depois do qual o usuário precisa reconectar, quando a rede impõe um (refresh token do TikTok:
   * 180 dias). null quando o acesso pode ser renovado indefinidamente (Instagram, YouTube) ou não se aplica
   * (Facebook). É o que a tela mostra como "reconectar até".
   */
  refreshTokenExpiresAt: Date | null;
  /**
   * Permissões efetivamente concedidas. Em `refresh`, lista vazia = a rede não as informa na renovação: quem
   * grava mantém as que já estavam guardadas.
   */
  scopes: string[];
}

export interface ProviderProfile {
  kind: ProfileKind;
  /** Identificador do perfil na rede (id da Página, id do usuário do Instagram, open_id do TikTok, id do canal). */
  externalId: string;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  /** Endereço público do perfil. */
  url: string | null;
  followerCount: number | null;
  /** Token próprio do perfil, quando a rede usa um (token de Página do Facebook). */
  token?: { value: string; expiresAt: Date | null };
  /** false quando a conta conectada não pode publicar neste perfil. */
  canPublish?: boolean;
  category?: string | null;
  /** Dados extras para guardar em `Profile.meta` (nunca tokens). */
  meta?: Record<string, unknown>;
}

export interface ProviderAccount {
  /** Identificador da conta na rede. */
  externalId: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  /**
   * Perfis que nascem com a conexão: 1 para Instagram, TikTok e YouTube (o canal); vazio para Facebook
   * (as fanpages são listadas por `listPages` e escolhidas pelo usuário).
   */
  profiles: ProviderProfile[];
  meta?: Record<string, unknown>;
}

/** O que o sistema já sabe ao buscar a conta, para as redes em que um login pode liberar várias (Instagram). */
export interface AccountHints {
  /** Reconexão e conferência: a conta que precisa vir. */
  expectedExternalId?: string;
  /** Conexão nova: contas desta rede já ligadas a blocos da área. */
  connectedExternalIds?: readonly string[];
}

export interface OAuthProvider {
  readonly network: Network;
  /** A rede exige/aceita PKCE: o chamador gera o verificador e passa o desafio (S256). */
  readonly usesPkce: boolean;
  /** Permissões pedidas no login. */
  readonly scopes: readonly string[];

  /**
   * `accountHint`: identificador da conta esperada, informado ao RECONECTAR. Redes que aceitam usam como dica de
   * login; a simulação usa para devolver a mesma conta. Não substitui a conferência feita depois do retorno.
   */
  buildAuthorizeUrl(input: {
    state: string;
    redirectUri: string;
    codeChallenge?: string;
    accountHint?: string;
  }): string;

  /** Troca o código por tokens (já de longa duração, quando a rede tem essa etapa). */
  exchangeCode(input: { code: string; redirectUri: string; codeVerifier?: string }): Promise<TokenSet>;

  /**
   * Renova o acesso. Devolve o conjunto completo vigente (algumas redes trocam também o refresh token).
   * Lança ProviderError AUTH quando não é mais possível renovar.
   * `accessTokenExpiresAt` é a validade guardada do token atual: quem chama informa sempre que souber. Serve às
   * redes sem renovação (Instagram): o provedor devolve o conjunto atual enquanto ele vale, sem chamar a rede.
   */
  refresh(current: {
    accessToken: string;
    refreshToken: string | null;
    accessTokenExpiresAt?: Date | null;
  }): Promise<TokenSet>;

  /** Dados da conta e seus perfis. Também serve para conferir se a conexão continua válida. */
  fetchAccount(accessToken: string, hints?: AccountHints): Promise<ProviderAccount>;

  /** Só Facebook: Páginas que a conta administra, cada uma com seu token. */
  listPages?(accessToken: string): Promise<ProviderProfile[]>;

  /**
   * Só redes em que o perfil tem token próprio (Página do Facebook): confere se esse token continua válido.
   * Resolve se sim; lança ProviderError AUTH se não.
   */
  checkProfileToken?(input: { token: string; profileExternalId: string }): Promise<void>;

  /** Revoga o acesso na rede, quando ela oferece (melhor esforço; falha não impede desconectar). */
  revoke?(tokens: { accessToken: string; refreshToken: string | null }): Promise<void>;
}

// ── Publicação (Onda 3) ─────────────────────────────────────────────────────
/** Credenciais já decifradas e válidas do perfil de destino (para Página do Facebook, o token da Página). */
export interface ProfileCredentials {
  accessToken: string;
  /** Identificador do perfil na rede. */
  profileExternalId: string;
  /** Identificador da conta que fez o login. */
  accountExternalId: string;
}

export interface PublishMedia {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationMs: number;
  width: number;
  height: number;
  /** Abre o arquivo inteiro ou um intervalo de bytes (`end` inclusivo). */
  openStream(range?: { start: number; end?: number }): Promise<Readable>;
  /**
   * Endereço temporário de leitura do arquivo, para redes que BUSCAM o vídeo por URL.
   * null quando o armazenamento não oferece (driver local): o adaptador deve então enviar os bytes.
   */
  getPublicUrl(ttlSeconds: number): Promise<string | null>;
}

export interface PublishInput {
  destination: Destination;
  credentials: ProfileCredentials;
  media: PublishMedia;
  text: { title: string | null; body: string };
  /** Opções efetivas da entrega (`resolveTargetOptions`): as do destino com as do perfil por cima. */
  options: DestinationOptions;
  /**
   * Estado gravado por uma chamada anterior desta mesma entrega (null na primeira chamada). O worker NUNCA apaga
   * o estado: ele chega aqui também nas novas tentativas automáticas e no reenvio pedido pelo usuário depois de
   * um erro definitivo.
   */
  state: Record<string, unknown> | null;
  /**
   * Grava o estado imediatamente. CHAME ANTES de qualquer passo que não possa ser repetido (ex.: logo depois de
   * criar o contêiner/sessão de envio e antes de mandar publicar), para que uma queda do processo não gere post
   * duplicado: ao ser chamado de novo com o estado, o adaptador retoma de onde parou em vez de recomeçar.
   *
   * Quando o adaptador concluir que o recurso guardado MORREU (contêiner com erro ou expirado, sessão de envio
   * que não existe mais, vídeo recusado), grave `{}` antes de lançar o erro: a próxima chamada recomeça do zero.
   * Estado que ainda pode ter virado post (pedido de publicação já enviado, resultado desconhecido) deve ser
   * mantido, e a próxima chamada começa conferindo na rede o que aconteceu.
   */
  saveState(state: Record<string, unknown>): Promise<void>;
  signal: AbortSignal;
}

export type PublishOutcome =
  /**
   * `externalId`: identificador do post na rede. `permalink` é null quando a rede não fornece o link (ex.: Reels
   * do Facebook).
   */
  | { status: 'published'; externalId: string; permalink: string | null }
  /**
   * Só TikTok (decisão D15): o vídeo chegou como RASCUNHO à caixa de entrada da conta e falta a pessoa concluir o
   * post no aplicativo. `externalId` é o identificador do envio na rede (`publish_id`), usado depois em
   * `checkDraft` para saber se o rascunho virou post. A entrega termina em DRAFT_SENT.
   */
  | { status: 'draft_sent'; externalId: string }
  /**
   * A rede ainda está processando o vídeo. O worker grava `state` e chama `publish` de novo depois de
   * `checkAfterSeconds`, sem contar como tentativa com erro.
   */
  | { status: 'pending'; state: Record<string, unknown>; checkAfterSeconds: number };

/**
 * Situação de um rascunho entregue (`checkDraft`):
 *   draft      ainda não virou post público (ou a rede ainda não informou o id público): conferir depois
 *   published  a pessoa concluiu o post e ele está público: id público e link (null se a rede não deu)
 *   failed     a rede informou que o rascunho não vai virar post; `code` e `message` (pt-BR) dizem o motivo
 */
export type DraftCheck =
  | { status: 'draft' }
  | { status: 'published'; externalId: string; permalink: string | null }
  | { status: 'failed'; code: string; message: string };

export interface PublishAdapter {
  readonly network: Network;
  readonly destinations: readonly Destination[];
  /** Idempotente em relação a `state`: nunca cria um segundo post para a mesma entrega. */
  publish(input: PublishInput): Promise<PublishOutcome>;
  /**
   * Só redes que entregam rascunho (TikTok): confere o rascunho de `externalId` (o `publish_id`). Erros seguem a
   * classificação de sempre (`ProviderError`).
   */
  checkDraft?(input: {
    credentials: ProfileCredentials;
    externalId: string;
    signal?: AbortSignal;
  }): Promise<DraftCheck>;
}

// ── Métricas (Onda 4) ───────────────────────────────────────────────────────
/** Números ACUMULADOS de um post. null = a rede não fornece esta métrica. */
export interface PostMetrics {
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
}

/**
 * Onda 4. Métrica que a rede não fornece sai `null` (nunca 0). Post que não existe mais na rede: lance
 * `ProviderError('CONTENT', …, { code: 'POST_NOT_FOUND' })` (ver `postNotFoundError` em metrics-common.ts) — a
 * coleta para de medir aquela entrega. Os demais erros seguem a classificação de sempre (AUTH, RATE_LIMIT...).
 */
export interface MetricsAdapter {
  readonly network: Network;
  fetchPostMetrics(input: {
    destination: Destination;
    credentials: ProfileCredentials;
    /** Identificador do post na rede (PublicationTarget.externalId). */
    externalId: string;
    /** Quando o post saiu (a coleta informa sempre): idade do post na simulação, início do período no YouTube. */
    publishedAt?: Date | null;
  }): Promise<PostMetrics>;
  /** Seguidores atuais do perfil (null = a rede não fornece). */
  fetchProfileMetrics(input: { credentials: ProfileCredentials }): Promise<{ followers: number | null }>;
}

// ── Registros injetáveis ────────────────────────────────────────────────────
/** Onda 2. `get` lança AppException PROVIDER_NOT_CONFIGURED quando a rede não tem credenciais no servidor. */
export abstract class OAuthProviders {
  abstract isConfigured(network: Network): boolean;
  abstract get(network: Network): OAuthProvider;
}

/**
 * Onda 3. `get` lança `ProviderError` UNKNOWN (código NOT_CONFIGURED, mensagem pt-BR pronta para o usuário) quando o
 * destino não tem adaptador neste servidor (rede sem credenciais de aplicativo).
 */
export abstract class PublishAdapters {
  abstract get(destination: Destination): PublishAdapter;
}

/** Onda 4. */
export abstract class MetricsAdapters {
  abstract get(network: Network): MetricsAdapter;
}
