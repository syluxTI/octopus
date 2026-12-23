/**
 * CONEXÕES NOS TESTES — redes falsas e fábricas de contas conectadas. Nenhuma chamada sai para a internet.
 *
 * 1) APP COM REDES FALSAS (troca o registro `OAuthProviders` do AppModule real):
 *
 *      let ctx: ConnectionsTestApp;
 *      beforeAll(async () => { ctx = await createConnectionsTestApp(); });
 *      afterAll(async () => { await ctx.close(); });
 *      beforeEach(() => ctx.providers.reset());
 *
 *      const instagram = ctx.providers.of('INSTAGRAM');           // FakeOAuthProvider da rede
 *      instagram.account = fakeAccount('INSTAGRAM', { externalId: 'ig-1' });   // conta que o login devolve
 *      ctx.providers.of('FACEBOOK').pages = [fakePage('pg-1'), fakePage('pg-2', { canPublish: false })];
 *      instagram.failNext('exchangeCode', new ProviderError('TRANSIENT', 'Rede fora do ar'));   // uma vez
 *      instagram.failAlways('refresh', new ProviderError('AUTH', 'Acesso revogado'));           // até reset()
 *      instagram.refreshResult = { ...tokens };                   // o que a próxima renovação devolve
 *      instagram.calls.refresh                                    // argumentos de cada chamada recebida
 *      ctx.providers.disable('TIKTOK');                           // rede "não configurada" no servidor
 *
 * 2) LOGIN COMPLETO PELA API (authorize → retorno), como o navegador faria:
 *
 *      const login = await startOAuth(user.client, `/blocks/${block.id}/connections/instagram/authorize`);
 *      const back = await oauthReturn(ctx, 'instagram', { state: login.state, code: 'codigo' }, login.flowCookie);
 *      expect(returnParams(back)).toMatchObject({ resultado: 'ok' });
 *      // ou, em uma linha:  await connectNetwork(ctx, user.client, block.id, 'INSTAGRAM');
 *
 * 3) CONTA JÁ CONECTADA, DIRETO NO BANCO (serve com `createTestApp()` comum; tokens cifrados com o TokenCipher do
 *    app) — é o que as ondas 3 e 4 usam para ter um perfil pronto para publicar/medir:
 *
 *      const { block, account, profile, tokens } = await createConnection(ctx, { workspaceId, network: 'TIKTOK' });
 *      const facebook = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', pages: 2 });
 *      facebook.profiles[1];  facebook.tokens.pageTokens[0];
 *      await createConnection(ctx, { workspaceId, network: 'YOUTUBE', block, accessTokenExpiresAt: inMinutes(2) });
 *
 *    Padrões por rede: Instagram e Facebook sem refresh token e acesso de 60 dias; TikTok com acesso de 2 horas e
 *    refresh token de 180 dias; YouTube com acesso de 1 hora e refresh token sem prazo.
 */
import {
  type ConnectionStatus,
  NETWORK_LABELS,
  NETWORK_PROFILE_KIND,
  NETWORKS,
  type Network,
  type RealtimeEvent,
} from '@octopus/shared';
import request from 'supertest';
import { AppException } from '../../src/common/app-exception.js';
import type { Block, Profile, SocialAccount } from '../../src/generated/prisma/client.js';
import { TokenCipher } from '../../src/infra/crypto/token-cipher.js';
import { RealtimeBus } from '../../src/infra/realtime/realtime-bus.js';
import {
  type OAuthProvider,
  OAuthProviders,
  type ProviderAccount,
  type AccountHints,
  ProviderError,
  type ProviderProfile,
  type TokenSet,
} from '../../src/providers/provider.types.js';
import { createTestApp, type EnvOverrides, type TestApp } from './app.js';
import { API, type HttpVerbs } from './client.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let sequence = 0;
const next = (): number => (sequence += 1);

export const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * MINUTE_MS);
export const inDays = (days: number): Date => new Date(Date.now() + days * DAY_MS);

// ── Dados falsos ────────────────────────────────────────────────────────────

/**
 * Permissões falsas da conta. No TikTok inclui `video.upload`, exigida para enviar rascunhos (D15): sem ela a
 * publicação e a conferência da conexão pedem reconexão.
 */
