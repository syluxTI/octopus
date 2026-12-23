import { Injectable } from '@nestjs/common';
import { COMMENT_NETWORKS, type CommentNetwork, NETWORK_LABELS } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../../modules/integrations/integration-settings.js';
import { ProviderHttpClient } from '../http/provider-http.js';
import { ProviderError } from '../provider.types.js';
import { SimulationCommentsAdapter } from '../simulation/simulation.comments.js';
import { CommentAdapters, type CommentsAdapter } from './comment.types.js';
import { FacebookCommentsAdapter } from './facebook.comments.js';
import { InstagramCommentsAdapter } from './instagram.comments.js';
import { YouTubeCommentsAdapter } from './youtube.comments.js';

/**
 * Registro dos adaptadores de comentários (Instagram, Facebook e YouTube) — Onda 6. Mesmas regras dos registros
 * de publicação e de métricas:
 *
 *  - `PROVIDERS_SIMULATION=true`: as três redes usam a simulação (recusada em produção; o registro confere de novo).
 *  - Sem simulação: só as redes com aplicativo completo em `IntegrationSettings` têm adaptador (os adaptadores
 *    não usam o segredo do aplicativo: leem e respondem com o token de cada perfil).
 *  - Rede sem adaptador: `get` lança `ProviderError` UNKNOWN com código NOT_CONFIGURED.
 *
 * As chaves podem mudar com o servidor no ar: o registro acompanha a versão do retrato de `IntegrationSettings`.
 */
@Injectable()
export class CommentAdaptersRegistry extends CommentAdapters {
  private readonly adapters = new Map<CommentNetwork, CommentsAdapter>();
  private readonly simulated: boolean;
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
    for (const network of COMMENT_NETWORKS)
      this.adapters.set(network, new SimulationCommentsAdapter(network));
  }

  get(network: CommentNetwork): CommentsAdapter {
    const adapter = this.current().get(network);
    if (!adapter) {
      throw new ProviderError(
        'UNKNOWN',
        `Os comentários do ${NETWORK_LABELS[network]} não estão configurados neste servidor.`,
        { code: 'NOT_CONFIGURED' },
      );
    }
    return adapter;
  }

  private current(): Map<CommentNetwork, CommentsAdapter> {
    if (this.simulated) return this.adapters;
    const { version } = this.settings;
    if (version === this.builtVersion) return this.adapters;
    for (const network of COMMENT_NETWORKS) {
      const configured = this.settings.network(network).configured;
      if (configured && !this.adapters.has(network)) this.adapters.set(network, this.build(network));
      else if (!configured) this.adapters.delete(network);
    }
    this.builtVersion = version;
    return this.adapters;
  }

  private build(network: CommentNetwork): CommentsAdapter {
    const { http } = this;
    const graphVersion = this.config.env.META_GRAPH_VERSION;
    switch (network) {
      case 'INSTAGRAM':
        return new InstagramCommentsAdapter({ graphVersion, http });
      case 'FACEBOOK':
        return new FacebookCommentsAdapter({ graphVersion, http });
      case 'YOUTUBE':
        return new YouTubeCommentsAdapter({ http });
    }
  }
}
