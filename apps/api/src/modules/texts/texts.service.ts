import { Injectable, Logger } from '@nestjs/common';
import {
  type AdaptedText,
  type AdaptTextRequest,
  type AdaptTextResponse,
  countHashtags,
  countMentions,
  type Destination,
  fallbackDestinationText,
  validateDestinationText,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AppConfig } from '../../config/app-config.js';
import { RateCounterService } from '../../infra/redis/rate-counter.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IntegrationSettings } from '../integrations/integration-settings.js';
import {
  type AdaptContext,
  buildAdaptParams,
  buildCorrectionParams,
  type CorrectionItem,
} from './adapt-prompt.js';
import { AiFailure, classifyAiError, readAdaptReply } from './adapt-reply.js';
import { AiClient, type AiMessageParams } from './ai-client.js';
import { type DraftText, fitDestinationText } from './fit-text.js';

/** Adaptações por usuário a cada janela: protege a cota da conta de IA de um uso descontrolado. */
export const ADAPT_RATE_LIMIT = 20;
export const ADAPT_RATE_WINDOW_SECONDS = 60;

/** Com menos tempo que isto até o teto da adaptação, a correção não é pedida: vai direto o ajuste determinístico. */
const MIN_CORRECTION_MS = 5_000;

const RETRY_LATER_MESSAGE =
  'A adaptação por IA está indisponível no momento. Tente de novo em instantes ou use o texto-base.';
const NOT_ADAPTED_MESSAGE =
  'A IA não conseguiu adaptar este texto. Use o texto-base e ajuste cada rede à mão.';
const RATE_LIMITED_MESSAGE = 'Muitas adaptações em pouco tempo. Aguarde um instante e tente de novo.';

interface Generated {
  texts: AdaptedText[];
  /** Modelo que de fato respondeu (pode ser o substituto, quando o pedido recusa por política). */
  model: string;
  corrected: boolean;
  /** Destinos encaixados nos limites pelo ajuste determinístico. */
  adjusted: Destination[];
  /** Destinos que a IA não entregou nem na correção: ficaram com o texto-base. */
  copied: Destination[];
}

/** O que impede publicar cada texto (ou a falta dele), em frases que vão para o pedido de correção. */
function findProblems(
  destinations: readonly Destination[],
  drafts: ReadonlyMap<Destination, DraftText>,
): CorrectionItem[] {
  const problems: CorrectionItem[] = [];
  for (const destination of destinations) {
    const draft = drafts.get(destination);
    if (!draft) {
      problems.push({ destination, previous: null, issues: ['faltou o texto deste destino'] });
      continue;
    }
    const issues = validateDestinationText(destination, draft).map((issue) => {
      if (issue.code === 'TOO_MANY_HASHTAGS') return `${issue.message} (tem ${countHashtags(draft.body)})`;
      if (issue.code === 'TOO_MANY_MENTIONS') return `${issue.message} (tem ${countMentions(draft.body)})`;
      return issue.message;
    });
    if (issues.length > 0) problems.push({ destination, previous: draft, issues });
  }
  return problems;
}

/** Texto por destino (RF-09, RF-10) — contrato em packages/shared/src/contracts/publications.ts. */
@Injectable()
export class TextsService {
  private readonly logger = new Logger(TextsService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly integrations: IntegrationSettings,
    private readonly ai: AiClient,
    private readonly rate: RateCounterService,
    private readonly audit: AuditService,
  ) {}

  async adapt(auth: AuthContext, input: AdaptTextRequest, request: Request): Promise<AdaptTextResponse> {
    const { baseText, destinations } = input;

    // Sem chave de IA: a prévia é o próprio texto-base em cada destino, para a pessoa ajustar à mão.
    if (!this.ai.available) {
      const texts = destinations.map((destination) => ({
        destination,
        ...fallbackDestinationText(destination, baseText),
        aiGenerated: false,
      }));
      await this.audit.record({
        action: 'text.adapted',
        auth,
        request,
        meta: { destinations, aiGenerated: false, model: null },
      });
      return { texts, aiGenerated: false, model: null };
    }

    await this.enforceRateLimit(auth);
    const generated = await this.generate(input);
    // A auditoria registra o que foi feito, nunca o que foi escrito: nem o texto-base, nem a orientação, nem o resultado.
    await this.audit.record({
      action: 'text.adapted',
      auth,
      request,
      meta: {
        destinations,
        aiGenerated: true,
        model: generated.model,
        corrected: generated.corrected,
        adjustedDestinations: generated.adjusted,
        copiedDestinations: generated.copied,
      },
    });
    return { texts: generated.texts, aiGenerated: true, model: generated.model };
  }

