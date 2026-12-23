/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  aiIntegrationSchema,
  aiTestResponseSchema,
  type AppConfigResponse,
  integrationsResponseSchema,
  NETWORKS,
  type NetworkIntegration,
  networkIntegrationSchema,
} from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../src/config/app-config.js';
import { TokenCipher } from '../src/infra/crypto/token-cipher.js';
import { RateCounterService } from '../src/infra/redis/rate-counter.service.js';
import { RedisService } from '../src/infra/redis/redis.service.js';
import { IntegrationSettings } from '../src/modules/integrations/integration-settings.js';
import {
  DbIntegrationSettings,
  INTEGRATIONS_CHANNEL_NAME,
} from '../src/modules/integrations/integration-settings.service.js';
import { AI_TEST_RATE_LIMIT } from '../src/modules/integrations/integrations.service.js';
import { AiClient, AnthropicAiClient, DEFAULT_AI_MODEL } from '../src/modules/texts/ai-client.js';
import { PROVIDER_FETCH, ProviderHttpClient } from '../src/providers/http/provider-http.js';
import { TikTokOAuthProvider } from '../src/providers/oauth/tiktok.oauth.js';
import { OAuthProvidersRegistry } from '../src/providers/oauth-providers.registry.js';
import {
  MetricsAdapters,
  OAuthProviders,
  ProviderError,
  PublishAdapters,
} from '../src/providers/provider.types.js';
import { SimulationOAuthProvider } from '../src/providers/simulation/simulation.oauth.js';
import { fakeFetch } from '../src/providers/testing/fake-fetch.js';
import {
  anonymous,
  createConnection,
  createLoggedUser,
  createTestApp,
  createWorkspace,
  describeRoute,
  type EnvOverrides,
  listRoutes,
  type LoggedUser,
  type TestApp,
  TEST_APP_URL,
} from './helpers/index.js';
import { until } from './infra/support.js';

/**
 * INTEGRAÇÕES PELO PAINEL — rotas /integrations… no AppModule real (banco próprio do arquivo, prefixos únicos de
 * Redis e RabbitMQ). Nada sai para a internet: a Anthropic é um servidor HTTP local (a SDK real aponta para ele por
 * `baseURL`) e o `fetch` das redes é um falso que recusa qualquer chamada.
 */

// Segredos com cara de segredo e inconfundíveis: os testes procuram estes textos em respostas, auditoria e banco.
const ENV_META_SECRET = 'segredo-meta-do-ambiente-ENV0001';
const TIKTOK_SECRET = 'segredo-tiktok-do-painel-PNL0001';
const TIKTOK_SECRET_2 = 'segredo-tiktok-do-painel-PNL0002';
const META_PANEL_SECRET = 'segredo-meta-do-painel-PNL0003';
const YOUTUBE_SECRET = 'segredo-youtube-do-painel-PNL0004';
const AI_PANEL_KEY = 'sk-ant-chave-do-painel-PNL0005';
const AI_PANEL_KEY_2 = 'sk-ant-chave-do-painel-PNL0006';
const AI_ENV_KEY = 'sk-ant-chave-do-ambiente-ENV0002';
const ALL_SECRETS = [
  ENV_META_SECRET,
  TIKTOK_SECRET,
  TIKTOK_SECRET_2,
  META_PANEL_SECRET,
  YOUTUBE_SECRET,
  AI_PANEL_KEY,
  AI_PANEL_KEY_2,
  AI_ENV_KEY,
];

/** Credenciais vazias: nada do ambiente de quem roda os testes entra aqui. */
const NO_CREDENTIALS: EnvOverrides = {
  META_APP_ID: '',
  META_APP_SECRET: '',
  INSTAGRAM_APP_ID: '',
  INSTAGRAM_APP_SECRET: '',
  INSTAGRAM_LOGIN_CONFIG_ID: '',
  TIKTOK_CLIENT_KEY: '',
  TIKTOK_CLIENT_SECRET: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  ANTHROPIC_API_KEY: '',
  AI_MODEL: '',
};

/** JSON para procurar texto em linhas do banco (o `id` da auditoria é BigInt). */
const stringify = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item));

// ── Anthropic de mentira (servidor HTTP local) ──────────────────────────────
interface AnthropicCall {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  body: Record<string, unknown> | null;
}

const anthropic = {
  server: undefined as unknown as Server,
  baseURL: '',
  calls: [] as AnthropicCall[],
  /** Como responder ao próximo pedido; `null` = derruba a conexão sem responder. */
  respond: null as ((call: AnthropicCall, response: ServerResponse) => void) | null,
};

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_local' });
  response.end(JSON.stringify(body));
};
const anthropicError = (response: ServerResponse, status: number, type: string): void =>
  sendJson(response, status, {
    type: 'error',
    error: { type, message: `detalhe cru da Anthropic (${type})` },
  });

