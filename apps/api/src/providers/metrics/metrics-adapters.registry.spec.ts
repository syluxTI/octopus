import { NETWORKS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { AppConfig } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import {
  InMemoryIntegrationSettings,
  panelEntry,
} from '../../modules/integrations/testing/in-memory-integration-settings.js';
import { ProviderError } from '../provider.types.js';
import { SimulationMetricsAdapter } from '../simulation/simulation.metrics.js';
import { fakeFetch } from '../testing/fake-fetch.js';
import { FacebookMetricsAdapter } from './facebook.metrics.js';
import { InstagramMetricsAdapter } from './instagram.metrics.js';
import { MetricsAdaptersRegistry } from './metrics-adapters.registry.js';
import { TikTokMetricsAdapter } from './tiktok.metrics.js';
import { YouTubeMetricsAdapter } from './youtube.metrics.js';

const BASE_ENV = { DATABASE_URL: 'postgresql://polvo:polvo@127.0.0.1:5463/polvo' };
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
};

/** Registro com as chaves do ambiente informado; `settings.setPanel(...)` simula o Admin gravando pelo painel. */
function build(env: Record<string, string>): {
  adapters: MetricsAdaptersRegistry;
  settings: InMemoryIntegrationSettings;
} {
  const config = new AppConfig(loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS, ...env }));
  const settings = new InMemoryIntegrationSettings(config.env);
  return { adapters: new MetricsAdaptersRegistry(config, fakeFetch().http, settings), settings };
}

const registry = (env: Record<string, string>): MetricsAdaptersRegistry => build(env).adapters;

function notConfigured(adapters: MetricsAdaptersRegistry, network: (typeof NETWORKS)[number]): ProviderError {
  try {
    adapters.get(network);
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error(`esperava que ${network} não tivesse adaptador`);
}

describe('MetricsAdaptersRegistry', () => {
  it('com a simulação ligada, as quatro redes usam o adaptador de simulação', () => {
    const adapters = registry({
      PROVIDERS_SIMULATION: 'true',
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'segredo',
    });

    for (const network of NETWORKS) {
      const adapter = adapters.get(network);
      expect(adapter).toBeInstanceOf(SimulationMetricsAdapter);
      expect(adapter.network).toBe(network);
    }
  });

  it('sem simulação, só as redes com credenciais têm adaptador; as outras avisam em pt-BR', () => {
    const adapters = registry({ GOOGLE_CLIENT_ID: 'google-client-1', GOOGLE_CLIENT_SECRET: 'segredo' });

    expect(adapters.get('YOUTUBE')).toBeInstanceOf(YouTubeMetricsAdapter);
    for (const network of ['FACEBOOK', 'INSTAGRAM', 'TIKTOK'] as const) {
      let thrown: unknown;
      try {
        adapters.get(network);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ProviderError);
      expect(thrown).toMatchObject({ kind: 'UNKNOWN', code: 'NOT_CONFIGURED' });
      expect((thrown as ProviderError).message).toContain('não está configurada');
    }
  });

  it('com todas as credenciais, cada rede recebe o adaptador real', () => {
    const adapters = registry({
      META_APP_ID: 'meta-app-1',
      META_APP_SECRET: 'segredo-meta',
      INSTAGRAM_APP_ID: 'ig-app-1',
      INSTAGRAM_APP_SECRET: 'segredo-ig',
      INSTAGRAM_LOGIN_CONFIG_ID: 'ig-config-1',
      TIKTOK_CLIENT_KEY: 'tt-key-1',
      TIKTOK_CLIENT_SECRET: 'segredo-tt',
      GOOGLE_CLIENT_ID: 'google-client-1',
      GOOGLE_CLIENT_SECRET: 'segredo-google',
      META_GRAPH_VERSION: 'v27.0',
    });

    expect(adapters.get('FACEBOOK')).toBeInstanceOf(FacebookMetricsAdapter);
    expect(adapters.get('INSTAGRAM')).toBeInstanceOf(InstagramMetricsAdapter);
    expect(adapters.get('TIKTOK')).toBeInstanceOf(TikTokMetricsAdapter);
    expect(adapters.get('YOUTUBE')).toBeInstanceOf(YouTubeMetricsAdapter);
  });

  it('recusa a simulação em produção mesmo que a validação do ambiente seja contornada', () => {
    const env = {
      ...loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS }),
      APP_ENV: 'production' as const,
      PROVIDERS_SIMULATION: true,
    };

    expect(
      () =>
        new MetricsAdaptersRegistry(
          new AppConfig(env),
          fakeFetch().http,
          new InMemoryIntegrationSettings(env),
        ),
    ).toThrow(/produção/);
  });

  describe('chaves gravadas pelo painel (o registro remonta quando a versão do retrato muda)', () => {
    it('a rede ganha adaptador assim que o painel grava o aplicativo, e perde quando ele é apagado', () => {
      const { adapters, settings } = build({});
      expect(notConfigured(adapters, 'TIKTOK').code).toBe('NOT_CONFIGURED');

      settings.setPanel([panelEntry('TIKTOK', { clientId: 'chave', secret: 'segredo' })]);
      expect(adapters.get('TIKTOK')).toBeInstanceOf(TikTokMetricsAdapter);
      expect(notConfigured(adapters, 'YOUTUBE').code).toBe('NOT_CONFIGURED');

      settings.setPanel([]);
      const error = notConfigured(adapters, 'TIKTOK');
      expect(error).toMatchObject({ kind: 'UNKNOWN', code: 'NOT_CONFIGURED' });
      expect(error.message).toBe('A coleta de métricas do TikTok não está configurada neste servidor.');
    });

    it('apagar o painel de uma rede que o ambiente também define mantém o mesmo adaptador', () => {
      const { adapters, settings } = build({
        GOOGLE_CLIENT_ID: 'cliente-env',
        GOOGLE_CLIENT_SECRET: 'segredo',
      });
      const youtube = adapters.get('YOUTUBE');
      settings.setPanel([panelEntry('YOUTUBE', { clientId: 'cliente-painel', secret: 'segredo-painel' })]);
      expect(adapters.get('YOUTUBE')).toBe(youtube);
      settings.setPanel([]);
      expect(adapters.get('YOUTUBE')).toBe(youtube);
    });

    it('com a simulação ligada, o que o painel grava não é usado', () => {
      const { adapters, settings } = build({ PROVIDERS_SIMULATION: 'true' });
      const before = adapters.get('FACEBOOK');
      settings.setPanel([panelEntry('FACEBOOK', { clientId: 'app', secret: 'segredo' })]);
      expect(adapters.get('FACEBOOK')).toBe(before);
      expect(adapters.get('FACEBOOK')).toBeInstanceOf(SimulationMetricsAdapter);
    });
  });
});