export function fakeScopes(network: Network): string[] {
  const base = [`${network.toLowerCase()}.publicar`, `${network.toLowerCase()}.ler`];
  return network === 'TIKTOK' ? [...base, 'video.upload'] : base;
}

/** Conjunto de tokens com os prazos típicos da rede (ver docs/integracoes.md). */
export function fakeTokens(network: Network, overrides: Partial<TokenSet> = {}): TokenSet {
  const n = next();
  const base: Record<Network, Omit<TokenSet, 'accessToken' | 'scopes'>> = {
    INSTAGRAM: { refreshToken: null, accessTokenExpiresAt: inDays(60), refreshTokenExpiresAt: null },
    FACEBOOK: { refreshToken: null, accessTokenExpiresAt: inDays(60), refreshTokenExpiresAt: null },
    TIKTOK: {
      refreshToken: `rt-tiktok-${n}`,
      accessTokenExpiresAt: inMinutes(120),
      refreshTokenExpiresAt: inDays(180),
    },
    YOUTUBE: {
      refreshToken: `rt-youtube-${n}`,
      accessTokenExpiresAt: inMinutes(60),
      refreshTokenExpiresAt: null,
    },
  };
  return {
    accessToken: `at-${network.toLowerCase()}-${n}`,
    scopes: fakeScopes(network),
    ...base[network],
    ...overrides,
  };
}

/** Perfil que nasce com a conta (Instagram, TikTok, YouTube). */
export function fakeProfile(network: Network, overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  const n = next();
  return {
    kind: NETWORK_PROFILE_KIND[network],
    externalId: `${network.toLowerCase()}-perfil-${n}`,
    name: `Perfil ${NETWORK_LABELS[network]} ${n}`,
    username: `perfil${n}`,
    avatarUrl: `https://rede.test/avatar/${n}.jpg`,
    url: `https://rede.test/${network.toLowerCase()}/perfil${n}`,
    followerCount: 1000 + n,
    ...overrides,
  };
}

/** Conta devolvida pelo login. Facebook nasce sem perfis; as demais redes, com um. */
export function fakeAccount(network: Network, overrides: Partial<ProviderAccount> = {}): ProviderAccount {
  const n = next();
  const externalId = overrides.externalId ?? `${network.toLowerCase()}-conta-${n}`;
  return {
    externalId,
    displayName: `Conta ${NETWORK_LABELS[network]} ${n}`,
    username: `conta${n}`,
    avatarUrl: `https://rede.test/avatar/conta-${n}.jpg`,
    profiles: network === 'FACEBOOK' ? [] : [fakeProfile(network, { externalId })],
    ...overrides,
  };
}

/** Fanpage do Facebook, com o token próprio (o que publica). */
export function fakePage(externalId?: string, overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  const n = next();
  const id = externalId ?? `pagina-${n}`;
  return {
    kind: 'FACEBOOK_PAGE',
    externalId: id,
    name: `Fanpage ${id}`,
    username: null,
    avatarUrl: `https://rede.test/pagina/${id}.jpg`,
    url: `https://facebook.test/${id}`,
    followerCount: 500 + n,
    token: { value: `token-da-pagina-${id}-${n}`, expiresAt: null },
    canPublish: true,
    category: 'Criador de conteúdo',
    ...overrides,
  };
}

// ── Provedor falso ──────────────────────────────────────────────────────────

type FailableMethod =
  'exchangeCode' | 'refresh' | 'fetchAccount' | 'listPages' | 'checkProfileToken' | 'revoke';

interface ProviderCalls {
  buildAuthorizeUrl: Parameters<OAuthProvider['buildAuthorizeUrl']>[0][];
  exchangeCode: Parameters<OAuthProvider['exchangeCode']>[0][];
  refresh: Parameters<OAuthProvider['refresh']>[0][];
  fetchAccount: string[];
  /** O segundo argumento de cada `fetchAccount` (contas que o sistema já conhece). */
  accountHints: (AccountHints | undefined)[];
  listPages: string[];
  checkProfileToken: { token: string; profileExternalId: string }[];
  revoke: { accessToken: string; refreshToken: string | null }[];
}