  private async enforceRateLimit(auth: AuthContext): Promise<void> {
    const result = await this.rate.hit(
      `texts-adapt:${auth.user.id}`,
      ADAPT_RATE_LIMIT,
      ADAPT_RATE_WINDOW_SECONDS,
    );
    if (result.allowed) return;
    const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000));
    throw new AppException('RATE_LIMITED', 429, RATE_LIMITED_MESSAGE, { retryAfterSeconds });
  }

  private async generate(input: AdaptTextRequest): Promise<Generated> {
    const { baseText, destinations } = input;
    const { env } = this.config;
    const context: AdaptContext = {
      // Modelo em uso agora: o do painel, senão `AI_MODEL`, senão o padrão do sistema.
      model: this.integrations.ai.model,
      effort: env.AI_EFFORT,
      baseText,
      guidance: input.guidance,
    };
    // AI_TIMEOUT_SECONDS é o teto da adaptação inteira (pedido + eventual correção), não de cada chamada.
    const deadline = Date.now() + env.AI_TIMEOUT_SECONDS * 1000;

    let first: { drafts: Map<Destination, DraftText>; model: string };
    try {
      first = await this.ask(buildAdaptParams(context, destinations), destinations, deadline);
    } catch (error) {
      throw this.unavailable(error, context.model);
    }
    const { drafts } = first;

    // Texto faltando ou fora das regras da rede: UMA correção, dizendo ao modelo exatamente o que está errado.
    const problems = findProblems(destinations, drafts);
    let corrected = false;
    if (problems.length > 0 && deadline - Date.now() >= MIN_CORRECTION_MS) {
      try {
        const fix = await this.ask(
          buildCorrectionParams(context, problems),
          problems.map((problem) => problem.destination),
          deadline,
        );
        for (const [destination, draft] of fix.drafts) drafts.set(destination, draft);
        corrected = true;
      } catch (error) {
        // A primeira resposta continua valendo: sem a correção, o ajuste determinístico cuida dos limites.
        const failure = classifyAiError(error);
        if (!failure) throw error;
        this.logFailure(failure, context.model, 'correção não concluída; segue o ajuste determinístico');
      }
    }

    if (drafts.size === 0) {
      throw this.unavailable(new AiFailure('invalid_output'), context.model);
    }

    const adjusted: Destination[] = [];
    const copied: Destination[] = [];
    const texts = destinations.map((destination): AdaptedText => {
      const draft = drafts.get(destination);
      if (!draft) copied.push(destination);
      // Nunca sai daqui um texto que a própria API recusaria ao publicar.
      const fitted = fitDestinationText(
        destination,
        draft ?? fallbackDestinationText(destination, baseText),
        baseText,
      );
      if (draft && fitted.adjusted) adjusted.push(destination);
      if (validateDestinationText(destination, fitted).length > 0) {
        throw new Error(`Ajuste determinístico deixou ${destination} fora das regras`);
      }
      return { destination, title: fitted.title, body: fitted.body, aiGenerated: draft !== undefined };
    });
    if (adjusted.length > 0 || copied.length > 0) {
      this.logger.warn(
        `Adaptação de texto (${first.model}): ajustados ${adjusted.join(', ') || 'nenhum'}; ` +
          `copiados do texto-base ${copied.join(', ') || 'nenhum'}.`,
      );
    }
    return { texts, model: first.model || context.model, corrected, adjusted, copied };
  }

  /** Uma chamada ao modelo, dentro do tempo que resta. Lança `AiFailure` ou o erro tipado da SDK. */
  private async ask(
    params: AiMessageParams,
    destinations: readonly Destination[],
    deadline: number,
  ): Promise<{ drafts: Map<Destination, DraftText>; model: string }> {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new AiFailure('timeout');
    const message = await this.ai.createMessage(params, { timeoutMs });
    return { drafts: readAdaptReply(message, destinations), model: message.model };
  }

  /**
   * Converte a falha da IA no 503 do contrato. A resposta não expõe o motivo; ele vai para o log, sem o texto do
   * usuário e sem a chave. Erro que não é da IA (defeito nosso) volta como está, para virar erro interno.
   */
  private unavailable(error: unknown, model: string): unknown {
    const failure = classifyAiError(error);
    if (!failure) return error;
    this.logFailure(failure, model, 'adaptação não concluída');
    return new AppException(
      'AI_UNAVAILABLE',
      503,
      failure.transient ? RETRY_LATER_MESSAGE : NOT_ADAPTED_MESSAGE,
    );
  }

  private logFailure(failure: AiFailure, model: string, outcome: string): void {
    const details = Object.entries(failure.details)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(' ');
    const line = `IA (${model}): ${outcome}. motivo=${failure.reason}${details ? ` ${details}` : ''}`;
    // Chave recusada, conta sem crédito ou pedido inválido não se resolvem sozinhos: alguém precisa agir.
    if (failure.reason === 'account' || failure.reason === 'bad_request') this.logger.error(line);
    else this.logger.warn(line);
  }
}
