import { ensureMetaOk } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import {
  asRecord,
  type JsonRecord,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readString,
} from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import {
  type OAuthProvider,
  type ProviderAccount,
  ProviderError,
  type ProviderProfile,
  type TokenSet,
} from '../provider.types.js';
import {
  type AuthorizeInput,
  cannotRefreshError,
  type Clock,
  expiresAt,
  rethrowExchangeFailure,
  systemClock,
  type ExchangeInput,
} from './oauth-common.js';

/**
 * LOGIN DO FACEBOOK — Facebook Login com `META_APP_ID/SECRET`, docs/integracoes.md §2.1.
 *
 * SEMÂNTICA DO `TokenSet`
 *   accessToken            token de USUÁRIO de longa duração (cerca de 60 dias). `exchangeCode` troca o código pelo
 *                          token curto e este pelo longo (`fb_exchange_token`).
 *   refreshToken           null: o Facebook não tem refresh token.
 *   accessTokenExpiresAt   agora + `expires_in` da rede; null se ela não informar.
 *   refreshTokenExpiresAt  null (não se aplica).
 *   scopes                 permissões com status `granted` em `/me/permissions`; se essa leitura falhar, as pedidas.
 *
 * RENOVAÇÃO: o único caminho documentado é repetir o `fb_exchange_token` com o token atual. A doc oficial não
 * garante que isso estenda um token já longo e avisa que token vencido exige novo login; por isso `refresh` lança
 * AUTH sempre que a rede recusar de forma definitiva (falha passageira e limite seguem como vieram).
 *
 * A CONEXÃO NASCE SEM PERFIS (`fetchAccount().profiles = []`): as Páginas vêm de `listPages`, cada uma com o próprio
 * token (sem data de expiração quando obtido de um token de usuário longo) e `canPublish` conforme a tarefa
 * `CREATE_CONTENT`. `checkProfileToken` confere o token de uma Página com `/me`, que devolve o id do dono do token.
 *
 * ESCOPOS: publicar Reels (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`) e ler métricas
 * (`read_insights`; `pages_manage_engagement` entra porque a referência de `video_insights` a exige — §2.6).
 * Onda 6 (comentários): `pages_read_user_content` para ler; a resposta sai com `pages_manage_engagement`.
 *
 * PKCE e `accountHint`: a doc não prevê (ignorados). Sem `revoke`: a doc só traz a remoção de uma permissão por
 * vez, e desautorizar o aplicativo derrubaria as outras conexões da mesma pessoa.
 *
 * Os tokens vão no parâmetro `access_token`, como nos exemplos oficiais; o cliente HTTP nunca registra a query.
 */
export const FACEBOOK_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'read_insights',
  'pages_manage_engagement',
  // Onda 6: ler os comentários feitos nos Reels da Página (§2.1, §2.7); responder usa `pages_manage_engagement`.
  'pages_read_user_content',
] as const;

/** Tarefa da Página exigida para publicar (§2.1). */
export const FACEBOOK_PUBLISH_TASK = 'CREATE_CONTENT';

/** Campos pedidos por Página. `picture` é uma borda pedida pela expansão de campos da Graph API. */
const PAGE_FIELDS = 'id,name,access_token,tasks,category,link,username,followers_count,fan_count,picture';
const PAGES_PER_REQUEST = 100;
/** Teto de páginas de resultado lidas (proteção contra laço): 20 x 100 Páginas. */
const MAX_PAGE_REQUESTS = 20;

export interface FacebookOAuthOptions {
  appId: string;
  appSecret: string;
  /** Versão da Graph API, ex.: "v27.0" (`META_GRAPH_VERSION`). */
  graphVersion: string;
  http: ProviderHttpClient;
  now?: Clock;
}

/** URL da foto em `picture.data.url` (null para a silhueta padrão). */
function pictureUrl(node: unknown): string | null {
  const data = readRecord(readRecord(node, 'picture'), 'data');
  if (readBoolean(data, 'is_silhouette') === true) return null;
  return readString(data, 'url');
}

function toPageProfile(item: unknown): ProviderProfile | null {
  const externalId = readString(item, 'id');
  if (!externalId) return null;
  const token = readString(item, 'access_token');
  const rawTasks = asRecord(item)?.['tasks'];
  const tasks = Array.isArray(rawTasks)
    ? (rawTasks as unknown[]).filter((task): task is string => typeof task === 'string')
    : null;
  const profile: ProviderProfile = {
    kind: 'FACEBOOK_PAGE',
    externalId,
    name: readString(item, 'name') ?? 'Página do Facebook',
    username: readString(item, 'username'),
    avatarUrl: pictureUrl(item),
    url: readString(item, 'link'),
    // Nas Páginas da nova experiência `fan_count` devolve o mesmo que `followers_count`.
    followerCount: readNumber(item, 'followers_count') ?? readNumber(item, 'fan_count'),
    category: readString(item, 'category'),
    meta: { tasks: tasks ?? [] },
  };
  // Token de Página obtido de um token de usuário longo não tem data de expiração.
  if (token) profile.token = { value: token, expiresAt: null };
  // Sem token não há como publicar; com a lista de tarefas, vale a presença de CREATE_CONTENT.
  if (!token) profile.canPublish = false;
  else if (tasks) profile.canPublish = tasks.includes(FACEBOOK_PUBLISH_TASK);
  return profile;
}

export class FacebookOAuthProvider implements OAuthProvider {
  readonly network = 'FACEBOOK' as const;
  readonly usesPkce = false;
  readonly scopes = FACEBOOK_OAUTH_SCOPES;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly graph: string;

