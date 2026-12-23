import {
  type AiModelSource,
  type IntegrationSource,
  NETWORKS,
  type Network,
  usesLoginConfig,
} from '@octopus/shared';
import type { Env } from '../../config/env.js';

/**
 * CHAVES DAS INTEGRAÇÕES EM USO — o que o Admin gravou no painel (tabela `integration_settings`) com o ambiente do
 * servidor como reserva. Contrato: packages/shared/src/contracts/integrations.ts.
 *
 * `IntegrationSettings` é o token de injeção (classe abstrata, como `AiClient` e `OAuthProviders`): os registros
 * das redes, o cliente de IA e o `GET /config` leem daqui, e os testes o trocam por `InMemoryIntegrationSettings`
 * (testing/in-memory-integration-settings.ts). A implementação real é `DbIntegrationSettings`.
 */

/** Chave da linha da IA na tabela (as das redes são os próprios nomes de `NETWORKS`). */
export const AI_INTEGRATION_KEY = 'AI';

/** Variáveis do ambiente que servem de reserva. */
export type IntegrationEnv = Pick<
  Env,
  | 'PROVIDERS_SIMULATION'
  | 'META_APP_ID'
  | 'META_APP_SECRET'
  | 'INSTAGRAM_APP_ID'
  | 'INSTAGRAM_APP_SECRET'
  | 'INSTAGRAM_LOGIN_CONFIG_ID'
  | 'TIKTOK_CLIENT_KEY'
  | 'TIKTOK_CLIENT_SECRET'
  | 'GOOGLE_CLIENT_ID'
  | 'GOOGLE_CLIENT_SECRET'
  | 'ANTHROPIC_API_KEY'
  | 'AI_MODEL'
>;

/** Quando e por quem o painel gravou a linha. */
export interface PanelStamp {
  updatedAt: Date;
  updatedById: string | null;
}

/** Aplicativo de uma rede em uso. */
export interface NetworkAppSettings {
  network: Network;
  /** Identificador público do aplicativo (App ID, Client Key, Client ID). */
  clientId: string | null;
  /** Segredo EM CLARO: só existe em memória, para montar o provedor. Nunca em resposta, log ou auditoria. */
  clientSecret: string | null;
  /** Configuração de login (`config_id`), só nas redes de `usesLoginConfig`; nas demais, null. */
  configId: string | null;
  source: IntegrationSource;
  /** O ambiente também define este aplicativo (identificador e segredo). */
  envFallback: boolean;
  /** Identificador e segredo presentes (e a configuração de login, na rede que a usa). */
  configured: boolean;
  /** Preenchido quando a origem é o painel. */
  panel: PanelStamp | null;
}

/** Chave e modelo da IA em uso. */
export interface AiSettings {
  /** Chave EM CLARO: só existe em memória, para criar o cliente da SDK. Nunca em resposta, log ou auditoria. */
  apiKey: string | null;
  source: IntegrationSource;
  /** O ambiente também define a chave. */
  envFallback: boolean;
  model: string;
  modelSource: AiModelSource;
  /** Preenchido quando existe linha do painel (com chave, com modelo ou com os dois). */
  panel: PanelStamp | null;
}

export interface IntegrationState {
  networks: Readonly<Record<Network, NetworkAppSettings>>;
  ai: AiSettings;
}

/** Retrato em memória. `version` muda sempre que o conteúdo muda: quem monta algo a partir dele compara a versão. */
export interface IntegrationSnapshot extends IntegrationState {
  version: number;
}

/** Linha do painel já lida do banco, com o segredo decifrado (null se não há segredo ou se ele não decifra). */
export interface PanelEntry {
  key: string;
  clientId: string | null;
  secret: string | null;
  model: string | null;
  configId: string | null;
  updatedAt: Date;
  updatedById: string | null;
}

interface EnvApp {
  clientId?: string;
  clientSecret?: string;
  configId?: string;
}

