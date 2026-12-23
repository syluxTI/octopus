import { ensureMetaOk } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { type JsonRecord, readArray, readNumber, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import {
  type AccountHints,
  type OAuthProvider,
  type ProviderAccount,
  ProviderError,
  type TokenSet,
} from '../provider.types.js';
import {
  ACCOUNT_MISMATCH_CODE,
  type AuthorizeInput,
  cannotRefreshError,
  type Clock,
  expiresAt,
  parseScopes,
  rethrowExchangeFailure,
  SINGLE_ACCOUNT_REQUIRED_CODE,
  systemClock,
  type ExchangeInput,
} from './oauth-common.js';

/**
 * LOGIN DO INSTAGRAM — "Unified Login" da Meta, docs/integracoes.md §1.1 (fluxo B) e §8.1. É o único oferecido a
 * aplicativos novos. Usa o ID e a chave do APLICATIVO DA META mais o `config_id` da configuração de login criada no
 * painel; as permissões vêm dessa configuração (`scope` não pode acompanhar `config_id`). Host `graph.facebook.com`.
 *
 * SEMÂNTICA DO `TokenSet`
 *   accessToken            token de usuário do sistema (integração empresarial). Não representa a conta do Instagram:
 *                          `/me` é o usuário do sistema, e as contas liberadas vêm de `assigned_instagram_accounts`.
 *   refreshToken           null: não existe.
 *   accessTokenExpiresAt   null quando a rede não informa validade (o padrão é não vencer); a configuração pode
 *                          limitar a 60 dias, e aí vale `expires_in`.
 *   scopes                 permissões concedidas segundo `debug_token`; se a leitura falhar, as esperadas.
 *
 * RENOVAÇÃO: não há. `refresh` devolve o conjunto atual enquanto ele vale e lança AUTH (reconectar) quando venceu.
 *
 * VÁRIAS CONTAS NO MESMO LOGIN: a pessoa pode liberar mais de uma conta, e o bloco do Octopus tem uma só.
 *   - reconexão e conferência: vale a conta já conectada (`expectedExternalId`); se ela não veio, `ACCOUNT_MISMATCH_CODE`;
 *   - conexão nova: as que já estão em outros blocos (`connectedExternalIds`) saem da escolha. Sobrando uma, é ela;
 *     sobrando várias (ou se nenhuma foi liberada), `SINGLE_ACCOUNT_REQUIRED_CODE`: o sistema não escolhe sozinho.
 *
 * NÃO VERIFICADO (conferir no primeiro login real): `state` e `redirect_uri` na troca do código não aparecem nas
 * páginas do Unified Login, mas são exigidos no login manual do Facebook, que usa os mesmos endereços (§1.1, fluxo C).
 * `url` fica null: o formato do endereço público do perfil não consta na documentação oficial consultada.
 */
export const INSTAGRAM_OAUTH_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  // Onda 6: ler e responder comentários (docs/integracoes.md §1.7).
  'instagram_manage_comments',
] as const;

const PROFILE_FIELDS = 'id,username,name,profile_picture_url,followers_count';
const ACCOUNTS_PER_REQUEST = 100;
/** Teto de páginas de resultado lidas (proteção contra laço). */
const MAX_ACCOUNT_REQUESTS = 20;

export interface InstagramOAuthOptions {
  /** ID e chave secreta do aplicativo da Meta. */
  appId: string;
  appSecret: string;
  /** Configuração de login criada no painel da Meta (`config_id`). */
  configId: string;
  /** Versão da Graph API, ex.: "v27.0" (`META_GRAPH_VERSION`). */
  graphVersion: string;
  http: ProviderHttpClient;
  now?: Clock;
}

export class InstagramOAuthProvider implements OAuthProvider {
  readonly network = 'INSTAGRAM' as const;
  readonly usesPkce = false;
  readonly scopes = INSTAGRAM_OAUTH_SCOPES;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;
  private readonly graph: string;

  constructor(private readonly options: InstagramOAuthOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
    this.graph = `https://graph.facebook.com/${options.graphVersion}`;
  }