const emptyCalls = (): ProviderCalls => ({
  buildAuthorizeUrl: [],
  exchangeCode: [],
  refresh: [],
  fetchAccount: [],
  accountHints: [],
  listPages: [],
  checkProfileToken: [],
  revoke: [],
});

/** Uma rede de mentira, configurável por teste. Tudo o que recebe fica em `calls`. */
export class FakeOAuthProvider implements OAuthProvider {
  readonly scopes: readonly string[];
  /** TikTok e YouTube usam PKCE; mude à vontade no teste. */
  usesPkce: boolean;
  /** Conta devolvida por `fetchAccount`. */
  account: ProviderAccount;
  /** Tokens devolvidos pela próxima troca de código. */
  tokens: TokenSet;
  /** O que a próxima renovação devolve. Sem isso: token de acesso novo e, no TikTok, refresh token novo. */
  refreshResult: TokenSet | null = null;
  /** Atraso artificial da renovação (para testar concorrência). */
  refreshDelayMs = 0;
  /** Só Facebook: fanpages devolvidas por `listPages`. */
  pages: ProviderProfile[] = [];
  /** Só Facebook: tokens de Página que `checkProfileToken` recusa (AUTH). */
  invalidPageTokens = new Set<string>();
  calls: ProviderCalls = emptyCalls();

  listPages?: (accessToken: string) => Promise<ProviderProfile[]>;
  checkProfileToken?: (input: { token: string; profileExternalId: string }) => Promise<void>;

  private readonly once = new Map<FailableMethod, Error>();
  private readonly always = new Map<FailableMethod, Error>();

  constructor(readonly network: Network) {
    this.scopes = fakeScopes(network);
    this.usesPkce = network === 'TIKTOK' || network === 'YOUTUBE';
    this.account = fakeAccount(network);
    this.tokens = fakeTokens(network);
    if (network === 'FACEBOOK') {
      this.listPages = (accessToken) => {
        this.calls.listPages.push(accessToken);
        this.maybeFail('listPages');
        return Promise.resolve(this.pages.map((page) => ({ ...page })));
      };
      this.checkProfileToken = (input) => {
        this.calls.checkProfileToken.push(input);
        this.maybeFail('checkProfileToken');
        if (this.invalidPageTokens.has(input.token)) {
          return Promise.reject(new ProviderError('AUTH', 'O acesso a esta Página foi revogado.'));
        }
        return Promise.resolve();
      };
    }
  }

  /** A próxima chamada do método lança `error` (uma vez). */
  failNext(method: FailableMethod, error: Error): void {
    this.once.set(method, error);
  }

  /** Toda chamada do método lança `error`, até `clearFailures()`/`reset()`. */
  failAlways(method: FailableMethod, error: Error): void {
    this.always.set(method, error);
  }

  clearFailures(): void {
    this.once.clear();
    this.always.clear();
  }

  buildAuthorizeUrl(input: Parameters<OAuthProvider['buildAuthorizeUrl']>[0]): string {
    this.calls.buildAuthorizeUrl.push(input);
    const url = new URL(`https://rede.test/${this.network.toLowerCase()}/autorizar`);
    url.searchParams.set('state', input.state);
    url.searchParams.set('redirect_uri', input.redirectUri);
    if (input.codeChallenge) url.searchParams.set('code_challenge', input.codeChallenge);
    if (input.accountHint) url.searchParams.set('login_hint', input.accountHint);
    return url.toString();
  }

  exchangeCode(input: Parameters<OAuthProvider['exchangeCode']>[0]): Promise<TokenSet> {
    this.calls.exchangeCode.push(input);
    this.maybeFail('exchangeCode');
    return Promise.resolve({ ...this.tokens, scopes: [...this.tokens.scopes] });
  }

