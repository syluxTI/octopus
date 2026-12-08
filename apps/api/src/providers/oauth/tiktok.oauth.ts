import { unexpectedResponseError } from '../errors/provider-errors.js';
import { classifyTikTokError, ensureTikTokOk, isTikTokError } from '../errors/tiktok.errors.js';
import { type JsonRecord, readNumber, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import {
  type OAuthProvider,
  type ProviderAccount,
  type ProviderProfile,
  type TokenSet,
} from '../provider.types.js';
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
 * LOGIN DO TIKTOK — Login Kit para web, API v2, docs/integracoes.md §3.1.
 *
 * SEMÂNTICA DO `TokenSet`
 *   accessToken            token de acesso (2 h segundo a doc); vale o `expires_in` devolvido, nunca valor fixo.
 *   refreshToken           ROTATIVO: cada `refresh` devolve um refresh token novo e invalida o anterior. Grave
 *                          sempre o que voltar; usar um já substituído obriga o usuário a autorizar de novo.
 *   accessTokenExpiresAt   agora + `expires_in`.
 *   refreshTokenExpiresAt  agora + `refresh_expires_in` (180 dias a partir da PRIMEIRA emissão; a rotação não
 *                          reinicia o prazo, então o valor devolvido encolhe a cada renovação). É o "reconectar até".
 *   scopes                 `scope` da resposta (o que o usuário de fato autorizou); se faltar, os pedidos.
 *
 * PKCE: só é exigido em apps mobile e desktop; o fluxo web não usa (`usesPkce = false`).
 * `accountHint`: a doc não tem parâmetro de dica de conta (ignorado).
 *
 * ESCOPOS (decisão D15): `video.upload` (envio como rascunho para a caixa de entrada, §8.9) no lugar de
 * `video.publish`. Conta conectada antes da mudança não tem `video.upload` nos escopos gravados: a publicação e a
 * conferência da conexão pedem reconexão (ver ../publish/publish-scopes.ts).
 *
 * PERFIL: `GET /v2/user/info/` devolve identificador, nome, foto e seguidores (`user.info.basic`,
 * `user.info.stats`) e o nome de usuário e o link do perfil (`user.info.profile`: `username`, `profile_deep_link`;
 * docs/integracoes.md §8.3). A consulta `creator_info/query`, que antes dava o @, exige `video.publish` e não é
 * mais usada. Link fora de https é descartado.
 *
 * `revoke`: `POST /v2/oauth/revoke/` com o token de acesso.
 */
export const TIKTOK_OAUTH_SCOPES = [
  'user.info.basic',
  'user.info.profile',
  'user.info.stats',
  'video.upload',
  'video.list',
] as const;

const AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const API = 'https://open.tiktokapis.com/v2';
const USER_FIELDS =
  'open_id,union_id,avatar_url,display_name,username,profile_deep_link,follower_count,likes_count,video_count';

export interface TikTokOAuthOptions {
  clientKey: string;
  clientSecret: string;
  http: ProviderHttpClient;
  now?: Clock;
}

export class TikTokOAuthProvider implements OAuthProvider {
  readonly network = 'TIKTOK' as const;
  readonly usesPkce = false;
  readonly scopes = TIKTOK_OAUTH_SCOPES;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;

  constructor(private readonly options: TikTokOAuthOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
  }

  buildAuthorizeUrl(input: AuthorizeInput): string {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_key', this.options.clientKey);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.scopes.join(','));
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<TokenSet> {
    try {
      const body = await this.token({
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
      });
      return this.toTokenSet(body, null);
    } catch (error) {
      rethrowExchangeFailure(error, this.network, false);
    }
  }

  async refresh(current: { accessToken: string; refreshToken: string | null }): Promise<TokenSet> {
    if (!current.refreshToken) throw cannotRefreshError(this.network);
    const body = await this.token({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
    // A resposta traz o refresh token da vez; só na falta dele o atual continua valendo.
    return this.toTokenSet(body, current.refreshToken);
  }

  async fetchAccount(accessToken: string): Promise<ProviderAccount> {
    const body = ensureTikTokOk(
      await this.http.request({
        network: this.network,
        url: `${API}/user/info/`,
        query: { fields: USER_FIELDS },
        bearerToken: accessToken,
      }),
      this.now(),
    );
    const data = readRecord(body, 'data');
    const user = readRecord(data, 'user') ?? data;
    const externalId = readString(user, 'open_id');
    if (!externalId) throw unexpectedResponseError(this.network);

    const name = readString(user, 'display_name') ?? 'Conta do TikTok';
    const avatarUrl = readString(user, 'avatar_url');
    const username = readString(user, 'username');
    const link = readString(user, 'profile_deep_link');
    const url = link && link.startsWith('https://') ? link : null;
    const profile: ProviderProfile = {
      kind: 'TIKTOK_ACCOUNT',
      externalId,
      name,
      username,
      avatarUrl,
      url,
      followerCount: readNumber(user, 'follower_count'),
      meta: { likesCount: readNumber(user, 'likes_count'), videoCount: readNumber(user, 'video_count') },
    };
    return {
      externalId,
      displayName: name,
      username,
      avatarUrl,
      profiles: [profile],
      meta: { unionId: readString(user, 'union_id') },
    };
  }

  async revoke(tokens: { accessToken: string; refreshToken: string | null }): Promise<void> {
    const response = await this.http.request({
      network: this.network,
      method: 'POST',
      url: `${API}/oauth/revoke/`,
      form: {
        client_key: this.options.clientKey,
        client_secret: this.options.clientSecret,
        token: tokens.accessToken,
      },
    });
    // Sucesso vem com corpo vazio.
    if (isTikTokError(response)) throw classifyTikTokError(response, this.now());
  }

  private async token(params: Record<string, string>): Promise<JsonRecord> {
    return ensureTikTokOk(
      await this.http.request({
        network: this.network,
        method: 'POST',
        url: `${API}/oauth/token/`,
        form: { client_key: this.options.clientKey, client_secret: this.options.clientSecret, ...params },
      }),
      this.now(),
    );
  }

  private toTokenSet(body: JsonRecord, currentRefreshToken: string | null): TokenSet {
    const accessToken = readString(body, 'access_token');
    const refreshToken = readString(body, 'refresh_token') ?? currentRefreshToken;
    if (!accessToken || !refreshToken) throw unexpectedResponseError(this.network);
    const now = this.now();
    const granted = parseScopes(body['scope']);
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: expiresAt(now, readNumber(body, 'expires_in')),
      refreshTokenExpiresAt: expiresAt(now, readNumber(body, 'refresh_expires_in')),
      scopes: granted.length > 0 ? granted : [...this.scopes],
    };
  }
}
