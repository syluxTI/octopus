import { Injectable, Logger } from '@nestjs/common';
import type { Network } from '@octopus/shared';
import { AppConfig } from '../../config/app-config.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import { type AiFailure, classifyAiError } from '../texts/adapt-reply.js';
import { AiClient } from '../texts/ai-client.js';
import { buildSuggestionParams, readSuggestionReply } from './comment-suggestion.js';

export interface SuggestionInput {
  network: Network;
  profileName: string;
  publicationText: string;
  tone: string;
  authorName: string;
  commentText: string;
}

export interface Suggestion {
  text: string;
  /** Modelo que de fato respondeu. */
  model: string;
}

/**
 * SUGESTÃO DE RESPOSTA PELA IA — reaproveita o cliente e a configuração de IA do Octopus (`AiClient` de
 * modules/texts; chave e modelo de `IntegrationSettings`, em que o painel tem precedência sobre o ambiente).
 * Usada pela coleta (sugestão automática) e por `POST /comments/:id/suggest`.
 *
 * `suggest` lança `AiFailure` quando a IA falha (já registrada em log, sem o texto do comentário nem a chave);
 * erro que não é da IA sobe como está.
 */
@Injectable()
export class CommentSuggestionService {
  private readonly logger = new Logger(CommentSuggestionService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly integrations: IntegrationSettings,
    private readonly ai: AiClient,
  ) {}

  /** false = servidor sem chave de IA. */
  get available(): boolean {
    return this.ai.available;
  }

  async suggest(input: SuggestionInput): Promise<Suggestion> {
    const { env } = this.config;
    const model = this.integrations.ai.model;
    try {
      const message = await this.ai.createMessage(
        buildSuggestionParams({ ...input, model, effort: env.AI_EFFORT }),
        { timeoutMs: env.AI_TIMEOUT_SECONDS * 1000 },
      );
      return { text: readSuggestionReply(message), model: message.model || model };
    } catch (error) {
      const failure = classifyAiError(error);
      if (!failure) throw error;
      this.logFailure(failure, model);
      throw failure;
    }
  }

  private logFailure(failure: AiFailure, model: string): void {
    const details = Object.entries(failure.details)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(' ');
    const line = `IA (${model}): sugestão de resposta não concluída. motivo=${failure.reason}${details ? ` ${details}` : ''}`;
    if (failure.reason === 'account' || failure.reason === 'bad_request') this.logger.error(line);
    else this.logger.warn(line);
  }
}