  buildAuthorizeUrl(input: AuthorizeInput): string {
    const url = new URL('https://www.facebook.com/dialog/oauth');
    url.searchParams.set('client_id', this.options.appId);
    url.searchParams.set('config_id', this.options.configId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    // Mostra sempre as opções de entrar com o Instagram e com o Facebook.
    url.searchParams.set('prompt', 'login');
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<TokenSet> {
    try {
      const body = await this.get('/oauth/access_token', {
        client_id: this.options.appId,
        redirect_uri: input.redirectUri,
        client_secret: this.options.appSecret,
        code: input.code,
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
    } catch (error) {
      rethrowExchangeFailure(error, this.network, true);
    }
  }

  refresh(current: {
    accessToken: string;
    refreshToken: string | null;
    accessTokenExpiresAt?: Date | null;
  }): Promise<TokenSet> {
    const expiry = current.accessTokenExpiresAt ?? null;
    if (!current.accessToken || !expiry || expiry <= this.now()) {
      return Promise.reject(cannotRefreshError(this.network));
    }
    // Ainda vale: segue o conjunto atual até vencer (lista vazia = quem grava mantém as permissões guardadas).
    return Promise.resolve({
      accessToken: current.accessToken,
      refreshToken: null,
      accessTokenExpiresAt: expiry,
      refreshTokenExpiresAt: null,
      scopes: [],
    });
  }

  async fetchAccount(accessToken: string, hints: AccountHints = {}): Promise<ProviderAccount> {
    const externalId = this.chooseAccount(await this.assignedAccountIds(accessToken), hints);
    const user = await this.get(`/${encodeURIComponent(externalId)}`, {
      fields: PROFILE_FIELDS,
      access_token: accessToken,
    });
    const username = readString(user, 'username');
    const name = readString(user, 'name') ?? username ?? 'Conta do Instagram';
    const avatarUrl = readString(user, 'profile_picture_url');
    return {
      externalId,
      displayName: name,
      username,
      avatarUrl,
      profiles: [
        {
          kind: 'INSTAGRAM_ACCOUNT',
          externalId,
          name,
          username,
          avatarUrl,
          url: null,
          followerCount: readNumber(user, 'followers_count'),
        },
      ],
    };
  }

  private chooseAccount(ids: readonly string[], hints: AccountHints): string {
    const { expectedExternalId } = hints;
    if (expectedExternalId) {
      if (ids.includes(expectedExternalId)) return expectedExternalId;
      throw new ProviderError(
        'AUTH',
        'O login do Instagram não liberou a conta que estava conectada. Reconecte e marque essa conta.',
        { code: ACCOUNT_MISMATCH_CODE },
      );
    }
    const connected = new Set(hints.connectedExternalIds ?? []);
    const available = ids.filter((id) => !connected.has(id));
    // Todas já conectadas: devolve uma delas, e quem chama avisa que a conta está em outro bloco.
    const [only, ...others] = available.length > 0 ? available : ids.slice(0, 1);
    if (only && others.length === 0) return only;
    throw new ProviderError(
      'PERMISSION',
      only
        ? 'O login liberou mais de uma conta do Instagram. Conecte de novo e marque só a conta deste bloco.'
        : 'O login não liberou nenhuma conta do Instagram. Conecte de novo e marque a conta deste bloco.',
      { code: SINGLE_ACCOUNT_REQUIRED_CODE },
    );
  }

  /** Contas profissionais liberadas no login (o `id` é o <IG_ID> das chamadas de publicação e métricas). */
  private async assignedAccountIds(accessToken: string): Promise<string[]> {
    const ids = new Set<string>();
    let after: string | null = null;
    for (let request = 0; request < MAX_ACCOUNT_REQUESTS; request += 1) {
      const body = await this.get('/me/assigned_instagram_accounts', {
        fields: 'id,username',
        limit: ACCOUNTS_PER_REQUEST,
        after,
        access_token: accessToken,
      });
      if (!Array.isArray(body['data'])) throw unexpectedResponseError(this.network);
      for (const item of readArray(body, 'data')) {
        const id = readString(item, 'id');
        if (id) ids.add(id);
      }
      // Paginação por cursor: sem `next`, esta foi a última página.
      const paging = readRecord(body, 'paging');
      after = readString(readRecord(paging, 'cursors'), 'after');
      if (!after || !readString(paging, 'next')) break;
    }
    return [...ids];
  }

  /** Permissões do token por `debug_token` (§2.1). Melhor esforço: a falha não impede o login. */
  private async grantedScopes(accessToken: string): Promise<string[]> {
    try {
      const body = await this.get('/debug_token', {
        input_token: accessToken,
        access_token: `${this.options.appId}|${this.options.appSecret}`,
      });
      const granted = parseScopes(readRecord(body, 'data')?.['scopes']);
      if (granted.length > 0) return granted;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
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
