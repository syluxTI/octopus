import { Test } from '@nestjs/testing';
import { type Destination, DESTINATION_NETWORK, DESTINATIONS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { AppConfig, AppConfigModule } from '../../config/app-config.js';
import { loadEnv } from '../../config/env.js';
import {
  InMemoryIntegrationSettings,
  InMemoryIntegrationSettingsModule,
  panelEntry,
} from '../../modules/integrations/testing/in-memory-integration-settings.js';
import { PROVIDER_FETCH } from '../http/provider-http.js';
import { ProviderError, PublishAdapters } from '../provider.types.js';
import { ProvidersModule } from '../providers.module.js';
import { fakeFetch } from '../testing/fake-fetch.js';
import { FacebookPublishAdapter } from './facebook.publish.js';
import { InstagramPublishAdapter } from './instagram.publish.js';
import { PublishAdaptersRegistry } from './publish-adapters.registry.js';
import { PublishProvidersModule } from './publish-providers.module.js';
import { SimulationPublishAdapter } from './simulation.publish.js';
import { fakeMedia, PublishSession, TEST_TOKEN } from './testing/publish-harness.js';
import { TikTokPublishAdapter } from './tiktok.publish.js';
import { YouTubePublishAdapter } from './youtube.publish.js';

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
const ALL_CREDENTIALS = {
  META_APP_ID: 'meta-app-1',
  META_APP_SECRET: 'segredo-meta',
  INSTAGRAM_APP_ID: 'ig-app-1',
  INSTAGRAM_APP_SECRET: 'segredo-ig',
  INSTAGRAM_LOGIN_CONFIG_ID: 'ig-config-1',
  TIKTOK_CLIENT_KEY: 'tt-key-1',
  TIKTOK_CLIENT_SECRET: 'segredo-tt',
  GOOGLE_CLIENT_ID: 'google-client-1',
  GOOGLE_CLIENT_SECRET: 'segredo-google',
};

/** Registro com as chaves do ambiente informado; `settings.setPanel(...)` simula o Admin gravando pelo painel. */
function build(
  env: Record<string, string>,
  http = fakeFetch().http,
): { adapters: PublishAdaptersRegistry; settings: InMemoryIntegrationSettings } {
  const config = new AppConfig(loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS, ...env }));
  const settings = new InMemoryIntegrationSettings(config.env);
  return { adapters: new PublishAdaptersRegistry(config, http, settings), settings };
}

const registry = (env: Record<string, string>, http = fakeFetch().http): PublishAdaptersRegistry =>
  build(env, http).adapters;

