import { Injectable } from '@nestjs/common';
import {
  type Destination,
  DESTINATION_LABELS,
  DESTINATION_NETWORK,
  DESTINATIONS,
  NETWORKS,
  type Network,
} from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../../modules/integrations/integration-settings.js';
import { ProviderHttpClient } from '../http/provider-http.js';
import { type PublishAdapter, PublishAdapters, ProviderError } from '../provider.types.js';
import { FacebookPublishAdapter } from './facebook.publish.js';
import { InstagramPublishAdapter } from './instagram.publish.js';
import { SimulationPublishAdapter } from './simulation.publish.js';
import { TikTokPublishAdapter } from './tiktok.publish.js';
import { YouTubePublishAdapter } from './youtube.publish.js';

/**
 * Registro dos adaptadores de publicação (um por destino) — Onda 3.
 *
 *  - `PROVIDERS_SIMULATION=true`: os cinco destinos usam a simulação (o ambiente recusa essa opção em produção e o
 *    registro confere de novo), um adaptador por rede.
 *  - Sem simulação: só as redes com aplicativo completo em `IntegrationSettings` (painel ou, na falta, ambiente —
 *    a mesma regra do registro de login) têm adaptador. Os adaptadores não usam o segredo do aplicativo: publicam
 *    com o token de cada perfil; a regra existe porque sem o aplicativo configurado não há como conectar perfis.
 *  - Destino sem adaptador: `get` lança `ProviderError` UNKNOWN com código NOT_CONFIGURED e mensagem pt-BR pronta.
 *
 * As chaves podem mudar com o servidor no ar: a cada consulta o registro compara a versão do retrato de
 * `IntegrationSettings` e, se mudou, cria o adaptador das redes que passaram a ter aplicativo e remove o das que
 * deixaram de ter. O adaptador de uma rede que continua configurada é mantido (ele não depende das chaves).
 */
@Injectable()
export class PublishAdaptersRegistry extends PublishAdapters {
  private readonly byNetwork = new Map<Network, PublishAdapter>();
  private readonly adapters = new Map<Destination, PublishAdapter>();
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
    for (const network of NETWORKS) {
      this.register(
        new SimulationPublishAdapter(
          network,
          DESTINATIONS.filter((destination) => DESTINATION_NETWORK[destination] === network),
        ),
      );
    }
  }

  get(destination: Destination): PublishAdapter {
    const adapter = this.current().get(destination);
    if (!adapter) {
      throw new ProviderError(
        'UNKNOWN',
        `A publicação em ${DESTINATION_LABELS[destination]} não está configurada neste servidor.`,
        { code: 'NOT_CONFIGURED' },
      );
    }
    return adapter;
  }

  /** Adaptadores do retrato atual. Com a simulação ligada, o conjunto montado no construtor nunca muda. */
  private current(): Map<Destination, PublishAdapter> {
    if (this.simulated) return this.adapters;
    const { version } = this.settings;
    if (version === this.builtVersion) return this.adapters;
    for (const network of NETWORKS) {
      const configured = this.settings.network(network).configured;
      const existing = this.byNetwork.get(network);
      if (configured && !existing) this.register(this.build(network));
      else if (!configured && existing) this.unregister(existing);
    }
    this.builtVersion = version;
    return this.adapters;
  }

  private build(network: Network): PublishAdapter {
    const { http } = this;
    const graphVersion = this.config.env.META_GRAPH_VERSION;
    switch (network) {
      case 'INSTAGRAM':
        return new InstagramPublishAdapter({ graphVersion, http });
      case 'FACEBOOK':
        return new FacebookPublishAdapter({ graphVersion, http });
      case 'TIKTOK':
        return new TikTokPublishAdapter({ http });
      case 'YOUTUBE':
        return new YouTubePublishAdapter({ http });
    }
  }

  private register(adapter: PublishAdapter): void {
    this.byNetwork.set(adapter.network, adapter);
    for (const destination of adapter.destinations) this.adapters.set(destination, adapter);
  }

  private unregister(adapter: PublishAdapter): void {
    this.byNetwork.delete(adapter.network);
    for (const destination of adapter.destinations) this.adapters.delete(destination);
  }
}