const ENV_APPS: Record<Network, (env: IntegrationEnv) => EnvApp> = {
  FACEBOOK: (env) => ({ clientId: env.META_APP_ID, clientSecret: env.META_APP_SECRET }),
  INSTAGRAM: (env) => ({
    clientId: env.INSTAGRAM_APP_ID,
    clientSecret: env.INSTAGRAM_APP_SECRET,
    configId: env.INSTAGRAM_LOGIN_CONFIG_ID,
  }),
  TIKTOK: (env) => ({ clientId: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET }),
  YOUTUBE: (env) => ({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
};

/** Modelo gravado no painel (`options.model`), ou null. */
export function readPanelModel(options: unknown): string | null {
  return readTextOption(options, 'model');
}

/** Configuração de login gravada no painel (`options.configId`), ou null. */
export function readPanelConfigId(options: unknown): string | null {
  return readTextOption(options, 'configId');
}

function readTextOption(options: unknown, name: string): string | null {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return null;
  const value = (options as Record<string, unknown>)[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function resolveNetwork(
  network: Network,
  env: IntegrationEnv,
  entry: PanelEntry | undefined,
): NetworkAppSettings {
  const fromEnv = ENV_APPS[network](env);
  const needsConfig = usesLoginConfig(network);
  // Aplicativo pela metade (falta identificador, segredo ou configuração) não configura a rede, venha de onde vier.
  const envFallback = Boolean(fromEnv.clientId && fromEnv.clientSecret && (!needsConfig || fromEnv.configId));
  if (entry?.clientId && entry.secret && (!needsConfig || entry.configId)) {
    return {
      network,
      clientId: entry.clientId,
      clientSecret: entry.secret,
      configId: needsConfig ? entry.configId : null,
      source: 'PANEL',
      envFallback,
      configured: true,
      panel: { updatedAt: entry.updatedAt, updatedById: entry.updatedById },
    };
  }
  if (envFallback) {
    return {
      network,
      clientId: fromEnv.clientId ?? null,
      clientSecret: fromEnv.clientSecret ?? null,
      configId: fromEnv.configId ?? null,
      source: 'ENV',
      envFallback,
      configured: true,
      panel: null,
    };
  }
  return {
    network,
    clientId: null,
    clientSecret: null,
    configId: null,
    source: 'NONE',
    envFallback,
    configured: false,
    panel: null,
  };
}

function resolveAi(env: IntegrationEnv, entry: PanelEntry | undefined, defaultModel: string): AiSettings {
  const envKey = env.ANTHROPIC_API_KEY ?? null;
  const key: Pick<AiSettings, 'apiKey' | 'source'> = entry?.secret
    ? { apiKey: entry.secret, source: 'PANEL' }
    : envKey
      ? { apiKey: envKey, source: 'ENV' }
      : { apiKey: null, source: 'NONE' };
  const model: Pick<AiSettings, 'model' | 'modelSource'> = entry?.model
    ? { model: entry.model, modelSource: 'PANEL' }
    : env.AI_MODEL
      ? { model: env.AI_MODEL, modelSource: 'ENV' }
      : { model: defaultModel, modelSource: 'DEFAULT' };
  return {
    ...key,
    envFallback: envKey !== null,
    ...model,
    panel: entry ? { updatedAt: entry.updatedAt, updatedById: entry.updatedById } : null,
  };
}

/**
 * Valor em uso de cada integração: painel → senão ambiente → senão nada (função pura).
 * Linha de rede sem identificador ou sem segredo utilizável conta como ausente; na IA, chave e modelo são
 * independentes (a linha pode ter só um dos dois).
 */
export function resolveIntegrations(
  env: IntegrationEnv,
  entries: readonly PanelEntry[],
  defaultModel: string,
): IntegrationState {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const networks = Object.fromEntries(
    NETWORKS.map((network) => [network, resolveNetwork(network, env, byKey.get(network))]),
  ) as Record<Network, NetworkAppSettings>;
  return { networks, ai: resolveAi(env, byKey.get(AI_INTEGRATION_KEY), defaultModel) };
}

export abstract class IntegrationSettings {
  /** Simulação das redes ligada neste servidor: as chaves das redes ficam gravadas, mas não são usadas. */
  abstract readonly simulation: boolean;

  /** Retrato atual (leitura síncrona, sem tocar no banco). */
  abstract readonly snapshot: IntegrationSnapshot;

  /** Lê o banco de novo e devolve o retrato atualizado. Se a leitura falhar, o erro sobe e o retrato fica como estava. */
  abstract reload(): Promise<IntegrationSnapshot>;

  /**
   * Chame logo depois de gravar ou apagar uma linha: recarrega o retrato deste processo e avisa os outros
   * (a API avisa o worker e as demais instâncias). O aviso é "melhor esforço": quem o perder se atualiza na
   * recarga periódica.
   */
  abstract notifyChanged(): Promise<IntegrationSnapshot>;

  get version(): number {
    return this.snapshot.version;
  }

  network(network: Network): NetworkAppSettings {
    return this.snapshot.networks[network];
  }

  get ai(): AiSettings {
    return this.snapshot.ai;
  }

  /** Redes que podem ser conectadas agora: com a simulação ligada, todas; senão, as que têm aplicativo completo. */
  get networksConfigured(): Network[] {
    if (this.simulation) return [...NETWORKS];
    return NETWORKS.filter((network) => this.snapshot.networks[network].configured);
  }
}
