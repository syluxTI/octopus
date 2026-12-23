import { HttpStatus, Injectable } from '@nestjs/common';
import { NETWORK_LABELS, NETWORKS, type Network } from '@octopus/shared';
import { AppException } from '../common/app-exception.js';
import { AppConfig } from '../config/app-config.js';
import { IntegrationSettings } from '../modules/integrations/integration-settings.js';
import { ProviderHttpClient } from './http/provider-http.js';
import { FacebookOAuthProvider } from './oauth/facebook.oauth.js';
import { InstagramOAuthProvider } from './oauth/instagram.oauth.js';
import { TikTokOAuthProvider } from './oauth/tiktok.oauth.js';
import { YouTubeOAuthProvider } from './oauth/youtube.oauth.js';
import { type OAuthProvider, OAuthProviders } from './provider.types.js';
import { SimulationOAuthProvider } from './simulation/simulation.oauth.js';

/** Provedor montado e o aplicativo com que foi montado (para saber quando refazer). */
interface Built {
  provider: OAuthProvider;
  clientId: string;
  clientSecret: string;
  /** Configuração de login (só Instagram). */
  configId: string | null;
}

/**
 * Registro dos provedores de login das redes (Onda 2).
 *
 *  - `PROVIDERS_SIMULATION=true`: as quatro redes usam a simulação (o ambiente recusa essa opção em produção e o
 *    registro confere de novo). As chaves gravadas no painel não são usadas enquanto a simulação estiver ligada.
 *  - Sem simulação: só as redes com aplicativo completo em `IntegrationSettings` (o que o Admin gravou no painel
 *    ou, na falta, as credenciais do ambiente) têm provedor; nas demais `isConfigured` é false e `get` lança
 *    PROVIDER_NOT_CONFIGURED.
 *
 * As chaves podem mudar com o servidor no ar: a cada consulta o registro compara a versão do retrato de
 * `IntegrationSettings` e, se mudou, refaz só os provedores das redes cujo aplicativo mudou.
 */
@Injectable()
export class OAuthProvidersRegistry extends OAuthProviders {
  private readonly providers = new Map<Network, Built>();
  private readonly simulated: boolean;
  /** Versão do retrato com que `providers` foi montado (null = ainda não montado). */
  private builtVersion: number | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly http: ProviderHttpClient,
    private readonly settings: IntegrationSettings,
  ) {
    super();
    this.simulated = config.env.PROVIDERS_SIMULATION;
    if (!this.simulated) return;
    if (config.isProduction) throw new Error('PROVIDERS_SIMULATION é proibido em produção.');
    for (const network of NETWORKS) {
      this.providers.set(network, {
        provider: new SimulationOAuthProvider(network),
        clientId: '',
        clientSecret: '',
        configId: null,
      });
    }
  }

  isConfigured(network: Network): boolean {
    return this.current().has(network);
  }

  get(network: Network): OAuthProvider {
    const built = this.current().get(network);
    if (!built) {
      throw new AppException(
        'PROVIDER_NOT_CONFIGURED',
        HttpStatus.CONFLICT,
        `A conexão com ${NETWORK_LABELS[network]} ainda não foi configurada neste servidor.`,
      );
    }
    return built.provider;
  }

  /** Provedores do retrato atual. Com a simulação ligada, o conjunto montado no construtor nunca muda. */
  private current(): Map<Network, Built> {
    if (this.simulated) return this.providers;
    const { version } = this.settings;
    if (version === this.builtVersion) return this.providers;
    for (const network of NETWORKS) {
      const app = this.settings.network(network);
      const existing = this.providers.get(network);
      if (!app.configured || !app.clientId || !app.clientSecret) {
        this.providers.delete(network);
      } else if (
        existing?.clientId !== app.clientId ||
        existing.clientSecret !== app.clientSecret ||
        existing.configId !== app.configId
      ) {
        this.providers.set(network, {
          provider: this.build(network, app.clientId, app.clientSecret, app.configId ?? ''),
          clientId: app.clientId,
          clientSecret: app.clientSecret,
          configId: app.configId,
        });
      }
    }
    this.builtVersion = version;
    return this.providers;
  }

  private build(network: Network, clientId: string, clientSecret: string, configId: string): OAuthProvider {
    const { http } = this;
    const graphVersion = this.config.env.META_GRAPH_VERSION;
    switch (network) {
      case 'FACEBOOK':
        return new FacebookOAuthProvider({ appId: clientId, appSecret: clientSecret, graphVersion, http });
      case 'INSTAGRAM':
        return new InstagramOAuthProvider({
          appId: clientId,
          appSecret: clientSecret,
          configId,
          graphVersion,
          http,
        });
      case 'TIKTOK':
        return new TikTokOAuthProvider({ clientKey: clientId, clientSecret, http });
      case 'YOUTUBE':
        return new YouTubeOAuthProvider({ clientId, clientSecret, http });
    }
  }
}
