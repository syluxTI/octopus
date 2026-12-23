import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import type { AppConfig } from '../../config/app-config.js';
import type { IntegrationSettings } from '../integrations/integration-settings.js';

/** Modelo usado quando nem o painel nem `AI_MODEL` escolhem um. Identificador exato, sem sufixo de data. */
export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

/** Rota interativa: uma nova tentativa automática da SDK (429, 5xx, queda de conexão) e nada além disso. */
export const AI_MAX_RETRIES = 1;

export type AiMessageParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type AiMessage = Anthropic.Beta.Messages.BetaMessage;
/** Ficha de um modelo no catálogo da conta (Models API). */
export type AiModelInfo = Anthropic.ModelInfo;

export interface AiCallOptions {
  /** Teto desta chamada, somando a nova tentativa automática (milissegundos). */
  timeoutMs: number;
}

/**
 * Porta de saída para o Claude (token de injeção). Os serviços só conhecem esta classe; os testes a trocam por um
 * falso com `overrideProvider(AiClient)`, que devolve mensagens e lança erros no formato da própria SDK.
 */
export abstract class AiClient {
  /** false = servidor sem chave de IA: a adaptação apenas copia o texto-base. */
  abstract readonly available: boolean;

  /** Envia o pedido como está. Erros sobem nas classes tipadas da SDK (`Anthropic.APIError` e derivadas). */
  abstract createMessage(params: AiMessageParams, options: AiCallOptions): Promise<AiMessage>;

  /**
   * Consulta a ficha de um modelo com a chave em uso, SEM gerar texto (não consome tokens): é como o teste da
   * chave confere se a Anthropic aceita a chave e se a conta conhece o modelo. Uma tentativa só; erros sobem
   * nas classes tipadas da SDK (401 chave recusada, 403 sem permissão, 404 modelo desconhecido...).
   */
  abstract retrieveModel(model: string, options: AiCallOptions): Promise<AiModelInfo>;
}

/**
 * Cliente real, sobre a SDK oficial `@anthropic-ai/sdk`.
 *
 * A chave vem de `IntegrationSettings` (painel → `ANTHROPIC_API_KEY`) NA HORA de cada chamada: o Admin troca a
 * chave em Configurações → Integrações e a chamada seguinte já usa a nova, sem reiniciar. O cliente da SDK é
 * reaproveitado enquanto a chave for a mesma.
 */
export class AnthropicAiClient extends AiClient {
  private cached: { apiKey: string; client: Anthropic } | null = null;

  /** `overrides` existe para os testes apontarem a SDK para um servidor local (`baseURL`). */
  constructor(
    private readonly settings: IntegrationSettings,
    private readonly config: AppConfig,
    private readonly overrides: Pick<ClientOptions, 'baseURL'> = {},
  ) {
    super();
  }

  get available(): boolean {
    return this.settings.ai.apiKey !== null;
  }

  async createMessage(params: AiMessageParams, options: AiCallOptions): Promise<AiMessage> {
    // `timeout` vale por tentativa; o sinal corta a chamada inteira (tentativa + nova tentativa) no mesmo teto.
    return this.client().beta.messages.create(params, {
      timeout: options.timeoutMs,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  }

  async retrieveModel(model: string, options: AiCallOptions): Promise<AiModelInfo> {
    // GET /v1/models/{id}: confere a chave e o modelo sem pedido de geração. Sem nova tentativa: o teste da
    // chave relata o que a Anthropic respondeu agora (limite e sobrecarga são respostas válidas do teste).
    return this.client().models.retrieve(model, null, {
      timeout: options.timeoutMs,
      signal: AbortSignal.timeout(options.timeoutMs),
      maxRetries: 0,
    });
  }

  private client(): Anthropic {
    const apiKey = this.settings.ai.apiKey;
    // A chave vem só de `IntegrationSettings`. Sem ela NÃO se cria cliente: `new Anthropic()` sem chave
    // procuraria outras credenciais no ambiente da máquina (token, perfil de login), e a adaptação passaria a
    // usar uma conta que ninguém configurou para o Octopus.
    if (!apiKey) throw new Error('Cliente de IA usado sem chave configurada');
    if (this.cached?.apiKey !== apiKey) {
      this.cached = {
        apiKey,
        client: new Anthropic({
          apiKey,
          timeout: this.config.env.AI_TIMEOUT_SECONDS * 1000, // a SDK de TypeScript conta em milissegundos
          maxRetries: AI_MAX_RETRIES,
          ...this.overrides,
        }),
      };
    }
    return this.cached.client;
  }
}
