import { Global, Module } from '@nestjs/common';
import { type FetchLike, PROVIDER_FETCH, ProviderHttpClient } from './http/provider-http.js';
import { OAuthProvidersRegistry } from './oauth-providers.registry.js';
import { OAuthProviders } from './provider.types.js';

/**
 * Integrações com as redes (interfaces em provider.types.ts). Global: qualquer módulo injeta os registros.
 *
 *   OAuthProviders   (Onda 2, agente `oauth-redes`)  login oficial, tokens, conta e perfis
 *   PublishAdapters  (Onda 3, agente `adaptadores`)  envio do vídeo
 *   MetricsAdapters  (Onda 4, agente `api-metricas`) números de posts e perfis
 *
 * Também exporta, para as Ondas 3 e 4:
 *   ProviderHttpClient  cliente HTTP das redes (tempo limite, JSON/formulário/bytes, log sem segredos)
 *   PROVIDER_FETCH      a função `fetch` que o cliente usa
 * Os classificadores de erro são funções puras: importe de `providers/errors/*.errors.ts`.
 *
 * Nos testes de outros módulos, troque um registro por um falso (`.overrideProvider(OAuthProviders).useValue(...)`)
 * ou só a rede (`.overrideProvider(PROVIDER_FETCH).useValue(fetchFalso)`).
 */
const globalFetch: FetchLike = (input, init) => fetch(input, init);

@Global()
@Module({
  providers: [
    { provide: PROVIDER_FETCH, useValue: globalFetch },
    ProviderHttpClient,
    { provide: OAuthProviders, useClass: OAuthProvidersRegistry },
  ],
  exports: [OAuthProviders, ProviderHttpClient, PROVIDER_FETCH],
})
export class ProvidersModule {}