  constructor(private readonly options: FacebookOAuthOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.graph = `https://graph.facebook.com/${options.graphVersion}`;
  }

  buildAuthorizeUrl(input: AuthorizeInput): string {
    const url = new URL(`https://www.facebook.com/${this.options.graphVersion}/dialog/oauth`);
    url.searchParams.set('client_id', this.options.appId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.scopes.join(','));
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<TokenSet> {
    try {
      const shortLived = await this.get('/oauth/access_token', {
        client_id: this.options.appId,
        redirect_uri: input.redirectUri,
        client_secret: this.options.appSecret,
        code: input.code,
      });
      const shortToken = readString(shortLived, 'access_token');
      if (!shortToken) throw unexpectedResponseError(this.network);
      return await this.longLivedTokenSet(shortToken);
    } catch (error) {
      rethrowExchangeFailure(error, this.network, true);
    }
  }

  async refresh(current: { accessToken: string; refreshToken: string | null }): Promise<TokenSet> {
    if (!current.accessToken) throw cannotRefreshError(this.network);
    try {
      return await this.longLivedTokenSet(current.accessToken);
    } catch (error) {
      if (error instanceof ProviderError && error.kind !== 'TRANSIENT' && error.kind !== 'RATE_LIMIT') {
        throw new ProviderError(
          'AUTH',
          'Não foi possível renovar o acesso ao Facebook. Conecte a conta novamente.',
          { code: error.code, httpStatus: error.httpStatus, cause: error.cause },
        );
      }
      throw error;
    }
  }

  async fetchAccount(accessToken: string): Promise<ProviderAccount> {
    const user = await this.get('/me', { fields: 'id,name,picture', access_token: accessToken });
    const externalId = readString(user, 'id');
    if (!externalId) throw unexpectedResponseError(this.network);
    return {
      externalId,
      displayName: readString(user, 'name') ?? 'Conta do Facebook',
      username: null,
      avatarUrl: pictureUrl(user),
      profiles: [],
    };
  }

  async listPages(accessToken: string): Promise<ProviderProfile[]> {
    try {
      return await this.readPages(accessToken, PAGE_FIELDS);
    } catch (error) {
      // Se a rede recusar algum campo opcional (erro de parâmetro), vale a chamada mínima do guia oficial,
      // que devolve id, nome, token, categoria e tarefas.
      if (error instanceof ProviderError && error.kind === 'CONTENT')
        return this.readPages(accessToken, null);
      throw error;
    }
  }

  async checkProfileToken(input: { token: string; profileExternalId: string }): Promise<void> {
    // `/me` devolve o id da pessoa ou da Página dona do token usado na chamada.
    const owner = await this.get('/me', { fields: 'id', access_token: input.token });
    if (readString(owner, 'id') !== input.profileExternalId) {
      throw new ProviderError(
        'AUTH',
        'O acesso a esta Página do Facebook não é mais válido. Reconecte a conta e selecione a Página de novo.',
        { code: 'page_token_mismatch' },
      );
    }
  }

  private async readPages(accessToken: string, fields: string | null): Promise<ProviderProfile[]> {
    const pages: ProviderProfile[] = [];
    let after: string | null = null;
    for (let request = 0; request < MAX_PAGE_REQUESTS; request += 1) {
      const body = await this.get('/me/accounts', {
        fields,
        limit: PAGES_PER_REQUEST,
        after,
        access_token: accessToken,
      });
      for (const item of readArray(body, 'data')) {
        const profile = toPageProfile(item);
        if (profile) pages.push(profile);
      }
      // Paginação por cursor: sem `next`, esta foi a última página.
      const paging = readRecord(body, 'paging');
      after = readString(readRecord(paging, 'cursors'), 'after');
      if (!after || !readString(paging, 'next')) break;
    }
    return pages;
  }

  /** Troca um token de usuário (curto ou o longo atual) por um de longa duração e lê as permissões concedidas. */
  private async longLivedTokenSet(userToken: string): Promise<TokenSet> {
    const body = await this.get('/oauth/access_token', {
      grant_type: 'fb_exchange_token',
      client_id: this.options.appId,
      client_secret: this.options.appSecret,
      fb_exchange_token: userToken,
    });
    const accessToken = readString(body, 'access_token');
    if (!accessToken) throw unexpectedResponseError(this.network);
    return {
      accessToken,
      refreshToken: null,
      accessTokenExpiresAt: expiresAt(this.now(), readNumber(body, 'expires_in')),
      refreshTokenExpiresAt: null,
      scopes: await this.grantedScopes(accessToken),
    };
  }

  private async grantedScopes(accessToken: string): Promise<string[]> {
    try {
      const body = await this.get('/me/permissions', { access_token: accessToken });
      if (Array.isArray(body['data'])) {
        return readArray(body, 'data')
          .filter((entry) => readString(entry, 'status') === 'granted')
          .map((entry) => readString(entry, 'permission'))
          .filter((permission): permission is string => permission !== null);
      }
    } catch (error) {
      // Token recusado logo depois de emitido é erro de verdade; o resto não impede o login.
      if (error instanceof ProviderError && error.kind === 'AUTH') throw error;
    }
    return [...this.scopes];
  }

  private async get(path: string, query: Record<string, string | number | null>): Promise<JsonRecord> {
    return ensureMetaOk(
      this.network,
      await this.http.request({ network: this.network, url: `${this.graph}${path}`, query }),
      this.now(),
    );
  }
}
