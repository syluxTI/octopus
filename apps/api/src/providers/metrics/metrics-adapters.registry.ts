import { Injectable } from '@nestjs/common';
import { NETWORK_LABELS, NETWORKS, type Network } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../../modules/integrations/integration-settings.js';
import { ProviderHttpClient } from '../http/provider-http.js';
import { type MetricsAdapter, MetricsAdapters, ProviderError } from '../provider.types.js';
import { SimulationMetricsAdapter } from '../simulation/simulation.metrics.js';
import { FacebookMetricsAdapter } from './facebook.metrics.js';
import { InstagramMetricsAdapter } from './instagram.metrics.js';
import { TikTokMetricsAdapter } from './tiktok.metrics.js';
import { YouTubeMetricsAdapter } from './youtube.metrics.js';

/**
 * Registro dos adaptadores de métricas (um por rede; o do YouTube atende vídeo e Shorts) — Onda 4.
 *
 *  - `PROVIDERS_SIMULATION=true`: as quatro redes usam a simulação (o ambiente recusa essa opção em produção e o
 *    registro confere de novo).
 *  - Sem simulação: só as redes com aplicativo completo em `IntegrationSettings` (painel ou, na falta, ambiente —
 *    a mesma regra dos registros de login e de publicação) têm adaptador. Os adaptadores não usam o segredo do
 *    aplicativo: leem com o token de cada perfil.
 *  - Rede sem adaptador: `get` lança `ProviderError` UNKNOWN com código NOT_CONFIGURED e mensagem pt-BR pronta.
 *
 * As chaves podem mudar com o servidor no ar: a cada consulta o registro compara a versão do retrato de
 * `IntegrationSettings` e, se mudou, cria o adaptador das redes que passaram a ter aplicativo e remove o das que
 * deixaram de ter. O adaptador de uma rede que continua configurada é mantido (ele não depende das chaves).
 *
 * O que cada destino fornece está em `metrics-catalog.ts` (fonte do `unavailable` do Dashboard).
 */
@Injectable()
export class MetricsAdaptersRegistry extends MetricsAdapters {
  private readonly adapters = new Map<Network, MetricsAdapter>();
  private readonly simulated: boolean;
  /** Versão do retrato com que os adaptadores foram montados (null = ainda não montados). */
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
    for (const network of NETWORKS) this.adapters.set(network, new SimulationMetricsAdapter(network));
  }

  get(network: Network): MetricsAdapter {
    const adapter = this.current().get(network);
    if (!adapter) {
      throw new ProviderError(
        'UNKNOWN',
        `A coleta de métricas do ${NETWORK_LABELS[network]} não está configurada neste servidor.`,
        { code: 'NOT_CONFIGURED' },
      );
    }
    return adapter;
  }

  /** Adaptadores do retrato atual. Com a simulação ligada, o conjunto montado no construtor nunca muda. */
  private current(): Map<Network, MetricsAdapter> {
    if (this.simulated) return this.adapters;
    const { version } = this.settings;
    if (version === this.builtVersion) return this.adapters;
    for (const network of NETWORKS) {
      const configured = this.settings.network(network).configured;
      if (configured && !this.adapters.has(network)) this.adapters.set(network, this.build(network));
      else if (!configured) this.adapters.delete(network);
    }
    this.builtVersion = version;
    return this.adapters;
  }

  private build(network: Network): MetricsAdapter {
    const { http } = this;
    const graphVersion = this.config.env.META_GRAPH_VERSION;
    switch (network) {
      case 'INSTAGRAM':
        return new InstagramMetricsAdapter({ graphVersion, http });
      case 'FACEBOOK':
        return new FacebookMetricsAdapter({ graphVersion, http });
      case 'TIKTOK':
        return new TikTokMetricsAdapter({ http });
      case 'YOUTUBE':
        return new YouTubeMetricsAdapter({ http });
    }
  }
}
