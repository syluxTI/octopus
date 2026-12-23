import { Test } from '@nestjs/testing';
import { NETWORKS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { AppException } from '../common/app-exception.js';
import { AppConfig, AppConfigModule } from '../config/app-config.js';
import { loadEnv } from '../config/env.js';
import {
  InMemoryIntegrationSettings,
  InMemoryIntegrationSettingsModule,
  panelEntry,
} from '../modules/integrations/testing/in-memory-integration-settings.js';
import { PROVIDER_FETCH, ProviderHttpClient } from './http/provider-http.js';
import { FacebookOAuthProvider } from './oauth/facebook.oauth.js';
import { InstagramOAuthProvider } from './oauth/instagram.oauth.js';
import { TikTokOAuthProvider } from './oauth/tiktok.oauth.js';
import { YouTubeOAuthProvider } from './oauth/youtube.oauth.js';
import { OAuthProvidersRegistry } from './oauth-providers.registry.js';
import { OAuthProviders } from './provider.types.js';
import { ProvidersModule } from './providers.module.js';
import { SimulationOAuthProvider } from './simulation/simulation.oauth.js';
import { fakeFetch } from './testing/fake-fetch.js';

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
  providers: OAuthProvidersRegistry;
  settings: InMemoryIntegrationSettings;
} {
  const config = new AppConfig(loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS, ...env }));
  const settings = new InMemoryIntegrationSettings(config.env);
  return { providers: new OAuthProvidersRegistry(config, fakeFetch().http, settings), settings };
}

const registry = (env: Record<string, string>): OAuthProvidersRegistry => build(env).providers;

const authorizeUrl = (providers: OAuthProvidersRegistry, network: 'FACEBOOK' | 'YOUTUBE'): string =>
  providers.get(network).buildAuthorizeUrl({ state: 's', redirectUri: 'https://octopus.teste/cb' });

