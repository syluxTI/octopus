import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { DEFAULT_AI_MODEL } from '../../texts/ai-client.js';
import {
  type IntegrationEnv,
  type IntegrationSnapshot,
  IntegrationSettings,
  type PanelEntry,
  resolveIntegrations,
} from '../integration-settings.js';

/**
 * `IntegrationSettings` SÓ PARA TESTES: o "painel" é uma lista em memória, sem banco nem Redis.
 *
 *   const settings = new InMemoryIntegrationSettings(env);                 // só o ambiente
 *   settings.setPanel([panelEntry('YOUTUBE', { clientId: 'id', secret: 'segredo' })]);   // sobe a versão
 *   settings.setPanel([panelEntry('AI', { secret: 'chave', model: 'claude-haiku-5-5' })]);
 *
 * Em um módulo de teste do Nest que não sobe o AppModule, importe `InMemoryIntegrationSettingsModule`.
 */
export class InMemoryIntegrationSettings extends IntegrationSettings {
  private current: IntegrationSnapshot;

  constructor(
    private readonly env: IntegrationEnv,
    entries: readonly PanelEntry[] = [],
  ) {
    super();
    this.current = { version: 0, ...resolveIntegrations(env, entries, DEFAULT_AI_MODEL) };
  }

  get simulation(): boolean {
    return this.env.PROVIDERS_SIMULATION;
  }

  get snapshot(): IntegrationSnapshot {
    return this.current;
  }

  /** Troca o que o painel "gravou" e sobe a versão, como uma recarga que encontrou mudança. */
  setPanel(entries: readonly PanelEntry[]): void {
    this.current = {
      version: this.current.version + 1,
      ...resolveIntegrations(this.env, entries, DEFAULT_AI_MODEL),
    };
  }

  reload(): Promise<IntegrationSnapshot> {
    return Promise.resolve(this.current);
  }

  notifyChanged(): Promise<IntegrationSnapshot> {
    return Promise.resolve(this.current);
  }
}

/** Linha do painel para os testes (segredo já "decifrado"). */
export function panelEntry(
  key: string,
  values: Partial<
    Pick<PanelEntry, 'clientId' | 'secret' | 'model' | 'configId' | 'updatedAt' | 'updatedById'>
  > = {},
): PanelEntry {
  return {
    key,
    clientId: values.clientId ?? null,
    secret: values.secret ?? null,
    model: values.model ?? null,
    configId: values.configId ?? null,
    updatedAt: values.updatedAt ?? new Date('2026-12-03T12:00:00.000Z'),
    updatedById: values.updatedById ?? null,
  };
}

@Global()
@Module({
  providers: [
    {
      provide: IntegrationSettings,
      useFactory: (config: AppConfig) => new InMemoryIntegrationSettings(config.env),
      inject: [AppConfig],
    },
  ],
  exports: [IntegrationSettings],
})
export class InMemoryIntegrationSettingsModule {}