function notConfigured(adapters: PublishAdapters, destination: Destination): ProviderError {
  try {
    adapters.get(destination);
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error(`esperava que ${destination} não tivesse adaptador`);
}

describe('PublishAdaptersRegistry', () => {
  it('com a simulação ligada, os cinco destinos usam a simulação (mesmo com credenciais reais no ambiente)', () => {
    const adapters = registry({ PROVIDERS_SIMULATION: 'true', ...ALL_CREDENTIALS });
    for (const destination of DESTINATIONS) {
      const adapter = adapters.get(destination);
      expect(adapter).toBeInstanceOf(SimulationPublishAdapter);
      expect(adapter.network).toBe(DESTINATION_NETWORK[destination]);
      expect(adapter.destinations).toContain(destination);
    }
    // Os dois destinos do YouTube dividem o mesmo adaptador; só o TikTok acompanha rascunhos.
    expect(adapters.get('YOUTUBE_SHORTS')).toBe(adapters.get('YOUTUBE_VIDEO'));
    expect(typeof adapters.get('TIKTOK_VIDEO').checkDraft).toBe('function');
    expect(typeof adapters.get('INSTAGRAM_REELS').checkDraft).toBe('undefined');
  });

  it('com a simulação ligada, nenhuma chamada sai para a rede', async () => {
    const fake = fakeFetch();
    const adapters = registry({ PROVIDERS_SIMULATION: 'true' }, fake.http);
    const session = new PublishSession({
      destination: 'INSTAGRAM_REELS',
      text: { title: null, body: 'Legenda' },
      media: fakeMedia({ publicUrl: null }),
    });
    const adapter = adapters.get('INSTAGRAM_REELS');
    let outcome = await session.call(adapter);
    for (let call = 0; call < 5 && outcome.status === 'pending'; call += 1)
      outcome = await session.call(adapter);

    expect(outcome.status).toBe('published');
    expect(fake.calls).toEqual([]);
  });

  it('sem simulação e só com credenciais do Google, só os dois destinos do YouTube têm adaptador', () => {
    const adapters = registry({ GOOGLE_CLIENT_ID: 'google-client-1', GOOGLE_CLIENT_SECRET: 'segredo' });

    expect(adapters.get('YOUTUBE_VIDEO')).toBeInstanceOf(YouTubePublishAdapter);
    expect(adapters.get('YOUTUBE_SHORTS')).toBe(adapters.get('YOUTUBE_VIDEO'));
    for (const destination of ['INSTAGRAM_REELS', 'FACEBOOK_REELS', 'TIKTOK_VIDEO'] as const) {
      const error = notConfigured(adapters, destination);
      expect(error).toMatchObject({ kind: 'UNKNOWN', code: 'NOT_CONFIGURED' });
      expect(error.message).toMatch(/não está configurada neste servidor/);
    }
    expect(notConfigured(adapters, 'TIKTOK_VIDEO').message).toContain('TikTok');
  });

  it('sem simulação e sem credenciais, nenhum destino tem adaptador', () => {
    const adapters = registry({});
    for (const destination of DESTINATIONS) {
      expect(notConfigured(adapters, destination).code).toBe('NOT_CONFIGURED');
    }
  });

  it('credencial pela metade não configura a rede', () => {
    const adapters = registry({
      META_APP_ID: 'meta-app-1',
      INSTAGRAM_APP_SECRET: 'segredo-ig',
      INSTAGRAM_LOGIN_CONFIG_ID: 'ig-config-1',
      TIKTOK_CLIENT_SECRET: 'segredo-tt',
      GOOGLE_CLIENT_ID: 'google-client-1',
    });
    for (const destination of DESTINATIONS) {
      expect(notConfigured(adapters, destination).code).toBe('NOT_CONFIGURED');
    }
  });

  it('as credenciais de uma rede da Meta não configuram a outra', () => {
    const adapters = registry({ META_APP_ID: 'meta-app-1', META_APP_SECRET: 'segredo-meta' });
    expect(adapters.get('FACEBOOK_REELS')).toBeInstanceOf(FacebookPublishAdapter);
    expect(notConfigured(adapters, 'INSTAGRAM_REELS').code).toBe('NOT_CONFIGURED');
  });

  it('com todas as credenciais, cada destino recebe o adaptador real da sua rede', () => {
    const adapters = registry(ALL_CREDENTIALS);
    expect(adapters.get('INSTAGRAM_REELS')).toBeInstanceOf(InstagramPublishAdapter);
    expect(adapters.get('FACEBOOK_REELS')).toBeInstanceOf(FacebookPublishAdapter);
    expect(adapters.get('TIKTOK_VIDEO')).toBeInstanceOf(TikTokPublishAdapter);
    expect(adapters.get('YOUTUBE_VIDEO')).toBeInstanceOf(YouTubePublishAdapter);
    expect(adapters.get('YOUTUBE_SHORTS')).toBeInstanceOf(YouTubePublishAdapter);
    for (const destination of DESTINATIONS) {
      const adapter = adapters.get(destination);
      expect(adapter.network).toBe(DESTINATION_NETWORK[destination]);
      expect(adapter.destinations).toContain(destination);
    }
    expect(typeof adapters.get('TIKTOK_VIDEO').checkDraft).toBe('function');
  });

  it('os adaptadores reais usam o cliente HTTP injetado e a versão da Graph API do ambiente', async () => {
    const fake = fakeFetch([{ json: { id: 'container-1' } }]);
    const adapters = registry({ ...ALL_CREDENTIALS, META_GRAPH_VERSION: 'v27.0' }, fake.http);
    const session = new PublishSession({
      destination: 'INSTAGRAM_REELS',
      text: { title: null, body: 'Legenda' },
    });

    expect(await session.call(adapters.get('INSTAGRAM_REELS'))).toMatchObject({ status: 'pending' });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url.toString()).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\/[^/]+\/media$/);
    expect(fake.calls[0]!.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
  });

  it('recusa a simulação em produção mesmo que a validação do ambiente seja contornada', () => {
    const env = {
      ...loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS }),
      APP_ENV: 'production' as const,
      PROVIDERS_SIMULATION: true,
    };
    expect(
      () =>
        new PublishAdaptersRegistry(
          new AppConfig(env),
          fakeFetch().http,
          new InMemoryIntegrationSettings(env),
        ),
    ).toThrow(/produção/);
  });

  describe('chaves gravadas pelo painel (o registro remonta quando a versão do retrato muda)', () => {
    it('os destinos da rede ganham adaptador assim que o painel grava o aplicativo, e perdem quando ele é apagado', () => {
      const { adapters, settings } = build({});
      expect(notConfigured(adapters, 'YOUTUBE_SHORTS').code).toBe('NOT_CONFIGURED');

      settings.setPanel([panelEntry('YOUTUBE', { clientId: 'cliente', secret: 'segredo' })]);
      expect(adapters.get('YOUTUBE_VIDEO')).toBeInstanceOf(YouTubePublishAdapter);
      expect(adapters.get('YOUTUBE_SHORTS')).toBe(adapters.get('YOUTUBE_VIDEO'));
      expect(notConfigured(adapters, 'TIKTOK_VIDEO').code).toBe('NOT_CONFIGURED');

      settings.setPanel([]);
      const error = notConfigured(adapters, 'YOUTUBE_VIDEO');
      expect(error).toMatchObject({ kind: 'UNKNOWN', code: 'NOT_CONFIGURED' });
      expect(error.message).toMatch(/não está configurada neste servidor/);
      expect(notConfigured(adapters, 'YOUTUBE_SHORTS').code).toBe('NOT_CONFIGURED');
    });

    it('apagar o painel de uma rede que o ambiente também define mantém o adaptador', () => {
      const { adapters, settings } = build({ META_APP_ID: 'app-env', META_APP_SECRET: 'segredo-env' });
      settings.setPanel([panelEntry('FACEBOOK', { clientId: 'app-painel', secret: 'segredo-painel' })]);
      expect(adapters.get('FACEBOOK_REELS')).toBeInstanceOf(FacebookPublishAdapter);
      settings.setPanel([]);
      expect(adapters.get('FACEBOOK_REELS')).toBeInstanceOf(FacebookPublishAdapter);
    });

    it('o adaptador de uma rede que continua configurada é mantido quando outra rede muda', () => {
      const { adapters, settings } = build({ TIKTOK_CLIENT_KEY: 'chave', TIKTOK_CLIENT_SECRET: 'segredo' });
      const tiktok = adapters.get('TIKTOK_VIDEO');

      settings.setPanel([
        panelEntry('INSTAGRAM', { clientId: 'ig-app', secret: 'segredo', configId: 'cfg' }),
      ]);
      expect(adapters.get('INSTAGRAM_REELS')).toBeInstanceOf(InstagramPublishAdapter);
      expect(adapters.get('TIKTOK_VIDEO')).toBe(tiktok);

      // Trocar a chave da própria rede também não refaz o adaptador: ele publica com o token de cada perfil.
      settings.setPanel([panelEntry('TIKTOK', { clientId: 'outra-chave', secret: 'outro-segredo' })]);
      expect(adapters.get('TIKTOK_VIDEO')).toBe(tiktok);
    });

    it('com a simulação ligada, o que o painel grava não é usado', () => {
      const { adapters, settings } = build({ PROVIDERS_SIMULATION: 'true' });
      const before = adapters.get('INSTAGRAM_REELS');
      settings.setPanel([
        panelEntry('INSTAGRAM', { clientId: 'ig-app', secret: 'segredo', configId: 'cfg' }),
      ]);
      expect(adapters.get('INSTAGRAM_REELS')).toBe(before);
      for (const destination of DESTINATIONS) {
        expect(adapters.get(destination)).toBeInstanceOf(SimulationPublishAdapter);
      }
    });
  });

  it('o PublishProvidersModule entrega o registro a quem injeta PublishAdapters', async () => {
    const fake = fakeFetch();
    const config = new AppConfig(loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS, PROVIDERS_SIMULATION: 'true' }));
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, InMemoryIntegrationSettingsModule, ProvidersModule, PublishProvidersModule],
    })
      .overrideProvider(AppConfig)
      .useValue(config)
      .overrideProvider(PROVIDER_FETCH)
      .useValue(fake.fetch)
      .compile();

    const adapters = moduleRef.get(PublishAdapters);
    expect(adapters).toBeInstanceOf(PublishAdaptersRegistry);
    expect(adapters.get('FACEBOOK_REELS')).toBeInstanceOf(SimulationPublishAdapter);
    await moduleRef.close();
  });
});
