import { ensureMetaOk } from '../errors/meta.errors.js';
import { unexpectedResponseError } from '../errors/provider-errors.js';
import { asRecord, type JsonRecord, readArray, readNumber, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import type { OAuthProvider, ProviderAccount, TokenSet } from '../provider.types.js';
import {
  type AuthorizeInput,
  cannotRefreshError,
  type Clock,
  expiresAt,
  parseScopes,
  rethrowExchangeFailure,
  systemClock,
  type ExchangeInput,
} from './oauth-common.js';

/**
 * LOGIN DO INSTAGRAM — fluxo "Instagram Login" (Business Login for Instagram), docs/integracoes.md §1.1.
 * Credenciais próprias (`INSTAGRAM_APP_ID/SECRET`), host `graph.instagram.com`. NÃO é o login via Facebook.
 *
 * SEMÂNTICA DO `TokenSet`
 *   accessToken            token de LONGA duração (60 dias). `exchangeCode` já troca o de curta (1 h) pelo de longa.
 *   refreshToken           null: quem se renova é o próprio token.
 *   accessTokenExpiresAt   agora + `expires_in` devolvido pela rede.
 *   refreshTokenExpiresAt  null: renovando antes de vencer, o acesso não tem prazo fixo.
 *   scopes                 permissões concedidas (`permissions` da troca do código); em `refresh` a rede não as
 *                          informa e a lista sai vazia (quem grava mantém as guardadas).
 *
 * RENOVAÇÃO: a rede só renova token com pelo menos 24 h de vida e ainda não vencido. `refresh` recebe o campo
 * opcional `accessTokenExpiresAt`: com ele, um token novo demais é devolvido como está, sem chamar a rede e sem
 * erro. Sem ele não há como saber a idade do token e a chamada é feita sempre.
 * Token vencido não se renova: a rede responde erro 190 (AUTH) e o usuário reconecta.
 *
 * PKCE: a doc não prevê. `accountHint`: a doc não tem parâmetro de dica de conta (ignorado).
 * Sem `revoke`: a doc não traz revogação para este fluxo.
 *
 * PERFIL: `GET /me?fields=user_id,username,name,account_type,profile_picture_url,followers_count`. O identificador
 * usado é `user_id` (o <IG_ID> das chamadas de publicação e métricas), não o `id` (que é o id do usuário no app).
 * `url` fica null: o formato do endereço público do perfil não consta na documentação oficial consultada.
 */
export const INSTAGRAM_OAUTH_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_insights',
  // Onda 6: ler e responder comentários (docs/integracoes.md §1.7).
  'instagram_business_manage_comments',
] as const;

const AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const CODE_EXCHANGE_URL = 'https://api.instagram.com/oauth/access_token';
const GRAPH_HOST = 'https://graph.instagram.com';
const PROFILE_FIELDS = 'user_id,username,name,account_type,profile_picture_url,followers_count';

/** Validade nominal do token de longa duração e idade mínima para renovar (§1.1). */
const LONG_LIVED_SECONDS = 60 * 24 * 60 * 60;
const MIN_AGE_TO_REFRESH_SECONDS = 24 * 60 * 60;

export interface InstagramOAuthOptions {
  appId: string;
  appSecret: string;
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

  constructor(private readonly options: InstagramOAuthOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
  }

  buildAuthorizeUrl(input: AuthorizeInput): string {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', this.options.appId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.scopes.join(','));
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<TokenSet> {
    try {
      const shortLived = ensureMetaOk(
        this.network,
        await this.http.request({
          network: this.network,
          method: 'POST',
          url: CODE_EXCHANGE_URL,
          form: {
            client_id: this.options.appId,
            client_secret: this.options.appSecret,
            grant_type: 'authorization_code',
            redirect_uri: input.redirectUri,
            // O retorno do Instagram acrescenta "#_" ao código; não faz parte dele.
            code: input.code.replace(/#_$/, ''),
          },
        }),
      );
      // A doc mostra a resposta dentro de `data: [...]`; aceita também o objeto direto.
      const grant = asRecord(readArray(shortLived, 'data')[0]) ?? shortLived;
      const shortToken = readString(grant, 'access_token');
      if (!shortToken) throw unexpectedResponseError(this.network);
      const granted = parseScopes(grant['permissions']);

      const longLived = ensureMetaOk(
        this.network,
        await this.http.request({
          network: this.network,
          url: `${GRAPH_HOST}/access_token`,
          query: {
            grant_type: 'ig_exchange_token',
            client_secret: this.options.appSecret,
            access_token: shortToken,
          },
        }),
      );
      return this.toTokenSet(longLived, granted);
    } catch (error) {
      rethrowExchangeFailure(error, this.network, true);
    }
  }

  async refresh(current: {
    accessToken: string;
    refreshToken: string | null;
    /** Permite aplicar a regra das 24 h sem chamar a rede. */
    accessTokenExpiresAt?: Date | null;
  }): Promise<TokenSet> {
    if (!current.accessToken) throw cannotRefreshError(this.network);
    const expiry = current.accessTokenExpiresAt ?? null;
    if (expiry) {
      const remainingSeconds = (expiry.getTime() - this.now().getTime()) / 1000;
      if (remainingSeconds > LONG_LIVED_SECONDS - MIN_AGE_TO_REFRESH_SECONDS) {
        // Emitido há menos de 24 h: a rede ainda não renova. Segue valendo o conjunto atual.
        return {
          accessToken: current.accessToken,
          refreshToken: null,
          accessTokenExpiresAt: expiry,
          refreshTokenExpiresAt: null,
          scopes: [],
        };
      }
    }
    const body = ensureMetaOk(
      this.network,
      await this.http.request({
        network: this.network,
        url: `${GRAPH_HOST}/refresh_access_token`,
        query: { grant_type: 'ig_refresh_token', access_token: current.accessToken },
      }),
    );
    // A renovação não informa permissões: lista vazia, para as guardadas continuarem valendo.
    return { ...this.toTokenSet(body, []), scopes: [] };
  }

  async fetchAccount(accessToken: string): Promise<ProviderAccount> {
    const body = ensureMetaOk(
      this.network,
      await this.http.request({
        network: this.network,
        url: `${GRAPH_HOST}/${this.options.graphVersion}/me`,
        query: { fields: PROFILE_FIELDS, access_token: accessToken },
      }),
    );
    // O exemplo oficial devolve `data: [{...}]`; aceita também o objeto direto.
    const user = asRecord(readArray(body, 'data')[0]) ?? body;
    const externalId = readString(user, 'user_id');
    if (!externalId) throw unexpectedResponseError(this.network);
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
      meta: { accountType: readString(user, 'account_type') },
    };
  }

  private toTokenSet(body: JsonRecord, granted: string[]): TokenSet {
    const accessToken = readString(body, 'access_token');
    if (!accessToken) throw unexpectedResponseError(this.network);
    return {
      accessToken,
      refreshToken: null,
      accessTokenExpiresAt: expiresAt(this.now(), readNumber(body, 'expires_in')),
      refreshTokenExpiresAt: null,
      scopes: granted.length > 0 ? granted : [...this.scopes],
    };
  }
}
