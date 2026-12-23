import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { NETWORKS } from '@octopus/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import { TokenCipher } from '../../infra/crypto/token-cipher.js';
import type { PrismaService } from '../../infra/prisma/prisma.service.js';
import type { RedisService } from '../../infra/redis/redis.service.js';
import { DEFAULT_AI_MODEL } from '../texts/ai-client.js';
import { resolveIntegrations } from './integration-settings.js';
import {
  DbIntegrationSettings,
  INTEGRATIONS_CHANNEL_NAME,
  INTEGRATIONS_RELOAD_INTERVAL_MS,
} from './integration-settings.service.js';
import { panelEntry } from './testing/in-memory-integration-settings.js';

const key = (id: string): string => `${id}:${randomBytes(32).toString('base64')}`;
const KEYS = key('k1');

/** Credenciais vazias: nada do ambiente de quem roda os testes entra aqui. */
const NO_CREDENTIALS = {
  PROVIDERS_SIMULATION: 'false',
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

const configFor = (env: Record<string, string> = {}): AppConfig =>
  new AppConfig(
    loadEnv({
      DATABASE_URL: 'postgresql://octopus:octopus@127.0.0.1:1/inexistente',
      TOKEN_ENCRYPTION_KEYS: KEYS,
      ...NO_CREDENTIALS,
      ...env,
    }),
  );

interface Row {
  key: string;
  clientId: string | null;
  secretEnc: string | null;
  options: unknown;
  updatedAt: Date;
  updatedById: string | null;
}

/** O que o serviço usa do Prisma: a leitura da tabela. `rows` é o "banco"; `fail` simula o banco fora do ar. */
class FakeTable {
  rows: Row[] = [];
  fail: Error | null = null;
  reads = 0;

  readonly prisma = {
    integrationSetting: {
      findMany: (): Promise<Row[]> => {
        this.reads += 1;
        return this.fail ? Promise.reject(this.fail) : Promise.resolve(this.rows.map((row) => ({ ...row })));
      },
    },
  } as unknown as PrismaService;
}

/** O que o serviço usa do Redis: publicar e assinar um canal (entrega na hora, no mesmo processo). */
class FakeRedis {
  readonly published: { channel: string; message: string }[] = [];
  readonly listeners = new Set<(message: string) => void>();
  publishError: Error | null = null;
  /** 'pending' = Redis fora do ar: a assinatura nunca se completa. */
  subscribeMode: 'ok' | 'pending' | 'fail' = 'ok';

  readonly service = {
    publish: (channel: string, message: string): Promise<number> => {
      if (this.publishError) return Promise.reject(this.publishError);
      this.published.push({ channel, message });
      for (const listener of [...this.listeners]) listener(message);
      return Promise.resolve(this.listeners.size);
    },
    subscribe: (_channel: string, listener: (message: string) => void): Promise<() => void> => {
      if (this.subscribeMode === 'pending') return new Promise(() => undefined);
      if (this.subscribeMode === 'fail') return Promise.reject(new Error('conexão encerrada'));
      this.listeners.add(listener);
      return Promise.resolve(() => void this.listeners.delete(listener));
    },
  } as unknown as RedisService;
}

function setup(env: Record<string, string> = {}): {
  settings: DbIntegrationSettings;
  table: FakeTable;
  redis: FakeRedis;
  cipher: TokenCipher;
} {
  const config = configFor(env);
  const table = new FakeTable();
  const redis = new FakeRedis();
  const cipher = new TokenCipher(config);
  return {
    settings: new DbIntegrationSettings(config, table.prisma, cipher, redis.service),
    table,
    redis,
    cipher,
  };
}

const row = (rowKey: string, values: Partial<Omit<Row, 'key'>> = {}): Row => ({
  key: rowKey,
  clientId: null,
  secretEnc: null,
  options: null,
  updatedAt: new Date('2026-12-03T12:00:00.000Z'),
  updatedById: null,
  ...values,
});

/** Espera as recargas em segundo plano (disparadas por aviso ou pelo timer) terminarem. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe('resolveIntegrations (painel → ambiente → nada)', () => {
  const env = (overrides: Record<string, string> = {}) => configFor(overrides).env;

  it('sem painel e sem ambiente, nada está configurado e o modelo é o padrão do sistema', () => {
    const state = resolveIntegrations(env(), [], DEFAULT_AI_MODEL);
    for (const network of NETWORKS) {
      expect(state.networks[network]).toEqual({
        network,
        clientId: null,
        clientSecret: null,
        configId: null,
        source: 'NONE',
        envFallback: false,
        configured: false,
        panel: null,
      });
    }
    expect(state.ai).toEqual({
      apiKey: null,
      source: 'NONE',
      envFallback: false,
      model: DEFAULT_AI_MODEL,
      modelSource: 'DEFAULT',
      panel: null,
    });
  });

  it('o ambiente vale como reserva, cada rede com as suas variáveis', () => {
    const state = resolveIntegrations(
      env({
        META_APP_ID: 'meta-app',
        META_APP_SECRET: 'meta-segredo',
        INSTAGRAM_APP_ID: 'ig-app',
        INSTAGRAM_APP_SECRET: 'ig-segredo',
        INSTAGRAM_LOGIN_CONFIG_ID: 'ig-config',
        TIKTOK_CLIENT_KEY: 'tt-chave',
        TIKTOK_CLIENT_SECRET: 'tt-segredo',
        GOOGLE_CLIENT_ID: 'google-cliente',
        GOOGLE_CLIENT_SECRET: 'google-segredo',
        ANTHROPIC_API_KEY: 'chave-env',
        AI_MODEL: 'claude-sonnet-5-5',
      }),
      [],
      DEFAULT_AI_MODEL,
    );
    expect(
      NETWORKS.map((network) => [state.networks[network].clientId, state.networks[network].clientSecret]),
    ).toEqual([
      ['meta-app', 'meta-segredo'],
      ['ig-app', 'ig-segredo'],
      ['tt-chave', 'tt-segredo'],
      ['google-cliente', 'google-segredo'],
    ]);
    for (const network of NETWORKS) {
      expect(state.networks[network]).toMatchObject({ source: 'ENV', envFallback: true, configured: true });
    }
    expect(state.ai).toMatchObject({
      apiKey: 'chave-env',
      source: 'ENV',
      envFallback: true,
      model: 'claude-sonnet-5-5',
      modelSource: 'ENV',
    });
  });

  it('o painel tem precedência sobre o ambiente e informa que o ambiente também define a chave', () => {
    const updatedAt = new Date('2026-12-01T10:00:00.000Z');
    const state = resolveIntegrations(
      env({
        GOOGLE_CLIENT_ID: 'cliente-env',
        GOOGLE_CLIENT_SECRET: 'segredo-env',
        ANTHROPIC_API_KEY: 'chave-env',
      }),
      [
        panelEntry('YOUTUBE', {
          clientId: 'cliente-painel',
          secret: 'segredo-painel',
          updatedAt,
          updatedById: 'u1',
        }),
        panelEntry('AI', { secret: 'chave-painel', model: 'claude-haiku-5-5', updatedAt, updatedById: 'u1' }),
      ],
      DEFAULT_AI_MODEL,
    );
    expect(state.networks.YOUTUBE).toEqual({
      network: 'YOUTUBE',
      clientId: 'cliente-painel',
      clientSecret: 'segredo-painel',
      configId: null,
      source: 'PANEL',
      envFallback: true,
      configured: true,
      panel: { updatedAt, updatedById: 'u1' },
    });
    expect(state.ai).toEqual({
      apiKey: 'chave-painel',
      source: 'PANEL',
      envFallback: true,
      model: 'claude-haiku-5-5',
      modelSource: 'PANEL',
      panel: { updatedAt, updatedById: 'u1' },
    });
  });

  it('Instagram só fica configurado com a configuração de login, no ambiente e no painel', () => {
    const half = { INSTAGRAM_APP_ID: 'app', INSTAGRAM_APP_SECRET: 'segredo' };
    const panel = { clientId: 'app-painel', secret: 'segredo-painel' };
    const instagram = (overrides: Record<string, string>, configId?: string) =>
      resolveIntegrations(
        env(overrides),
        [panelEntry('INSTAGRAM', { ...panel, ...(configId ? { configId } : {}) })],
        DEFAULT_AI_MODEL,
      ).networks.INSTAGRAM;
    expect(instagram(half)).toMatchObject({ source: 'NONE', configured: false, envFallback: false });
    expect(instagram({ ...half, INSTAGRAM_LOGIN_CONFIG_ID: 'cfg-env' })).toMatchObject({
      source: 'ENV',
      configId: 'cfg-env',
    });
    expect(instagram(half, 'cfg-painel')).toMatchObject({
      source: 'PANEL',
      configId: 'cfg-painel',
      configured: true,
    });
  });

  it('aplicativo pela metade não configura a rede, venha do ambiente ou do painel', () => {
    const state = resolveIntegrations(
      env({ META_APP_ID: 'só-o-id', TIKTOK_CLIENT_SECRET: 'só-o-segredo' }),
      [panelEntry('INSTAGRAM', { clientId: 'ig-sem-segredo' }), panelEntry('YOUTUBE', { secret: 'sem-id' })],
      DEFAULT_AI_MODEL,
    );
    for (const network of NETWORKS) {
      expect(state.networks[network]).toMatchObject({
        clientId: null,
        clientSecret: null,
        configId: null,
        source: 'NONE',
        envFallback: false,
        configured: false,
        panel: null,
      });
    }
  });

  it('na IA, chave e modelo são independentes: a linha pode ter só um dos dois', () => {
    const onlyModel = resolveIntegrations(
      env({ ANTHROPIC_API_KEY: 'chave-env', AI_MODEL: 'claude-sonnet-5-5' }),
      [panelEntry('AI', { model: 'claude-haiku-5-5' })],
      DEFAULT_AI_MODEL,
    );
    expect(onlyModel.ai).toMatchObject({
      apiKey: 'chave-env',
      source: 'ENV',
      model: 'claude-haiku-5-5',
      modelSource: 'PANEL',
    });
    expect(onlyModel.ai.panel).not.toBeNull();

    const onlyKey = resolveIntegrations(
      env({ AI_MODEL: 'claude-sonnet-5-5' }),
      [panelEntry('AI', { secret: 'chave-painel' })],
      DEFAULT_AI_MODEL,
    );
    expect(onlyKey.ai).toMatchObject({
      apiKey: 'chave-painel',
      source: 'PANEL',
      envFallback: false,
      model: 'claude-sonnet-5-5',
      modelSource: 'ENV',
    });
  });
});

describe('DbIntegrationSettings (retrato em memória)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('antes da primeira carga vale o ambiente; a carga da subida traz o painel, com o segredo decifrado', async () => {
    const { settings, table, cipher } = setup({
      GOOGLE_CLIENT_ID: 'cliente-env',
      GOOGLE_CLIENT_SECRET: 'segredo-env',
    });
    table.rows = [
      row('YOUTUBE', {
        clientId: 'cliente-painel',
        secretEnc: cipher.encrypt('segredo-painel'),
        updatedById: 'u1',
      }),
      row('AI', { secretEnc: cipher.encrypt('chave-painel'), options: { model: 'claude-haiku-5-5' } }),
    ];
    expect(settings.version).toBe(0);
    expect(settings.network('YOUTUBE')).toMatchObject({ clientId: 'cliente-env', source: 'ENV' });
    expect(settings.ai.apiKey).toBeNull();

    await settings.onModuleInit();
    try {
      expect(settings.version).toBe(1);
      expect(settings.network('YOUTUBE')).toMatchObject({
        clientId: 'cliente-painel',
        clientSecret: 'segredo-painel',
        source: 'PANEL',
        envFallback: true,
        panel: { updatedById: 'u1' },
      });
      expect(settings.ai).toMatchObject({
        apiKey: 'chave-painel',
        source: 'PANEL',
        model: 'claude-haiku-5-5',
        modelSource: 'PANEL',
      });
      expect(settings.networksConfigured).toEqual(['YOUTUBE']);
    } finally {
      await settings.onModuleDestroy();
    }
  });

  it('a versão só sobe quando o conteúdo muda', async () => {
    const { settings, table, cipher } = setup();
    await settings.reload();
    expect(settings.version).toBe(0); // painel vazio: igual ao retrato só com o ambiente

    const secretEnc = cipher.encrypt('segredo');
    table.rows = [row('TIKTOK', { clientId: 'chave', secretEnc })];
    await settings.reload();
    expect(settings.version).toBe(1);
    const snapshot = settings.snapshot;

    await settings.reload();
    await settings.reload();
    expect(settings.version).toBe(1);
    expect(settings.snapshot).toBe(snapshot); // sem mudança, o retrato é o mesmo objeto

    table.rows = [row('TIKTOK', { clientId: 'outra-chave', secretEnc })];
    await settings.reload();
    expect(settings.version).toBe(2);
    expect(settings.network('TIKTOK').clientId).toBe('outra-chave');

    table.rows = [];
    expect((await settings.reload()).version).toBe(3);
    expect(settings.network('TIKTOK')).toMatchObject({ source: 'NONE', configured: false });
  });

  it('com a simulação ligada, todas as redes contam como configuradas, sem olhar as chaves', async () => {
    const { settings } = setup({ PROVIDERS_SIMULATION: 'true' });
    await settings.reload();
    expect(settings.simulation).toBe(true);
    expect(settings.networksConfigured).toEqual([...NETWORKS]);
    expect(settings.network('FACEBOOK').configured).toBe(false);
  });

  it('segredo que não decifra conta como ausente: segue o ambiente e registra o erro uma vez, sem o valor', async () => {
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { settings, table } = setup({
      META_APP_ID: 'app-env',
      META_APP_SECRET: 'segredo-env',
      ANTHROPIC_API_KEY: 'chave-env',
    });
    // Cifrados com OUTRA chave do cofre (como se TOKEN_ENCRYPTION_KEYS tivesse sido trocada sem manter a antiga).
    const otherCipher = new TokenCipher(configFor({ TOKEN_ENCRYPTION_KEYS: key('antiga') }));
    const lostSecret = otherCipher.encrypt('segredo-perdido-do-painel');
    const lostKey = otherCipher.encrypt('chave-perdida-do-painel');
    table.rows = [
      row('FACEBOOK', { clientId: 'app-painel', secretEnc: lostSecret }),
      row('INSTAGRAM', {
        options: { configId: 'cfg' },
        clientId: 'ig-painel',
        secretEnc: 'isto-nao-e-um-envelope',
      }),
      row('AI', { secretEnc: lostKey, options: { model: 'claude-haiku-5-5' } }),
    ];

    await settings.reload();
    expect(settings.network('FACEBOOK')).toMatchObject({
      clientId: 'app-env',
      clientSecret: 'segredo-env',
      source: 'ENV',
      panel: null,
    });
    expect(settings.network('INSTAGRAM')).toMatchObject({ source: 'NONE', configured: false });
    // Na IA o modelo do painel continua valendo; só a chave cai para o ambiente.
    expect(settings.ai).toMatchObject({ apiKey: 'chave-env', source: 'ENV', model: 'claude-haiku-5-5' });

    expect(errors).toHaveBeenCalledTimes(3);
    const logged = errors.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('FACEBOOK');
    expect(logged).toContain('UNKNOWN_KEY');
    expect(logged).toContain('MALFORMED');
    for (const secret of [
      lostSecret,
      lostKey,
      'isto-nao-e-um-envelope',
      'segredo-perdido',
      'chave-perdida',
    ]) {
      expect(logged).not.toContain(secret);
    }

    // As recargas seguintes não repetem o erro; uma gravação nova (outro envelope) volta a relatar.
    await settings.reload();
    await settings.reload();
    expect(errors).toHaveBeenCalledTimes(3);
    table.rows = [row('FACEBOOK', { clientId: 'app-painel', secretEnc: otherCipher.encrypt('outro') })];
    await settings.reload();
    expect(errors).toHaveBeenCalledTimes(4);
  });

  it('se a leitura do banco falha, o erro sobe e o retrato anterior continua valendo', async () => {
    const { settings, table, cipher } = setup();
    table.rows = [row('YOUTUBE', { clientId: 'cliente', secretEnc: cipher.encrypt('segredo') })];
    await settings.reload();
    const before = settings.snapshot;

    table.fail = new Error('banco fora do ar');
    await expect(settings.reload()).rejects.toThrow('banco fora do ar');
    expect(settings.snapshot).toBe(before);

    // A fila de recargas não fica presa na falha.
    table.fail = null;
    table.rows = [];
    expect((await settings.reload()).version).toBe(before.version + 1);
  });

  it('a subida falha se o banco não responde (não segue só com o ambiente)', async () => {
    const { settings, table } = setup({ META_APP_ID: 'app-env', META_APP_SECRET: 'segredo-env' });
    table.fail = new Error('banco fora do ar');
    await expect(settings.onModuleInit()).rejects.toThrow('banco fora do ar');
    await settings.onModuleDestroy();
  });

  it('notifyChanged recarrega este processo e publica um aviso sem chave nenhuma', async () => {
    const { settings, table, redis, cipher } = setup();
    await settings.onModuleInit();
    try {
      table.rows = [row('FACEBOOK', { clientId: 'app', secretEnc: cipher.encrypt('segredo-do-app') })];
      const readsBefore = table.reads;
      const snapshot = await settings.notifyChanged();

      expect(snapshot.networks.FACEBOOK.clientSecret).toBe('segredo-do-app');
      expect(settings.version).toBe(1);
      expect(redis.published).toHaveLength(1);
      const [notice] = redis.published;
      expect(notice?.channel).toBe(INTEGRATIONS_CHANNEL_NAME);
      expect(Object.keys(JSON.parse(notice?.message ?? '{}') as object)).toEqual(['origin']);
      expect(notice?.message).not.toContain('segredo-do-app');
      // O próprio aviso volta pela assinatura, mas este processo já recarregou: não lê o banco de novo.
      await settle();
      expect(table.reads).toBe(readsBefore + 1);
    } finally {
      await settings.onModuleDestroy();
    }
  });

  it('o aviso de OUTRO processo faz este recarregar (é assim que a troca feita na API chega ao worker)', async () => {
    const api = setup();
    const config = configFor();
    // O "worker": outro serviço, lendo a mesma tabela e ouvindo o mesmo canal.
    const worker = new DbIntegrationSettings(config, api.table.prisma, api.cipher, api.redis.service);
    await api.settings.onModuleInit();
    await worker.onModuleInit();
    try {
      expect(worker.networksConfigured).toEqual([]);
      api.table.rows = [row('TIKTOK', { clientId: 'chave', secretEnc: api.cipher.encrypt('segredo') })];
      await api.settings.notifyChanged();
      await settle();

      expect(worker.version).toBe(1);
      expect(worker.network('TIKTOK')).toMatchObject({
        clientId: 'chave',
        clientSecret: 'segredo',
        source: 'PANEL',
      });
      expect(worker.networksConfigured).toEqual(['TIKTOK']);
    } finally {
      await api.settings.onModuleDestroy();
      await worker.onModuleDestroy();
    }
  });

  it('aviso ilegível também recarrega (ele só diz "releia o banco")', async () => {
    const { settings, table, redis, cipher } = setup();
    await settings.onModuleInit();
    try {
      table.rows = [row('YOUTUBE', { clientId: 'cliente', secretEnc: cipher.encrypt('segredo') })];
      for (const listener of redis.listeners) listener('isto não é JSON');
      await settle();
      expect(settings.network('YOUTUBE').source).toBe('PANEL');
    } finally {
      await settings.onModuleDestroy();
    }
  });

  it('com o Redis fora do ar, sobe do mesmo jeito e a gravação local continua valendo na hora', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { settings, table, redis, cipher } = setup();
    redis.subscribeMode = 'pending';
    redis.publishError = new Error('Connection is closed.');
    await settings.onModuleInit();
    try {
      table.rows = [
        row('INSTAGRAM', {
          options: { configId: 'cfg' },
          clientId: 'ig-app',
          secretEnc: cipher.encrypt('segredo'),
        }),
      ];
      const snapshot = await settings.notifyChanged();
      expect(snapshot.networks.INSTAGRAM.source).toBe('PANEL');
    } finally {
      await settings.onModuleDestroy();
    }
  });

  it('falha na assinatura do canal não derruba a subida', async () => {
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { settings, redis } = setup();
    redis.subscribeMode = 'fail';
    await settings.onModuleInit();
    await settle();
    expect(errors).toHaveBeenCalledTimes(1);
    await settings.onModuleDestroy();
  });

  it('recarrega a cada 30 s por garantia e para de vez no encerramento do módulo', async () => {
    vi.useFakeTimers();
    const { settings, table, redis, cipher } = setup();
    await settings.onModuleInit();
    expect(table.reads).toBe(1);
    expect(redis.listeners.size).toBe(1);

    // Mudança que chegou ao banco sem aviso (o aviso se perdeu): a recarga periódica pega.
    table.rows = [row('FACEBOOK', { clientId: 'app', secretEnc: cipher.encrypt('segredo') })];
    await vi.advanceTimersByTimeAsync(INTEGRATIONS_RELOAD_INTERVAL_MS - 1);
    expect(table.reads).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(table.reads).toBe(2);
    expect(settings.network('FACEBOOK').source).toBe('PANEL');

    await settings.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
    expect(redis.listeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(INTEGRATIONS_RELOAD_INTERVAL_MS * 3);
    expect(table.reads).toBe(2);
  });

  it('falha na recarga periódica vai para o log e a próxima tenta de novo', async () => {
    vi.useFakeTimers();
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { settings, table, cipher } = setup();
    await settings.onModuleInit();
    try {
      table.fail = new Error('banco fora do ar');
      await vi.advanceTimersByTimeAsync(INTEGRATIONS_RELOAD_INTERVAL_MS);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]?.[0])).toContain('banco fora do ar');

      table.fail = null;
      table.rows = [row('TIKTOK', { clientId: 'chave', secretEnc: cipher.encrypt('segredo') })];
      await vi.advanceTimersByTimeAsync(INTEGRATIONS_RELOAD_INTERVAL_MS);
      expect(settings.network('TIKTOK').source).toBe('PANEL');
    } finally {
      await settings.onModuleDestroy();
    }
  });
});