  async refresh(current: Parameters<OAuthProvider['refresh']>[0]): Promise<TokenSet> {
    this.calls.refresh.push(current);
    if (this.refreshDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.refreshDelayMs));
    this.maybeFail('refresh');
    if (this.refreshResult) return { ...this.refreshResult, scopes: [...this.refreshResult.scopes] };
    const fresh = fakeTokens(this.network);
    // TikTok rotaciona o refresh token; YouTube mantém o mesmo; Instagram e Facebook não têm.
    const refreshToken = this.network === 'TIKTOK' ? fresh.refreshToken : current.refreshToken;
    return { ...fresh, refreshToken };
  }

  fetchAccount(accessToken: string, hints?: AccountHints): Promise<ProviderAccount> {
    this.calls.fetchAccount.push(accessToken);
    this.calls.accountHints.push(hints);
    this.maybeFail('fetchAccount');
    return Promise.resolve({
      ...this.account,
      profiles: this.account.profiles.map((profile) => ({ ...profile })),
    });
  }

  revoke(tokens: { accessToken: string; refreshToken: string | null }): Promise<void> {
    this.calls.revoke.push(tokens);
    this.maybeFail('revoke');
    return Promise.resolve();
  }

  private maybeFail(method: FailableMethod): void {
    const once = this.once.get(method);
    if (once) {
      this.once.delete(method);
      throw once;
    }
    const always = this.always.get(method);
    if (always) throw always;
  }
}

/** Registro falso das quatro redes. `reset()` devolve tudo ao estado inicial (contas, tokens, falhas, chamadas). */
export class FakeOAuthProviders extends OAuthProviders {
  private providers = new Map<Network, FakeOAuthProvider>();
  private disabled = new Set<Network>();

  constructor() {
    super();
    this.reset();
  }

  reset(): void {
    this.disabled = new Set();
    this.providers = new Map(NETWORKS.map((network) => [network, new FakeOAuthProvider(network)]));
  }

  /** O provedor falso da rede, para configurar e inspecionar (existe mesmo com a rede "não configurada"). */
  of(network: Network): FakeOAuthProvider {
    return this.providers.get(network) as FakeOAuthProvider;
  }

  /** A rede passa a se comportar como "sem credenciais de aplicativo no servidor". */
  disable(network: Network): void {
    this.disabled.add(network);
  }

  enable(network: Network): void {
    this.disabled.delete(network);
  }

  isConfigured(network: Network): boolean {
    return !this.disabled.has(network);
  }

  get(network: Network): OAuthProvider {
    if (this.disabled.has(network)) {
      throw new AppException(
        'PROVIDER_NOT_CONFIGURED',
        409,
        `A conexão com ${NETWORK_LABELS[network]} ainda não foi configurada neste servidor.`,
      );
    }
    return this.of(network);
  }
}

// ── App de teste com as redes falsas ────────────────────────────────────────

export interface ConnectionsTestApp extends TestApp {
  providers: FakeOAuthProviders;
  cipher: TokenCipher;
}

/**
 * Igual a `createTestApp` (AppModule real, banco exclusivo, prefixos próprios no Redis e no RabbitMQ), trocando o
 * registro `OAuthProviders` pelo falso. `{ PROCESS_ROLE: 'all' }` liga o agendador e os consumidores das filas.
 */
export async function createConnectionsTestApp(env: EnvOverrides = {}): Promise<ConnectionsTestApp> {
  const providers = new FakeOAuthProviders();
  const base = await createTestApp(env, {
    configure: (builder) => builder.overrideProvider(OAuthProviders).useValue(providers),
  });
  return { ...base, providers, cipher: base.app.get(TokenCipher) };
}

/**
 * Captura os eventos de tempo real publicados pelo app (passam pelo Redis de verdade). Chame `stop()` ao final.
 *   const events = await captureRealtime(ctx);  ...  await events.waitFor((e) => e.type === 'connection.updated');
 */