/** Resposta padrão: conhece qualquer modelo e adapta o texto do Instagram. */
function defaultAnthropicReply(call: AnthropicCall, response: ServerResponse): void {
  if (call.method === 'GET' && call.url?.startsWith('/v1/models/')) {
    const id = decodeURIComponent(call.url.slice('/v1/models/'.length));
    sendJson(response, 200, {
      id,
      type: 'model',
      display_name: `Modelo ${id}`,
      created_at: '2026-01-01T00:00:00Z',
      lifecycle: 'active',
      deprecated_at: null,
    });
    return;
  }
  if (call.method === 'POST' && call.url === '/v1/messages') {
    sendJson(response, 200, {
      id: 'msg_local',
      type: 'message',
      role: 'assistant',
      model: call.body?.['model'],
      content: [
        {
          type: 'text',
          text: JSON.stringify({ INSTAGRAM_REELS: { title: null, body: 'Legenda adaptada pela IA' } }),
        },
      ],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    return;
  }
  anthropicError(response, 404, 'not_found_error');
}

beforeAll(async () => {
  anthropic.server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const call: AnthropicCall = {
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
      };
      anthropic.calls.push(call);
      if (anthropic.respond) anthropic.respond(call, response);
      else request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => anthropic.server.listen(0, '127.0.0.1', resolve));
  anthropic.baseURL = `http://127.0.0.1:${(anthropic.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  anthropic.server.closeAllConnections();
  await new Promise((resolve) => anthropic.server.close(resolve));
});
beforeEach(() => {
  anthropic.calls.length = 0;
  anthropic.respond = defaultAnthropicReply;
});

/** AppModule real com a SDK da Anthropic apontada para o servidor local e as redes sem acesso à internet. */
function createIntegrationsApp(env: EnvOverrides): Promise<TestApp> {
  return createTestApp(
    { ...NO_CREDENTIALS, ...env },
    {
      configure: (builder) =>
        builder
          .overrideProvider(AiClient)
          .useFactory({
            factory: (settings: IntegrationSettings, config: AppConfig) =>
              new AnthropicAiClient(settings, config, { baseURL: anthropic.baseURL }),
            inject: [IntegrationSettings, AppConfig],
          })
          .overrideProvider(PROVIDER_FETCH)
          .useValue(fakeFetch().fetch),
    },
  );
}

const authorizeUrl = (providers: OAuthProviders, network: 'FACEBOOK' | 'TIKTOK' | 'YOUTUBE'): string =>
  providers.get(network).buildAuthorizeUrl({
    state: 'estado',
    redirectUri: `${TEST_APP_URL}/api/v1/oauth/${network.toLowerCase()}/callback`,
    codeChallenge: 'desafio',
  });

describe('integrações pelo painel: redes (simulação desligada)', () => {
  let ctx: TestApp;
  let admin: LoggedUser;
  let client: LoggedUser;

  beforeAll(async () => {
    ctx = await createIntegrationsApp({
      PROVIDERS_SIMULATION: 'false',
      META_APP_ID: 'meta-app-do-ambiente',
      META_APP_SECRET: ENV_META_SECRET,
    });
    admin = await createLoggedUser(ctx, 'ADMIN', { name: 'Admin das Integrações' });
    client = await createLoggedUser(ctx, 'CLIENT');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const rowOf = (key: string) => ctx.prisma.integrationSetting.findUnique({ where: { key } });
  const auditsOf = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { id: 'asc' } });
  const getConfig = async (): Promise<AppConfigResponse> =>
    (await client.client.get('/config').expect(200)).body as AppConfigResponse;
  const getNetwork = async (network: string): Promise<NetworkIntegration> => {
    const response = await admin.client.get('/integrations').expect(200);
    const found = integrationsResponseSchema
      .parse(response.body)
      .networks.find((item) => item.network === network);
    if (!found) throw new Error(`rede ${network} ausente da resposta`);
    return found;
  };
  /** Nenhum segredo conhecido aparece no texto (resposta inteira, linha de auditoria...). */
  const expectNoSecrets = (value: unknown): void => {
    const text = stringify(value);
    for (const secret of ALL_SECRETS) expect(text).not.toContain(secret);
  };

  describe('acesso', () => {
    const routes = [
      ['get', '/integrations'],
      ['put', '/integrations/networks/tiktok'],
      ['delete', '/integrations/networks/tiktok'],
      ['put', '/integrations/ai'],
      ['delete', '/integrations/ai'],
      ['post', '/integrations/ai/test'],
    ] as const;

    it('todas as rotas /integrations são só de ADMIN e têm schema de saída', () => {
      const registered = listRoutes(ctx).filter((route) => route.path.startsWith('/api/v1/integrations'));
      expect(registered.map(describeRoute).sort()).toEqual(
        [
          'GET /api/v1/integrations',
          'PUT /api/v1/integrations/networks/:network',
          'DELETE /api/v1/integrations/networks/:network',
          'PUT /api/v1/integrations/ai',
          'DELETE /api/v1/integrations/ai',
          'POST /api/v1/integrations/ai/test',
        ].sort(),
      );
      for (const route of registered) {
        expect(route.roles, describeRoute(route)).toEqual(['ADMIN']);
        expect(route.isPublic, describeRoute(route)).toBe(false);
        expect(route.hasResponseSchema, describeRoute(route)).toBe(true);
      }
    });

    it.each(routes)('sem sessão, %s %s responde 401', async (method, path) => {
      const response = await anonymous(ctx)[method](path).send({});
      expect(response.status).toBe(401);
      expect(response.body.code).toBe('UNAUTHENTICATED');
    });

    it.each(routes)('CLIENT em %s %s recebe 403 e nada é gravado', async (method, path) => {
      const response = await client.client[method](path).send({
        clientId: 'app-do-cliente',
        clientSecret: 'segredo-do-cliente',
        apiKey: 'chave-do-cliente',
      });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('FORBIDDEN');
      expect(await ctx.prisma.integrationSetting.count()).toBe(0);
      expect(anthropic.calls).toHaveLength(0);
    });
  });

  it('GET mostra o que vale agora: o ambiente como origem, sem nenhum segredo', async () => {
    const response = await admin.client.get('/integrations').expect(200);
    const body = integrationsResponseSchema.parse(response.body);
    expect(body).toEqual(response.body);

    expect(body.simulation).toBe(false);
    expect(body.networks.map((item) => item.network)).toEqual([...NETWORKS]);
    expect(body.networks.find((item) => item.network === 'FACEBOOK')).toEqual({
      network: 'FACEBOOK',
      clientId: 'meta-app-do-ambiente',
      secretSet: true,
      configId: null,
      source: 'ENV',
      envFallback: true,
      configured: true,
      redirectUri: `${TEST_APP_URL}/api/v1/oauth/facebook/callback`,
      connectedAccounts: 0,
      updatedAt: null,
      updatedBy: null,
    });
    for (const network of ['INSTAGRAM', 'TIKTOK', 'YOUTUBE'] as const) {
      expect(body.networks.find((item) => item.network === network)).toEqual({
        network,
        clientId: null,
        secretSet: false,
        configId: null,
        source: 'NONE',
        envFallback: false,
        configured: false,
        redirectUri: `${TEST_APP_URL}/api/v1/oauth/${network.toLowerCase()}/callback`,
        connectedAccounts: 0,
        updatedAt: null,
        updatedBy: null,
      });
    }
    expect(body.ai).toEqual({
      keySet: false,
      source: 'NONE',
      envFallback: false,
      model: DEFAULT_AI_MODEL,
      modelSource: 'DEFAULT',
      defaultModel: DEFAULT_AI_MODEL,
      updatedAt: null,
      updatedBy: null,
    });
    expectNoSecrets(response.body);
  });

  describe('PUT /integrations/networks/:network', () => {
    it('a primeira gravação exige o segredo: 422 no campo clientSecret e nada é gravado', async () => {
      const response = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-1' })
        .expect(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(response.body.details).toEqual([
        { path: 'clientSecret', message: 'Informe a chave secreta do aplicativo.' },
      ]);
      expect(await rowOf('TIKTOK')).toBeNull();
      expect(await auditsOf('integration.updated', 'TIKTOK')).toHaveLength(0);
    });

    it('grava o aplicativo: segredo cifrado no banco, fora da resposta e da auditoria; vale na hora', async () => {
      expect((await getConfig()).networksConfigured).toEqual(['FACEBOOK']);
      expect(ctx.app.get(OAuthProviders).isConfigured('TIKTOK')).toBe(false);

      const response = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: '  tt-chave-1\n', clientSecret: ` ${TIKTOK_SECRET} ` })
        .expect(200);
      const body = networkIntegrationSchema.parse(response.body);
      expect(body).toEqual(response.body);
      expect(body).toMatchObject({
        network: 'TIKTOK',
        clientId: 'tt-chave-1', // espaços e quebras de linha das pontas saem
        secretSet: true,
        source: 'PANEL',
        envFallback: false,
        configured: true,
        redirectUri: `${TEST_APP_URL}/api/v1/oauth/tiktok/callback`,
        updatedBy: { id: admin.user.id, name: 'Admin das Integrações' },
      });
      expect(Date.parse(body.updatedAt ?? '')).toBeGreaterThan(Date.now() - 60_000);
      expectNoSecrets(response.body);

      // Banco: a coluna guarda o envelope do cofre, nunca o valor em claro.
      const row = await rowOf('TIKTOK');
      expect(row).toMatchObject({ clientId: 'tt-chave-1', updatedById: admin.user.id });
      expect(row?.secretEnc).toMatch(/^v1\./);
      expect(row?.secretEnc).not.toContain(TIKTOK_SECRET);
      expect(ctx.app.get(TokenCipher).decrypt(row?.secretEnc ?? '')).toBe(TIKTOK_SECRET);

      // Auditoria: a integração e os NOMES dos campos, sem área de trabalho (é do sistema inteiro).
      const audits = await auditsOf('integration.updated', 'TIKTOK');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        userId: admin.user.id,
        workspaceId: null,
        entity: 'integration',
        meta: { integration: 'TIKTOK', fields: ['clientId', 'clientSecret'] },
      });
      expectNoSecrets(audits);

      // Sem reiniciar: a tela, o GET /config e os três registros já enxergam o aplicativo novo.
      expectNoSecrets((await admin.client.get('/integrations').expect(200)).body);
      expect((await getConfig()).networksConfigured).toEqual(['FACEBOOK', 'TIKTOK']);
      const providers = ctx.app.get(OAuthProviders);
      expect(providers.isConfigured('TIKTOK')).toBe(true);
      expect(providers.get('TIKTOK')).toBeInstanceOf(TikTokOAuthProvider);
      expect(authorizeUrl(providers, 'TIKTOK')).toContain('client_key=tt-chave-1');
      expect(ctx.app.get(PublishAdapters).get('TIKTOK_VIDEO').network).toBe('TIKTOK');
      expect(ctx.app.get(MetricsAdapters).get('TIKTOK').network).toBe('TIKTOK');
    });

    it('com o mesmo identificador o segredo pode ser omitido: o gravado é mantido', async () => {
      const before = await rowOf('TIKTOK');
      const response = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-1' })
        .expect(200);
      expect(response.body).toMatchObject({ clientId: 'tt-chave-1', secretSet: true, source: 'PANEL' });
      expect((await rowOf('TIKTOK'))?.secretEnc).toBe(before?.secretEnc);
      // Nada mudou: não há linha nova na auditoria.
      expect(await auditsOf('integration.updated', 'TIKTOK')).toHaveLength(1);
    });

    it('trocar só o segredo audita só o campo clientSecret', async () => {
      await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-1', clientSecret: TIKTOK_SECRET_2 })
        .expect(200);
      const row = await rowOf('TIKTOK');
      expect(ctx.app.get(TokenCipher).decrypt(row?.secretEnc ?? '')).toBe(TIKTOK_SECRET_2);
      const audits = await auditsOf('integration.updated', 'TIKTOK');
      expect(audits.at(-1)?.meta).toEqual({ integration: 'TIKTOK', fields: ['clientSecret'] });
      expectNoSecrets(audits);
    });

    it('mudar o identificador exige o segredo do novo aplicativo', async () => {
      const refused = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-2' })
        .expect(422);
      expect(refused.body.code).toBe('VALIDATION_ERROR');
      expect(refused.body.details).toEqual([
        {
          path: 'clientSecret',
          message: 'O identificador do aplicativo mudou: informe também a chave secreta do novo aplicativo.',
        },
      ]);
      expect((await rowOf('TIKTOK'))?.clientId).toBe('tt-chave-1');

      const saved = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-2', clientSecret: TIKTOK_SECRET })
        .expect(200);
      expect(saved.body).toMatchObject({ clientId: 'tt-chave-2', secretSet: true });
      expect(authorizeUrl(ctx.app.get(OAuthProviders), 'TIKTOK')).toContain('client_key=tt-chave-2');
      expect((await auditsOf('integration.updated', 'TIKTOK')).at(-1)?.meta).toEqual({
        integration: 'TIKTOK',
        fields: ['clientId', 'clientSecret'],
      });
    });

    it('recusa valores colados com espaço no meio, rede desconhecida e corpo vazio, sem repetir o que foi enviado', async () => {
      const spaced = await admin.client
        .put('/integrations/networks/tiktok')
        .send({ clientId: 'tt-chave-2', clientSecret: 'segredo com-espaco-SEGREDOX' })
        .expect(422);
      expect(spaced.body.code).toBe('VALIDATION_ERROR');
      expect(spaced.body.details).toEqual([
        { path: 'clientSecret', message: 'O valor não pode ter espaços nem quebras de linha' },
      ]);
      expect(JSON.stringify(spaced.body)).not.toContain('SEGREDOX');

      const empty = await admin.client.put('/integrations/networks/tiktok').send({}).expect(422);
      expect(empty.body.details).toEqual([
        { path: 'clientId', message: 'Informe o identificador do aplicativo' },
      ]);

      const unknown = await admin.client
        .put('/integrations/networks/orkut')
        .send({ clientId: 'app', clientSecret: 'segredo' })
        .expect(422);
      expect(unknown.body.code).toBe('VALIDATION_ERROR');
      expect(await rowOf('ORKUT')).toBeNull();
    });

    it('segredo gravado que não decifra conta como ausente: a tela mostra a rede sem aplicativo e regravar exige o segredo', async () => {
      await ctx.prisma.integrationSetting.create({
        data: {
          key: 'INSTAGRAM',
          clientId: 'ig-app-1',
          secretEnc: 'v1.chave-antiga.AAAAAAAAAAAAAAAA.AAAA.AAAAAAAAAAAAAAAAAAAAAA',
        },
      });
      expect(await getNetwork('INSTAGRAM')).toMatchObject({
        clientId: null,
        secretSet: false,
        source: 'NONE',
        configured: false,
        updatedAt: null,
      });
      expect(ctx.app.get(OAuthProviders).isConfigured('INSTAGRAM')).toBe(false);

      const refused = await admin.client
        .put('/integrations/networks/instagram')
        .send({ clientId: 'ig-app-1' })
        .expect(422);
      expect(refused.body.details).toEqual([
        { path: 'clientSecret', message: 'Informe a chave secreta do aplicativo.' },
        { path: 'configId', message: 'Informe o ID da configuração de login.' },
      ]);

      await admin.client.delete('/integrations/networks/instagram').expect(200);
      expect(await rowOf('INSTAGRAM')).toBeNull();
    });
  });

  it('Instagram: grava, mantém e troca a configuração de login; as outras redes a recusam', async () => {
    const path = '/integrations/networks/instagram';
    const first = await admin.client
      .put(path)
      .send({ clientId: 'meta-1', clientSecret: 'segredo-ig-1', configId: 'config-1' })
      .expect(200);
    expect(first.body).toMatchObject({ clientId: 'meta-1', configId: 'config-1', configured: true });
    expect((await rowOf('INSTAGRAM'))?.options).toEqual({ configId: 'config-1' });

    const kept = await admin.client.put(path).send({ clientId: 'meta-1' }).expect(200);
    expect(kept.body.configId).toBe('config-1');
    const swapped = await admin.client
      .put(path)
      .send({ clientId: 'meta-1', configId: 'config-2' })
      .expect(200);
    expect(swapped.body).toMatchObject({ configId: 'config-2', secretSet: true });

    // Outro aplicativo: a configuração gravada pertence ao anterior.
    const other = await admin.client
      .put(path)
      .send({ clientId: 'meta-2', clientSecret: 'segredo-ig-2' })
      .expect(422);
    expect(other.body.details).toEqual([
      { path: 'configId', message: 'Informe o ID da configuração de login.' },
    ]);
    const refused = await admin.client
      .put('/integrations/networks/facebook')
      .send({ clientId: 'meta-1', clientSecret: 'segredo-fb', configId: 'config-1' })
      .expect(422);
    expect(refused.body.details).toEqual([
      { path: 'configId', message: 'Esta rede não usa configuração de login.' },
    ]);
    await admin.client.delete(path).expect(200);
  });

  describe('DELETE /integrations/networks/:network', () => {
    it('apagar o painel devolve o aplicativo do ambiente, na hora', async () => {
      const saved = await admin.client
        .put('/integrations/networks/facebook')
        .send({ clientId: 'meta-app-do-painel', clientSecret: META_PANEL_SECRET })
        .expect(200);
      expect(saved.body).toMatchObject({
        clientId: 'meta-app-do-painel',
        source: 'PANEL',
        envFallback: true, // o ambiente também define este aplicativo
      });
      const providers = ctx.app.get(OAuthProviders);
      expect(authorizeUrl(providers, 'FACEBOOK')).toContain('client_id=meta-app-do-painel');

      const cleared = await admin.client.delete('/integrations/networks/facebook').expect(200);
      expect(networkIntegrationSchema.parse(cleared.body)).toMatchObject({
        network: 'FACEBOOK',
        clientId: 'meta-app-do-ambiente',
        secretSet: true,
        source: 'ENV',
        envFallback: true,
        configured: true,
        updatedAt: null,
        updatedBy: null,
      });
      expectNoSecrets(cleared.body);
      expect(await rowOf('FACEBOOK')).toBeNull();
      expect(authorizeUrl(providers, 'FACEBOOK')).toContain('client_id=meta-app-do-ambiente');
      expect((await getConfig()).networksConfigured).toContain('FACEBOOK');

      const audits = await auditsOf('integration.cleared', 'FACEBOOK');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        userId: admin.user.id,
        workspaceId: null,
        meta: { integration: 'FACEBOOK', fields: ['clientId', 'clientSecret'] },
      });
      expectNoSecrets(audits);
    });

    it('sem linha no painel é idempotente: devolve o estado atual e não audita de novo', async () => {
      const again = await admin.client.delete('/integrations/networks/facebook').expect(200);
      expect(again.body).toMatchObject({ source: 'ENV', clientId: 'meta-app-do-ambiente' });
      expect(await auditsOf('integration.cleared', 'FACEBOOK')).toHaveLength(1);

      const never = await admin.client.delete('/integrations/networks/youtube').expect(200);
      expect(never.body).toMatchObject({ network: 'YOUTUBE', source: 'NONE', configured: false });
      expect(await auditsOf('integration.cleared', 'YOUTUBE')).toHaveLength(0);
    });

    it('rede sem reserva no ambiente deixa de estar configurada: registros e GET /config acompanham', async () => {
      expect((await getConfig()).networksConfigured).toContain('TIKTOK');
      const cleared = await admin.client.delete('/integrations/networks/tiktok').expect(200);
      expect(cleared.body).toMatchObject({
        network: 'TIKTOK',
        clientId: null,
        secretSet: false,
        source: 'NONE',
        configured: false,
      });

      expect((await getConfig()).networksConfigured).toEqual(['FACEBOOK']);
      expect(ctx.app.get(OAuthProviders).isConfigured('TIKTOK')).toBe(false);
      expect(() => ctx.app.get(OAuthProviders).get('TIKTOK')).toThrow(
        'A conexão com TikTok ainda não foi configurada neste servidor.',
      );
      let thrown: unknown;
      try {
        ctx.app.get(PublishAdapters).get('TIKTOK_VIDEO');
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ProviderError);
      expect(thrown).toMatchObject({ code: 'NOT_CONFIGURED' });
    });
  });

  it('updatedBy volta null quando quem gravou saiu do sistema (a data continua)', async () => {
    await admin.client
      .put('/integrations/networks/youtube')
      .send({ clientId: 'google-cliente-x', clientSecret: YOUTUBE_SECRET })
      .expect(200);
    // É o que o banco faz ao remover o usuário (ON DELETE SET NULL).
    await ctx.prisma.integrationSetting.update({ where: { key: 'YOUTUBE' }, data: { updatedById: null } });
    const youtube = await getNetwork('YOUTUBE');
    expect(youtube).toMatchObject({ source: 'PANEL', updatedBy: null });
    expect(youtube.updatedAt).not.toBeNull();
    await admin.client.delete('/integrations/networks/youtube').expect(200);
  });

  it('connectedAccounts soma as contas da rede em TODAS as áreas de trabalho', async () => {
    const [first, second] = [await createWorkspace(ctx), await createWorkspace(ctx)];
    await createConnection(ctx, { workspaceId: first.id, network: 'YOUTUBE' });
    await createConnection(ctx, { workspaceId: second.id, network: 'YOUTUBE' });
    await createConnection(ctx, { workspaceId: second.id, network: 'TIKTOK', status: 'EXPIRED' });

    // O Admin está em uma terceira área e mesmo assim vê o total do sistema.
    expect(admin.workspaceId).not.toBe(first.id);
    expect((await getNetwork('YOUTUBE')).connectedAccounts).toBe(2);
    expect((await getNetwork('TIKTOK')).connectedAccounts).toBe(1);
    expect((await getNetwork('INSTAGRAM')).connectedAccounts).toBe(0);
    // Operar em outra área (cabeçalho de área do Admin) não muda a contagem.
    const elsewhere = await admin.client.inWorkspace(first.id).get('/integrations').expect(200);
    expect(
      integrationsResponseSchema.parse(elsewhere.body).networks.find((item) => item.network === 'YOUTUBE'),
    ).toMatchObject({ connectedAccounts: 2 });

    const saved = await admin.client
      .put('/integrations/networks/youtube')
      .send({ clientId: 'google-cliente-0', clientSecret: YOUTUBE_SECRET })
      .expect(200);
    expect(saved.body.connectedAccounts).toBe(2);
    await admin.client.delete('/integrations/networks/youtube').expect(200);
  });

  it('outro processo (o worker) enxerga a gravação em instantes, pelo aviso do Redis', async () => {
    // Um segundo serviço com a própria conexão Redis, como o worker em produção: mesmo banco, mesmo prefixo.
    const workerRedis = new RedisService(ctx.config);
    await workerRedis.onModuleInit();
    const worker = new DbIntegrationSettings(ctx.config, ctx.prisma, ctx.app.get(TokenCipher), workerRedis);
    await worker.onModuleInit();
    try {
      // A assinatura do canal é compartilhada por conexão: esperar esta garante que a do serviço está ativa.
      (await workerRedis.subscribe(INTEGRATIONS_CHANNEL_NAME, () => undefined))();
      const workerProviders = new OAuthProvidersRegistry(ctx.config, ctx.app.get(ProviderHttpClient), worker);
      expect(worker.network('YOUTUBE').configured).toBe(false);
      expect(workerProviders.isConfigured('YOUTUBE')).toBe(false);
      const versionBefore = worker.version;

      const startedAt = Date.now();
      await admin.client
        .put('/integrations/networks/youtube')
        .send({ clientId: 'google-cliente-1', clientSecret: YOUTUBE_SECRET })
        .expect(200);
      await until(() => worker.version !== versionBefore, 5_000, 'o worker recarregar pelo aviso do Redis');
      // Bem antes da recarga periódica (30 s): foi o aviso.
      expect(Date.now() - startedAt).toBeLessThan(5_000);

      expect(worker.network('YOUTUBE')).toMatchObject({
        clientId: 'google-cliente-1',
        clientSecret: YOUTUBE_SECRET,
        source: 'PANEL',
      });
      expect(workerProviders.isConfigured('YOUTUBE')).toBe(true);
      expect(authorizeUrl(workerProviders, 'YOUTUBE')).toContain('client_id=google-cliente-1');

      // Apagar também chega: o worker deixa de ter o provedor.
      const versionSaved = worker.version;
      await admin.client.delete('/integrations/networks/youtube').expect(200);
      await until(() => worker.version !== versionSaved, 5_000, 'o worker recarregar depois do DELETE');
      expect(workerProviders.isConfigured('YOUTUBE')).toBe(false);
    } finally {
      await worker.onModuleDestroy();
      await workerRedis.onModuleDestroy();
    }
  });

  describe('IA (sem chave no ambiente)', () => {
    const rate = (): RateCounterService => ctx.app.get(RateCounterService);
    const adapt = (user: LoggedUser) =>
      user.client
        .post('/texts/adapt')
        .send({ baseText: 'Texto-base do vídeo', destinations: ['INSTAGRAM_REELS'] });
    /** Testa a chave com a cota de testes do Admin zerada (o limite tem teste próprio) e confere o status. */
    const testKey = async (status: number, user: LoggedUser = admin) => {
      await rate().reset(`integrations-ai-test:${user.user.id}`);
      return user.client.post('/integrations/ai/test').expect(status);
    };

    it('sem chave em uso, o teste responde 409 e a adaptação só copia o texto-base', async () => {
      const response = await testKey(409);
      expect(response.body.code).toBe('PROVIDER_NOT_CONFIGURED');
      expect((await getConfig()).aiEnabled).toBe(false);
      const adapted = await adapt(client).expect(200);
      expect(adapted.body).toMatchObject({ aiGenerated: false, model: null });
      expect(anthropic.calls).toHaveLength(0);
    });

    it('PUT precisa de ao menos um campo', async () => {
      const response = await admin.client.put('/integrations/ai').send({}).expect(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(await rowOf('AI')).toBeNull();
    });

    it('PUT só com o modelo, sem linha no painel, cria a linha sem chave', async () => {
      const response = await admin.client
        .put('/integrations/ai')
        .send({ model: 'claude-haiku-5-5' })
        .expect(200);
      const body = aiIntegrationSchema.parse(response.body);
      expect(body).toEqual(response.body);
      expect(body).toMatchObject({
        keySet: false,
        source: 'NONE',
        envFallback: false,
        model: 'claude-haiku-5-5',
        modelSource: 'PANEL',
        defaultModel: DEFAULT_AI_MODEL,
        updatedBy: { id: admin.user.id, name: 'Admin das Integrações' },
      });
      expect(body.updatedAt).not.toBeNull();
      expect(await rowOf('AI')).toMatchObject({
        clientId: null,
        secretEnc: null,
        options: { model: 'claude-haiku-5-5' },
      });
      expect((await auditsOf('integration.updated', 'AI')).at(-1)?.meta).toEqual({
        integration: 'AI',
        fields: ['model'],
      });
      expect((await getConfig()).aiEnabled).toBe(false);
    });

    it('PUT com a chave mantém o modelo gravado; a chave fica cifrada e fora da resposta e da auditoria', async () => {
      const response = await admin.client
        .put('/integrations/ai')
        .send({ apiKey: `${AI_PANEL_KEY}\n` })
        .expect(200);
      expect(aiIntegrationSchema.parse(response.body)).toMatchObject({
        keySet: true,
        source: 'PANEL',
        envFallback: false,
        model: 'claude-haiku-5-5',
        modelSource: 'PANEL',
      });
      expectNoSecrets(response.body);
      expectNoSecrets((await admin.client.get('/integrations').expect(200)).body);

      const row = await rowOf('AI');
      expect(row?.secretEnc).toMatch(/^v1\./);
      expect(row?.secretEnc).not.toContain(AI_PANEL_KEY);
      expect(ctx.app.get(TokenCipher).decrypt(row?.secretEnc ?? '')).toBe(AI_PANEL_KEY);
      expect(row?.options).toEqual({ model: 'claude-haiku-5-5' });

      const audits = await auditsOf('integration.updated', 'AI');
      expect(audits.at(-1)).toMatchObject({
        workspaceId: null,
        meta: { integration: 'AI', fields: ['apiKey'] },
      });
      expectNoSecrets(audits);
      expect((await getConfig()).aiEnabled).toBe(true);
    });

    it('teste da chave aceita: consulta a ficha do modelo em uso com a chave do painel, sem gerar texto', async () => {
      const response = await testKey(200);
      expect(aiTestResponseSchema.parse(response.body)).toEqual({
        ok: true,
        model: 'claude-haiku-5-5',
        message:
          'Tudo certo: a Anthropic aceitou a chave e conhece o modelo Modelo claude-haiku-5-5 (claude-haiku-5-5).',
      });
      expect(anthropic.calls).toEqual([
        {
          method: 'GET',
          url: '/v1/models/claude-haiku-5-5',
          authorization: `Bearer ${AI_PANEL_KEY}`,
          body: null,
        },
      ]);
      const audits = await auditsOf('integration.ai_tested', 'AI');
      expect(audits.at(-1)).toMatchObject({
        userId: admin.user.id,
        workspaceId: null,
        meta: {
          integration: 'AI',
          model: 'claude-haiku-5-5',
          ok: true,
          outcome: 'accepted',
          origin: 'PANEL',
        },
      });
      expectNoSecrets(audits);
    });

    it.each([
      [401, 'authentication_error', 'key_rejected', /^A Anthropic recusou a chave\./],
      [403, 'permission_error', 'key_forbidden', /não tem permissão/],
      [404, 'not_found_error', 'model_unknown', /esta conta não conhece o modelo "claude-haiku-5-5"/],
      [429, 'rate_limit_error', 'rate_limited', /limite de pedidos da Anthropic/],
      [529, 'overloaded_error', 'overloaded', /sobrecarregada ou instável/],
    ] as const)(
      'teste da chave com HTTP %i da Anthropic: 200 com ok=false e a frase pronta',
      async (status, type, outcome, phrase) => {
        anthropic.respond = (_call, response) => anthropicError(response, status, type);
        const response = await testKey(200);
        const body = aiTestResponseSchema.parse(response.body);
        expect(body).toMatchObject({ ok: false, model: 'claude-haiku-5-5' });
        expect(body.message).toMatch(phrase);
        expect(body.message).not.toContain('detalhe cru');
        expectNoSecrets(response.body);
        // Uma consulta só: o teste relata o que a Anthropic respondeu agora, sem nova tentativa.
        expect(anthropic.calls).toHaveLength(1);
        expect((await auditsOf('integration.ai_tested', 'AI')).at(-1)?.meta).toMatchObject({
          ok: false,
          outcome,
        });
      },
    );

    it('teste da chave sem resposta da Anthropic (conexão derrubada)', async () => {
      anthropic.respond = null;
      const response = await testKey(200);
      expect(aiTestResponseSchema.parse(response.body)).toMatchObject({
        ok: false,
        model: 'claude-haiku-5-5',
      });
      expect(response.body.message).toMatch(/^Sem resposta da Anthropic\./);
      expect((await auditsOf('integration.ai_tested', 'AI')).at(-1)?.meta).toMatchObject({
        ok: false,
        outcome: 'no_response',
      });
    });

    it(`no máximo ${AI_TEST_RATE_LIMIT} testes por minuto por Admin: o seguinte recebe 429 com retryAfterSeconds`, async () => {
      const other = await createLoggedUser(ctx, 'ADMIN');
      await rate().reset(`integrations-ai-test:${admin.user.id}`);
      for (let attempt = 0; attempt < AI_TEST_RATE_LIMIT; attempt += 1) {
        await admin.client.post('/integrations/ai/test').expect(200);
      }
      const limited = await admin.client.post('/integrations/ai/test').expect(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
      expect(limited.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(60);
      expect(limited.headers['retry-after']).toBe(String(limited.body.retryAfterSeconds));
      expect(anthropic.calls).toHaveLength(AI_TEST_RATE_LIMIT);
      // O limite é por Admin: outro Admin testa normalmente.
      await other.client.post('/integrations/ai/test').expect(200);
    });

    it('a adaptação de texto usa a chave e o modelo gravados no painel, e a troca vale no pedido seguinte', async () => {
      const first = await adapt(client).expect(200);
      expect(first.body).toMatchObject({
        aiGenerated: true,
        model: 'claude-haiku-5-5',
        texts: [{ destination: 'INSTAGRAM_REELS', body: 'Legenda adaptada pela IA', aiGenerated: true }],
      });
      expect(anthropic.calls).toHaveLength(1);
      expect(anthropic.calls[0]).toMatchObject({
        method: 'POST',
        url: '/v1/messages',
        authorization: `Bearer ${AI_PANEL_KEY}`,
      });
      expect(anthropic.calls[0]?.body?.['model']).toBe('claude-haiku-5-5');

      // O Admin troca a chave e o modelo: o pedido seguinte já sai com os novos, sem reiniciar nada.
      const saved = await admin.client
        .put('/integrations/ai')
        .send({ apiKey: AI_PANEL_KEY_2, model: 'claude-sonnet-5-5' })
        .expect(200);
      expect(saved.body).toMatchObject({ keySet: true, model: 'claude-sonnet-5-5', modelSource: 'PANEL' });
      expect((await auditsOf('integration.updated', 'AI')).at(-1)?.meta).toEqual({
        integration: 'AI',
        fields: ['apiKey', 'model'],
      });

      const second = await adapt(client).expect(200);
      expect(second.body).toMatchObject({ aiGenerated: true, model: 'claude-sonnet-5-5' });
      expect(anthropic.calls[1]?.authorization).toBe(`Bearer ${AI_PANEL_KEY_2}`);
      expect(anthropic.calls[1]?.body?.['model']).toBe('claude-sonnet-5-5');
    });

    it('model: null volta ao modelo padrão e mantém a chave; modelo omitido mantém o gravado', async () => {
      const kept = await admin.client.put('/integrations/ai').send({ apiKey: AI_PANEL_KEY }).expect(200);
      expect(kept.body).toMatchObject({ model: 'claude-sonnet-5-5', modelSource: 'PANEL' });

      const response = await admin.client.put('/integrations/ai').send({ model: null }).expect(200);
      expect(response.body).toMatchObject({
        keySet: true,
        source: 'PANEL',
        model: DEFAULT_AI_MODEL,
        modelSource: 'DEFAULT',
      });
      expect((await rowOf('AI'))?.options).toBeNull();
      expect((await auditsOf('integration.updated', 'AI')).at(-1)?.meta).toEqual({
        integration: 'AI',
        fields: ['model'],
      });
      await testKey(200);
      expect(anthropic.calls.at(-1)).toMatchObject({
        url: `/v1/models/${DEFAULT_AI_MODEL}`,
        authorization: `Bearer ${AI_PANEL_KEY}`,
      });
    });

    it('DELETE apaga chave e modelo do painel; sem ambiente, a IA fica desligada na hora; repetir é idempotente', async () => {
      await admin.client.put('/integrations/ai').send({ model: 'claude-haiku-5-5' }).expect(200);
      const cleared = await admin.client.delete('/integrations/ai').expect(200);
      expect(aiIntegrationSchema.parse(cleared.body)).toEqual({
        keySet: false,
        source: 'NONE',
        envFallback: false,
        model: DEFAULT_AI_MODEL,
        modelSource: 'DEFAULT',
        defaultModel: DEFAULT_AI_MODEL,
        updatedAt: null,
        updatedBy: null,
      });
      expect(await rowOf('AI')).toBeNull();
      const audits = await auditsOf('integration.cleared', 'AI');
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        workspaceId: null,
        meta: { integration: 'AI', fields: ['apiKey', 'model'] },
      });
      expectNoSecrets(audits);

      expect((await getConfig()).aiEnabled).toBe(false);
      anthropic.calls.length = 0;
      expect((await adapt(client).expect(200)).body).toMatchObject({ aiGenerated: false, model: null });
      await testKey(409);
      expect(anthropic.calls).toHaveLength(0);

      await admin.client.delete('/integrations/ai').expect(200);
      expect(await auditsOf('integration.cleared', 'AI')).toHaveLength(1);
    });

    it('tirar o modelo de uma linha que só tinha o modelo apaga a linha', async () => {
      await admin.client.put('/integrations/ai').send({ model: 'claude-haiku-5-5' }).expect(200);
      expect(await rowOf('AI')).not.toBeNull();
      const response = await admin.client.put('/integrations/ai').send({ model: null }).expect(200);
      expect(response.body).toMatchObject({
        keySet: false,
        modelSource: 'DEFAULT',
        updatedAt: null,
        updatedBy: null,
      });
      expect(await rowOf('AI')).toBeNull();
    });
  });

  it('nenhum segredo foi parar na auditoria deste arquivo', async () => {
    const audits = await ctx.prisma.auditLog.findMany({ where: { action: { startsWith: 'integration.' } } });
    expect(audits.length).toBeGreaterThan(10);
    expectNoSecrets(audits);
    expect(stringify(audits)).not.toMatch(/v1\.[A-Za-z0-9_-]+\./); // nem o envelope cifrado
  });
});

describe('integrações pelo painel: simulação ligada e chaves no ambiente', () => {
  let ctx: TestApp;
  let admin: LoggedUser;

  beforeAll(async () => {
    ctx = await createIntegrationsApp({
      PROVIDERS_SIMULATION: 'true',
      ANTHROPIC_API_KEY: AI_ENV_KEY,
      AI_MODEL: 'claude-sonnet-5-5',
    });
    admin = await createLoggedUser(ctx, 'ADMIN');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('as chaves das redes ficam gravadas, mas a simulação continua valendo', async () => {
    const before = ctx.app.get(OAuthProviders).get('TIKTOK');
    expect(before).toBeInstanceOf(SimulationOAuthProvider);

    const saved = await admin.client
      .put('/integrations/networks/TIKTOK') // maiúsculas também valem
      .send({ clientId: 'tt-chave-9', clientSecret: TIKTOK_SECRET })
      .expect(200);
    expect(saved.body).toMatchObject({
      network: 'TIKTOK',
      clientId: 'tt-chave-9',
      source: 'PANEL',
      configured: true,
    });

    const overview = integrationsResponseSchema.parse(
      (await admin.client.get('/integrations').expect(200)).body,
    );
    expect(overview.simulation).toBe(true);
    expect(overview.networks.filter((item) => item.configured).map((item) => item.network)).toEqual([
      'TIKTOK',
    ]);

    const config = (await admin.client.get('/config').expect(200)).body as AppConfigResponse;
    expect(config).toMatchObject({ simulation: true, networksConfigured: [...NETWORKS] });
    expect(ctx.app.get(OAuthProviders).get('TIKTOK')).toBe(before);
    for (const network of NETWORKS) expect(ctx.app.get(OAuthProviders).isConfigured(network)).toBe(true);
  });

  it('IA: o ambiente é a reserva da chave e do modelo; o painel tem precedência e apagar devolve o ambiente', async () => {
    const initial = integrationsResponseSchema.parse(
      (await admin.client.get('/integrations').expect(200)).body,
    );
    expect(initial.ai).toEqual({
      keySet: true,
      source: 'ENV',
      envFallback: true,
      model: 'claude-sonnet-5-5',
      modelSource: 'ENV',
      defaultModel: DEFAULT_AI_MODEL,
      updatedAt: null,
      updatedBy: null,
    });
    expect(JSON.stringify(initial)).not.toContain(AI_ENV_KEY);

    await admin.client.post('/integrations/ai/test').expect(200);
    expect(anthropic.calls.at(-1)).toMatchObject({
      url: '/v1/models/claude-sonnet-5-5',
      authorization: `Bearer ${AI_ENV_KEY}`,
    });
    const tested = await ctx.prisma.auditLog.findFirst({ where: { action: 'integration.ai_tested' } });
    expect(tested?.meta).toMatchObject({ origin: 'ENV', ok: true });

    const saved = await admin.client
      .put('/integrations/ai')
      .send({ apiKey: AI_PANEL_KEY, model: 'claude-haiku-5-5' })
      .expect(200);
    expect(saved.body).toMatchObject({
      keySet: true,
      source: 'PANEL',
      envFallback: true,
      model: 'claude-haiku-5-5',
      modelSource: 'PANEL',
    });
    await admin.client.post('/integrations/ai/test').expect(200);
    expect(anthropic.calls.at(-1)).toMatchObject({
      url: '/v1/models/claude-haiku-5-5',
      authorization: `Bearer ${AI_PANEL_KEY}`,
    });

    // Só o modelo sai do painel: volta o do ambiente, a chave do painel fica.
    const modelCleared = await admin.client.put('/integrations/ai').send({ model: null }).expect(200);
    expect(modelCleared.body).toMatchObject({
      source: 'PANEL',
      model: 'claude-sonnet-5-5',
      modelSource: 'ENV',
    });

    const cleared = await admin.client.delete('/integrations/ai').expect(200);
    expect(cleared.body).toMatchObject({
      keySet: true,
      source: 'ENV',
      envFallback: true,
      model: 'claude-sonnet-5-5',
      modelSource: 'ENV',
      updatedAt: null,
    });
    await admin.client.post('/integrations/ai/test').expect(200);
    expect(anthropic.calls.at(-1)).toMatchObject({
      url: '/v1/models/claude-sonnet-5-5',
      authorization: `Bearer ${AI_ENV_KEY}`,
    });
    expect((await admin.client.get('/config').expect(200)).body.aiEnabled).toBe(true);
  });
});