describe('OAuthProvidersRegistry', () => {
  it('com a simulação ligada, as quatro redes usam o provedor de simulação', () => {
    const providers = registry({
      PROVIDERS_SIMULATION: 'true',
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'segredo',
    });
    for (const network of NETWORKS) {
      expect(providers.isConfigured(network)).toBe(true);
      const provider = providers.get(network);
      expect(provider).toBeInstanceOf(SimulationOAuthProvider);
      expect(provider.network).toBe(network);
    }
  });

  it('sem simulação e só com credenciais do Google, apenas o YouTube fica configurado', () => {
    const providers = registry({ GOOGLE_CLIENT_ID: 'google-client-1', GOOGLE_CLIENT_SECRET: 'segredo' });

    expect(NETWORKS.filter((network) => providers.isConfigured(network))).toEqual(['YOUTUBE']);
    expect(providers.get('YOUTUBE')).toBeInstanceOf(YouTubeOAuthProvider);
    for (const network of ['FACEBOOK', 'INSTAGRAM', 'TIKTOK'] as const) {
      let thrown: unknown;
      try {
        providers.get(network);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AppException);
      expect(thrown).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
      expect((thrown as AppException).getStatus()).toBe(409);
    }
  });

  it('credencial pela metade não configura a rede', () => {
    const providers = registry({ META_APP_ID: 'meta-app-1', TIKTOK_CLIENT_SECRET: 'segredo' });
    expect(NETWORKS.filter((network) => providers.isConfigured(network))).toEqual([]);
  });

  it('com todas as credenciais, cada rede recebe o provedor real', () => {
    const providers = registry({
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
    expect(providers.get('FACEBOOK')).toBeInstanceOf(FacebookOAuthProvider);
    expect(providers.get('INSTAGRAM')).toBeInstanceOf(InstagramOAuthProvider);
    expect(providers.get('TIKTOK')).toBeInstanceOf(TikTokOAuthProvider);
    expect(providers.get('YOUTUBE')).toBeInstanceOf(YouTubeOAuthProvider);
    expect(
      providers.get('FACEBOOK').buildAuthorizeUrl({ state: 's', redirectUri: 'https://octopus.teste/cb' }),
    ).toContain('https://www.facebook.com/v27.0/dialog/oauth?client_id=meta-app-1');
  });

  it('recusa a simulação em produção mesmo que a validação do ambiente seja contornada', () => {
    const env = {
      ...loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS }),
      APP_ENV: 'production' as const,
      PROVIDERS_SIMULATION: true,
    };
    expect(
      () =>
        new OAuthProvidersRegistry(
          new AppConfig(env),
          fakeFetch().http,
          new InMemoryIntegrationSettings(env),
        ),
    ).toThrow(/produção/);
  });

  describe('chaves gravadas pelo painel (o registro remonta quando a versão do retrato muda)', () => {
    it('rede sem aplicativo passa a ter provedor assim que o painel grava, sem recriar o registro', () => {
      const { providers, settings } = build({});
      expect(providers.isConfigured('YOUTUBE')).toBe(false);
      expect(() => providers.get('YOUTUBE')).toThrow(AppException);

      settings.setPanel([
        panelEntry('YOUTUBE', { clientId: 'cliente-do-painel', secret: 'segredo-do-painel' }),
      ]);

      expect(providers.isConfigured('YOUTUBE')).toBe(true);
      expect(providers.get('YOUTUBE')).toBeInstanceOf(YouTubeOAuthProvider);
      expect(authorizeUrl(providers, 'YOUTUBE')).toContain('client_id=cliente-do-painel');
      expect(NETWORKS.filter((network) => providers.isConfigured(network))).toEqual(['YOUTUBE']);
    });

    it('o painel tem precedência sobre o ambiente; apagar o painel devolve o aplicativo do ambiente', () => {
      const { providers, settings } = build({
        META_APP_ID: 'app-do-ambiente',
        META_APP_SECRET: 'segredo-env',
      });
      expect(authorizeUrl(providers, 'FACEBOOK')).toContain('client_id=app-do-ambiente');

      settings.setPanel([panelEntry('FACEBOOK', { clientId: 'app-do-painel', secret: 'segredo-painel' })]);
      expect(authorizeUrl(providers, 'FACEBOOK')).toContain('client_id=app-do-painel');

      settings.setPanel([]);
      expect(authorizeUrl(providers, 'FACEBOOK')).toContain('client_id=app-do-ambiente');
    });

    it('apagar o painel de uma rede sem reserva no ambiente tira o provedor (PROVIDER_NOT_CONFIGURED)', () => {
      const { providers, settings } = build({});
      settings.setPanel([panelEntry('TIKTOK', { clientId: 'chave', secret: 'segredo' })]);
      expect(providers.get('TIKTOK')).toBeInstanceOf(TikTokOAuthProvider);

      settings.setPanel([]);
      expect(providers.isConfigured('TIKTOK')).toBe(false);
      let thrown: unknown;
      try {
        providers.get('TIKTOK');
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
      expect((thrown as AppException).message).toBe(
        'A conexão com TikTok ainda não foi configurada neste servidor.',
      );
    });

    it('linha do painel pela metade (sem segredo utilizável) não configura a rede e deixa o ambiente valer', () => {
      const { providers, settings } = build({
        GOOGLE_CLIENT_ID: 'cliente-env',
        GOOGLE_CLIENT_SECRET: 'segredo',
      });
      settings.setPanel([
        panelEntry('YOUTUBE', { clientId: 'cliente-sem-segredo' }),
        panelEntry('INSTAGRAM', { clientId: 'ig-sem-segredo' }),
      ]);
      expect(authorizeUrl(providers, 'YOUTUBE')).toContain('client_id=cliente-env');
      expect(providers.isConfigured('INSTAGRAM')).toBe(false);
    });

    it('Instagram: trocar a configuração de login refaz o provedor', () => {
      const { providers, settings } = build({});
      const save = (configId: string) =>
        settings.setPanel([panelEntry('INSTAGRAM', { clientId: 'app', secret: 'segredo', configId })]);
      const url = () =>
        providers.get('INSTAGRAM').buildAuthorizeUrl({ state: 's', redirectUri: 'https://octopus.teste/cb' });
      save('cfg-1');
      expect(url()).toContain('config_id=cfg-1');
      save('cfg-2');
      expect(url()).toContain('config_id=cfg-2');
    });

    it('só refaz o provedor da rede cujo aplicativo mudou; trocar o segredo também refaz', () => {
      const { providers, settings } = build({
        GOOGLE_CLIENT_ID: 'cliente-env',
        GOOGLE_CLIENT_SECRET: 'segredo',
      });
      const youtube = providers.get('YOUTUBE');
      expect(providers.get('YOUTUBE')).toBe(youtube); // mesma versão: mesma instância

      settings.setPanel([panelEntry('FACEBOOK', { clientId: 'app', secret: 'segredo-1' })]);
      const facebook = providers.get('FACEBOOK');
      expect(providers.get('YOUTUBE')).toBe(youtube); // a versão subiu, mas o YouTube não mudou

      settings.setPanel([panelEntry('FACEBOOK', { clientId: 'app', secret: 'segredo-2' })]);
      expect(providers.get('FACEBOOK')).not.toBe(facebook);
      expect(providers.get('YOUTUBE')).toBe(youtube);
    });

    it('com a simulação ligada, o que o painel grava não é usado', () => {
      const { providers, settings } = build({ PROVIDERS_SIMULATION: 'true' });
      const before = providers.get('INSTAGRAM');
      settings.setPanel([panelEntry('INSTAGRAM', { clientId: 'ig-app', secret: 'segredo' })]);
      expect(providers.get('INSTAGRAM')).toBe(before);
      expect(providers.get('INSTAGRAM')).toBeInstanceOf(SimulationOAuthProvider);
      for (const network of NETWORKS) expect(providers.isConfigured(network)).toBe(true);
    });
  });

  it('o ProvidersModule entrega o registro e o cliente HTTP com o fetch injetado', async () => {
    const fake = fakeFetch([{ json: { ok: true } }]);
    const config = new AppConfig(loadEnv({ ...BASE_ENV, ...NO_CREDENTIALS, PROVIDERS_SIMULATION: 'true' }));
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, InMemoryIntegrationSettingsModule, ProvidersModule],
    })
      .overrideProvider(AppConfig)
      .useValue(config)
      .overrideProvider(PROVIDER_FETCH)
      .useValue(fake.fetch)
      .compile();

    const providers = moduleRef.get(OAuthProviders);
    expect(providers).toBeInstanceOf(OAuthProvidersRegistry);
    expect(providers.isConfigured('TIKTOK')).toBe(true);

    const http = moduleRef.get(ProviderHttpClient);
    await http.request({ network: 'TIKTOK', url: 'https://open.tiktokapis.com/v2/user/info/' });
    expect(fake.calls).toHaveLength(1);
    await moduleRef.close();
  });
});