export async function captureRealtime(ctx: TestApp): Promise<{
  events: RealtimeEvent[];
  waitFor(match: (event: RealtimeEvent) => boolean, timeoutMs?: number): Promise<RealtimeEvent>;
  clear(): void;
  stop(): void;
}> {
  const bus = ctx.app.get(RealtimeBus);
  const events: RealtimeEvent[] = [];
  const stop = bus.subscribe((event) => events.push(event));
  await bus.whenSubscribed();
  return {
    events,
    async waitFor(match, timeoutMs = 3_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = events.find(match);
        if (found) return found;
        if (Date.now() > deadline) throw new Error('Tempo esgotado esperando o evento de tempo real');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    clear() {
      events.length = 0;
    },
    stop,
  };
}

// ── Login pela API, como o navegador ────────────────────────────────────────

export interface StartedLogin {
  authorizeUrl: URL;
  state: string;
  /** Cookie próprio do fluxo, pronto para o cabeçalho Cookie ("nome=valor"). */
  flowCookie: string;
  /** Cabeçalho Set-Cookie completo (para conferir HttpOnly, SameSite, Path, Max-Age). */
  setCookie: string;
}

/** POST em `authorize` ou `reconnect` (espera 200) e extrai o `state` e o cookie do fluxo. */
export async function startOAuth(client: HttpVerbs, path: string): Promise<StartedLogin> {
  const response = await client.post(path).send({});
  if (response.status !== 200) {
    throw new Error(`startOAuth falhou: HTTP ${response.status} ${JSON.stringify(response.body)}`);
  }
  const authorizeUrl = new URL((response.body as { authorizeUrl: string }).authorizeUrl);
  const header = response.headers['set-cookie'] as string[] | string | undefined;
  const cookies = Array.isArray(header) ? header : header ? [header] : [];
  const setCookie = cookies.find((cookie) => /octopus_oauth=/.test(cookie)) ?? '';
  return {
    authorizeUrl,
    state: authorizeUrl.searchParams.get('state') ?? '',
    flowCookie: setCookie.split(';')[0] ?? '',
    setCookie,
  };
}

/**
 * O retorno da rede, como o navegador faria: SEM o cookie de sessão (SameSite=Strict não acompanha a navegação
 * vinda da rede) e com o cookie do fluxo, quando informado. `network` em minúsculas.
 */
export function oauthReturn(
  ctx: TestApp,
  network: string,
  params: Record<string, string>,
  flowCookie?: string,
): request.Test {
  const req = request(ctx.server).get(`${API}/oauth/${network}/callback`).query(params).redirects(0);
  return flowCookie ? req.set('Cookie', flowCookie) : req;
}

/** Parâmetros do endereço para onde o retorno redirecionou (`bloco`, `rede`, `resultado`, `codigo`). */
export function returnParams(response: { status: number; headers: Record<string, unknown> }): Record<
  string,
  string
> & {
  status: string;
  origin: string;
  path: string;
} {
  const location = response.headers['location'];
  if (typeof location !== 'string') throw new Error(`O retorno não redirecionou (HTTP ${response.status})`);
  const url = new URL(location);
  return {
    ...Object.fromEntries(url.searchParams.entries()),
    status: String(response.status),
    origin: url.origin,
    path: url.pathname,
  };
}

/** Login completo de uma rede em um bloco (authorize → retorno). Devolve os parâmetros do redirecionamento. */
export async function connectNetwork(
  ctx: TestApp,
  client: HttpVerbs,
  blockId: string,
  network: Network,
  code = 'codigo-de-autorizacao',
): Promise<ReturnType<typeof returnParams>> {
  const slug = network.toLowerCase();
  const login = await startOAuth(client, `/blocks/${blockId}/connections/${slug}/authorize`);
  const back = await oauthReturn(ctx, slug, { state: login.state, code }, login.flowCookie);
  return returnParams(back);
}

// ── Fábricas direto no banco ────────────────────────────────────────────────

export async function createBlock(
  ctx: TestApp,
  workspaceId: string,
  overrides: Partial<Pick<Block, 'name' | 'position'>> = {},
): Promise<Block> {
  const n = next();
  return ctx.prisma.block.create({
    data: { workspaceId, name: overrides.name ?? `Bloco ${n}`, position: overrides.position ?? n },
  });
}

export interface CreateConnectionOptions {
  workspaceId: string;
  network: Network;
  /** Bloco onde conectar. Padrão: cria um bloco novo. */
  block?: Pick<Block, 'id'>;
  /** Identificador da conta na rede. Padrão: único. */
  externalId?: string;
  accessToken?: string;
  refreshToken?: string | null;
  accessTokenExpiresAt?: Date | null;
  refreshTokenExpiresAt?: Date | null;
  /** Quando o conjunto atual de tokens foi obtido. Padrão: agora. */
  lastRefreshedAt?: Date;
  status?: ConnectionStatus;
  statusReason?: string | null;
  /** Permissões concedidas gravadas. Padrão: `fakeScopes(network)`. */
  scopes?: string[];
  /** Só Facebook: quantas fanpages já escolhidas (padrão 1). */
  pages?: number;
  /** Ajustes no(s) perfil(is) criado(s). */
  profile?: Partial<Pick<Profile, 'name' | 'enabled' | 'status' | 'statusReason' | 'externalId'>>;
  connectedById?: string;
}

export interface ConnectionFixture {
  block: Pick<Block, 'id'>;
  account: SocialAccount;
  /** O perfil da conta (para Facebook, a primeira fanpage; com `pages: 0` não existe). */
  profile: Profile;
  profiles: Profile[];
  /** Tokens em claro (só existem nos testes), para conferir o que o serviço entrega ou envia à rede. */
  tokens: { accessToken: string; refreshToken: string | null; pageTokens: string[] };
}

/**
 * Cria direto no banco uma conta conectada com seu(s) perfil(is), como o retorno do login deixaria: tokens
 * cifrados com o TokenCipher do app, conta e perfis ACTIVE.
 */
export async function createConnection(
  ctx: TestApp,
  options: CreateConnectionOptions,
): Promise<ConnectionFixture> {
  const { workspaceId, network } = options;
  const cipher = ctx.app.get(TokenCipher);
  const n = next();
  const defaults = fakeTokens(network);
  const accessToken = options.accessToken ?? defaults.accessToken;
  const refreshToken = options.refreshToken === undefined ? defaults.refreshToken : options.refreshToken;
  const externalId = options.externalId ?? `${network.toLowerCase()}-conta-${n}`;
  const block = options.block ?? (await createBlock(ctx, workspaceId));
  const status = options.status ?? 'ACTIVE';

  const account = await ctx.prisma.socialAccount.create({
    data: {
      workspaceId,
      blockId: block.id,
      network,
      externalId,
      displayName: `Conta ${NETWORK_LABELS[network]} ${n}`,
      username: `conta${n}`,
      avatarUrl: null,
      status,
      statusReason: options.statusReason ?? null,
      scopes: [...(options.scopes ?? defaults.scopes)],
      accessTokenEnc: cipher.encrypt(accessToken),
      refreshTokenEnc: refreshToken === null ? null : cipher.encrypt(refreshToken),
      accessTokenExpiresAt:
        options.accessTokenExpiresAt === undefined
          ? defaults.accessTokenExpiresAt
          : options.accessTokenExpiresAt,
      refreshTokenExpiresAt:
        options.refreshTokenExpiresAt === undefined
          ? defaults.refreshTokenExpiresAt
          : options.refreshTokenExpiresAt,
      lastRefreshedAt: options.lastRefreshedAt ?? new Date(),
      lastCheckedAt: new Date(),
      connectedById: options.connectedById ?? null,
    },
  });

  const count = network === 'FACEBOOK' ? (options.pages ?? 1) : 1;
  const profiles: Profile[] = [];
  const pageTokens: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const m = next();
    const pageToken = network === 'FACEBOOK' ? `token-da-pagina-${m}` : null;
    if (pageToken) pageTokens.push(pageToken);
    profiles.push(
      await ctx.prisma.profile.create({
        data: {
          workspaceId,
          blockId: block.id,
          socialAccountId: account.id,
          kind: NETWORK_PROFILE_KIND[network],
          network,
          externalId:
            (index === 0 ? options.profile?.externalId : undefined) ??
            (network === 'FACEBOOK' ? `pagina-${m}` : externalId),
          name:
            options.profile?.name ??
            (network === 'FACEBOOK' ? `Fanpage ${m}` : `Perfil ${NETWORK_LABELS[network]} ${m}`),
          username: network === 'FACEBOOK' ? null : `perfil${m}`,
          avatarUrl: null,
          url: `https://rede.test/${network.toLowerCase()}/${m}`,
          status: options.profile?.status ?? status,
          statusReason: options.profile?.statusReason ?? options.statusReason ?? null,
          enabled: options.profile?.enabled ?? true,
          tokenEnc: pageToken === null ? null : cipher.encrypt(pageToken),
          followerCount: 100 + m,
        },
      }),
    );
  }
  return {
    block,
    account,
    profile: profiles[0] as Profile,
    profiles,
    tokens: { accessToken, refreshToken, pageTokens },
  };
}
