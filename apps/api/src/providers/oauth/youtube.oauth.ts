import { buildProviderError, unexpectedResponseError } from '../errors/provider-errors.js';
import {
  classifyYouTubeError,
  ensureYouTubeOk,
  isYouTubeError,
  YOUTUBE_NO_CHANNEL_MESSAGE,
  YOUTUBE_SIGNUP_REQUIRED,
} from '../errors/youtube.errors.js';
import { type JsonRecord, readArray, readBoolean, readNumber, readRecord, readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';
import { type OAuthProvider, type ProviderAccount, ProviderError, type TokenSet } from '../provider.types.js';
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
 * LOGIN DO YOUTUBE — OAuth 2.0 do Google para aplicativos de servidor web, docs/integracoes.md §4.1.
 *
 * SEMÂNTICA DO `TokenSet`
 *   accessToken            token de acesso (cerca de 1 h); vale o `expires_in` devolvido.
 *   refreshToken           sempre presente: o login pede `access_type=offline` e `prompt=consent`, que fazem o
 *                          Google emitir um refresh token a cada autorização. `refresh` devolve o MESMO refresh
 *                          token quando o Google não manda outro (o normal).
 *   accessTokenExpiresAt   agora + `expires_in`.
 *   refreshTokenExpiresAt  null: o refresh token não tem prazo fixo (cai por revogação, 6 meses sem uso ou
 *                          excesso de tokens; com o app em "Testing", em 7 dias).
 *   scopes                 `scope` da resposta (concedidos, separados por espaço); se faltar, os pedidos.
 *
 * ESCOPOS: enviar vídeo (`youtube.upload`), ler canal e estatísticas (`youtube.readonly`) e relatórios
 * (`yt-analytics.readonly`). Onda 6: `youtube.force-ssl`, para ler e responder comentários.
 *
 * PKCE: a doc não prevê para o fluxo de servidor web. `accountHint`: o Google tem `login_hint`, mas ele só aceita
 * e-mail ou o identificador `sub` da conta Google, e o Octopus guarda o id do canal; por isso a dica é ignorada.
 *
 * PERFIL: `channels.list` com `mine=true` (`part=snippet,statistics`). Conta Google sem canal devolve lista vazia
 * (ou o erro `youtubeSignupRequired`): vira `ProviderError` PERMISSION com mensagem clara.
 * A contagem de inscritos vem arredondada pelo YouTube e é null quando o canal a esconde.
 *
 * `revoke`: `POST https://oauth2.googleapis.com/revoke` com o refresh token (ou o de acesso, na falta dele;
 * revogar o de acesso também revoga o refresh token correspondente).
 */
export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  // Onda 6: ler e responder comentários (`commentThreads.list` / `comments.insert` — §4.7).
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';

export interface YouTubeOAuthOptions {
  clientId: string;
  clientSecret: string;
  http: ProviderHttpClient;
  now?: Clock;
}

/** Foto do canal: a de 240 px quando houver; senão a de 88 px ou a de 800 px. */
function thumbnailUrl(snippet: JsonRecord | null): string | null {
  const thumbnails = readRecord(snippet, 'thumbnails');
  for (const key of ['medium', 'default', 'high']) {
    const url = readString(readRecord(thumbnails, key), 'url');
    if (url) return url;
  }
  return null;
}

export class YouTubeOAuthProvider implements OAuthProvider {
  readonly network = 'YOUTUBE' as const;
  readonly usesPkce = false;
  readonly scopes = YOUTUBE_OAUTH_SCOPES;

  private readonly http: ProviderHttpClient;
  private readonly now: Clock;

  constructor(private readonly options: YouTubeOAuthOptions) {
    this.http = options.http;
    this.now = options.now ?? systemClock;
  }

  buildAuthorizeUrl(input: AuthorizeInput): string {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', this.options.clientId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.scopes.join(' '));
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<TokenSet> {
    let body: JsonRecord;
    try {
      body = await this.token({
        code: input.code,
        redirect_uri: input.redirectUri,
        grant_type: 'authorization_code',
      });
    } catch (error) {
      rethrowExchangeFailure(error, this.network, false);
    }
    const refreshToken = readString(body, 'refresh_token');
    if (!refreshToken) {
      // Sem refresh token o acesso morreria em 1 hora: melhor recusar o login já.
      throw new ProviderError(
        'AUTH',
        'O Google não liberou o acesso permanente ao YouTube. Tente conectar de novo e aceite todas as permissões.',
        { code: 'missing_refresh_token' },
      );
    }
    return this.toTokenSet(body, refreshToken);
  }

  async refresh(current: { accessToken: string; refreshToken: string | null }): Promise<TokenSet> {
    if (!current.refreshToken) throw cannotRefreshError(this.network);
    const body = await this.token({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
    return this.toTokenSet(body, readString(body, 'refresh_token') ?? current.refreshToken);
  }

  async fetchAccount(accessToken: string): Promise<ProviderAccount> {
    const body = ensureYouTubeOk(
      await this.http.request({
        network: this.network,
        url: CHANNELS_URL,
        query: { part: 'snippet,statistics', mine: true },
        bearerToken: accessToken,
      }),
      this.now(),
    );
    const channel = readArray(body, 'items')[0];
    const externalId = readString(channel, 'id');
    if (!externalId) {
      throw buildProviderError(
        { kind: 'PERMISSION', message: () => YOUTUBE_NO_CHANNEL_MESSAGE },
        {
          network: this.network,
          httpStatus: 200,
          code: YOUTUBE_SIGNUP_REQUIRED,
          networkMessage: null,
          traceId: null,
        },
      );
    }
    const snippet = readRecord(channel, 'snippet');
    const statistics = readRecord(channel, 'statistics');
    const name = readString(snippet, 'title') ?? 'Canal do YouTube';
    // `customUrl` é o identificador público do canal (ex.: "@meucanal").
    const username = readString(snippet, 'customUrl')?.replace(/^@/, '') ?? null;
    const avatarUrl = thumbnailUrl(snippet);
    return {
      externalId,
      displayName: name,
      username,
      avatarUrl,
      profiles: [
        {
          kind: 'YOUTUBE_CHANNEL',
          externalId,
          name,
          username,
          avatarUrl,
          url: `https://www.youtube.com/channel/${externalId}`,
          followerCount:
            readBoolean(statistics, 'hiddenSubscriberCount') === true
              ? null
              : readNumber(statistics, 'subscriberCount'),
        },
      ],
    };
  }

  async revoke(tokens: { accessToken: string; refreshToken: string | null }): Promise<void> {
    const response = await this.http.request({
      network: this.network,
      method: 'POST',
      url: REVOKE_URL,
      form: { token: tokens.refreshToken ?? tokens.accessToken },
    });
    if (isYouTubeError(response)) throw classifyYouTubeError(response, this.now());
  }

  private async token(params: Record<string, string>): Promise<JsonRecord> {
    return ensureYouTubeOk(
      await this.http.request({
        network: this.network,
        method: 'POST',
        url: TOKEN_URL,
        form: { ...params, client_id: this.options.clientId, client_secret: this.options.clientSecret },
      }),
      this.now(),
    );
  }

  private toTokenSet(body: JsonRecord, refreshToken: string): TokenSet {
    const accessToken = readString(body, 'access_token');
    if (!accessToken) throw unexpectedResponseError(this.network);
    const granted = parseScopes(body['scope']);
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: expiresAt(this.now(), readNumber(body, 'expires_in')),
      refreshTokenExpiresAt: null,
      scopes: granted.length > 0 ? granted : [...this.scopes],
    };
  }
}
