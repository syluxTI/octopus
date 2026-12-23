import { Global, Module } from '@nestjs/common';
import type { Network } from '@octopus/shared';
import { type Env, loadEnv, type ProcessRole } from './env.js';

/** Configuração validada, injetável. Nos testes é substituída com `overrideProvider(AppConfig)`. */
export class AppConfig {
  constructor(readonly env: Env) {}

  get isProduction(): boolean {
    return this.env.APP_ENV === 'production';
  }

  get role(): ProcessRole {
    return this.env.PROCESS_ROLE;
  }

  /** Este processo atende HTTP (papéis `api` e `all`). */
  get runsHttp(): boolean {
    return this.env.PROCESS_ROLE !== 'worker';
  }

  /** Este processo consome filas e roda o agendador (papéis `worker` e `all`). */
  get runsWorker(): boolean {
    return this.env.PROCESS_ROLE !== 'api';
  }

  /** Nome do cookie de sessão: o prefixo __Host- exige Secure + Path=/ + sem Domain. */
  get sessionCookieName(): string {
    return this.env.COOKIE_SECURE ? '__Host-octopus_session' : 'octopus_session';
  }

  /** Origem (esquema + host) do front, para comparar com o cabeçalho Origin. */
  get appOrigin(): string {
    return new URL(this.env.APP_URL).origin;
  }

  /** Endereço de retorno do OAuth de uma rede (o mesmo cadastrado no aplicativo da rede). */
  oauthRedirectUri(network: Network): string {
    return `${this.env.APP_URL}/api/v1/oauth/${network.toLowerCase()}/callback`;
  }

  // As redes com aplicativo configurado NÃO saem daqui: as chaves podem vir do painel (Configurações →
  // Integrações) e mudar com o servidor no ar. A fonte única é `IntegrationSettings.networksConfigured`
  // (modules/integrations), que usa as variáveis deste ambiente como reserva.
}

@Global()
@Module({
  providers: [{ provide: AppConfig, useFactory: () => new AppConfig(loadEnv()) }],
  exports: [AppConfig],
})
export class AppConfigModule {}
