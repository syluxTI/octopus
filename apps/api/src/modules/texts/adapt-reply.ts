import Anthropic from '@anthropic-ai/sdk';
import type { Destination } from '@octopus/shared';
import { z } from 'zod';
import type { AiMessage } from './ai-client.js';
import type { DraftText } from './fit-text.js';

/** Por que a IA não entregou um texto aproveitável. Vai para o log; a resposta HTTP não expõe o motivo. */
export type AiFailureReason =
  | 'refusal' // o modelo (e o substituto, se houve) recusou o pedido
  | 'max_tokens' // a resposta foi cortada no teto de tokens
  | 'unexpected_stop' // parou por um motivo que não produz o texto final
  | 'invalid_output' // respondeu, mas não no formato pedido ou sem texto algum
  | 'timeout'
  | 'network'
  | 'account' // chave recusada (401), conta sem crédito (402) ou sem permissão (403): configuração do servidor
  | 'rate_limit' // limite de uso da conta na Anthropic (429)
  | 'bad_request' // pedido recusado (400, 404...): modelo inexistente ou parâmetro que ele não aceita
  | 'server' // erro ou sobrecarga do lado da Anthropic (5xx, 529)
  | 'sdk'; // outro erro da SDK

/** Detalhes técnicos para o log. Nunca recebem o texto do usuário nem a chave. */
export interface AiFailureDetails {
  status?: number | undefined;
  errorType?: string | null | undefined;
  requestId?: string | null | undefined;
  apiMessage?: string | undefined;
  stopReason?: string | null | undefined;
  refusalCategory?: string | null | undefined;
}

export class AiFailure extends Error {
  constructor(
    readonly reason: AiFailureReason,
    readonly details: AiFailureDetails = {},
  ) {
    super(`IA indisponível: ${reason}`);
    this.name = 'AiFailure';
  }

  /** Tentar de novo em instantes pode resolver (ao contrário de recusa, texto fora do formato ou chave errada). */
  get transient(): boolean {
    return ['timeout', 'network', 'rate_limit', 'server'].includes(this.reason);
  }
}

const draftSchema = z.object({ title: z.string().nullish(), body: z.string() });
const replySchema = z.record(z.string(), z.unknown());

/**
 * Confere como o modelo parou e devolve o objeto JSON da resposta (saída estruturada), sem interpretar os campos.
 *
 * `stop_reason` é conferido ANTES de olhar o conteúdo: recusa (`refusal`) e corte por teto (`max_tokens`) chegam
 * com HTTP 200 e conteúdo vazio ou pela metade, e não são respostas.
 */
export function readReplyObject(message: AiMessage): Record<string, unknown> {
  if (message.stop_reason === 'refusal') {
    throw new AiFailure('refusal', { refusalCategory: message.stop_details?.category ?? null });
  }
  if (message.stop_reason === 'max_tokens') throw new AiFailure('max_tokens');
  if (message.stop_reason !== 'end_turn') {
    throw new AiFailure('unexpected_stop', { stopReason: message.stop_reason });
  }

  // Com a nova tentativa do lado do servidor, o conteúdo pode trazer um bloco `fallback` (e blocos de raciocínio)
  // antes do texto; em resposta sem streaming, o trecho do modelo que recusou não vem. Só os blocos de texto contam.
  const text = message.content.reduce((all, block) => (block.type === 'text' ? all + block.text : all), '');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AiFailure('invalid_output');
  }
  const reply = replySchema.safeParse(json);
  if (!reply.success) throw new AiFailure('invalid_output');
  return reply.data;
}

/** Um campo da resposta como rascunho de texto; null quando não veio, veio fora do formato ou veio vazio. */
export function readDraft(value: unknown): DraftText | null {
  const draft = draftSchema.safeParse(value);
  if (!draft.success || draft.data.body.trim() === '') return null;
  return { title: draft.data.title?.trim() || null, body: draft.data.body.trim() };
}

/**
 * Lê a resposta do modelo e devolve o texto de cada destino que veio aproveitável (destino ausente ou com
 * texto vazio fica fora do mapa: quem chama decide pedir correção).
 */
export function readAdaptReply(
  message: AiMessage,
  destinations: readonly Destination[],
): Map<Destination, DraftText> {
  const reply = readReplyObject(message);
  const drafts = new Map<Destination, DraftText>();
  for (const destination of destinations) {
    const draft = readDraft(reply[destination]);
    if (draft) drafts.set(destination, draft);
  }
  return drafts;
}

const MAX_API_MESSAGE = 300;

/** Os campos de `Anthropic.APIError` que interessam ao log. */
interface ApiErrorInfo {
  status: number | undefined;
  type: string | null;
  requestID: string | null | undefined;
  apiMessage: string | null;
}

function apiDetails(error: ApiErrorInfo): AiFailureDetails {
  return {
    status: error.status,
    errorType: error.type,
    requestId: error.requestID,
    // Mensagem da API sobre o pedido (parâmetro inválido, modelo inexistente...); não repete o texto enviado.
    apiMessage: error.apiMessage?.slice(0, MAX_API_MESSAGE),
  };
}

/**
 * Traduz um erro da SDK em `AiFailure`, pelas classes tipadas e da mais específica para a mais geral (na SDK de
 * TypeScript, `APIUserAbortError` e `APIConnectionError` também derivam de `APIError`). Devolve null quando o
 * erro não é da SDK: aí é defeito nosso e deve subir como erro interno, não como "IA indisponível".
 */
export function classifyAiError(error: unknown): AiFailure | null {
  if (error instanceof AiFailure) return error;
  // O sinal de tempo esgotado da chamada (AiClient) aborta o pedido: a SDK relata como cancelamento.
  if (error instanceof Anthropic.APIUserAbortError) return new AiFailure('timeout');
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiFailure('timeout');
  if (error instanceof Anthropic.APIConnectionError) return new AiFailure('network');
  if (error instanceof Anthropic.AuthenticationError) return new AiFailure('account', apiDetails(error));
  if (error instanceof Anthropic.PaymentRequiredError) return new AiFailure('account', apiDetails(error));
  if (error instanceof Anthropic.PermissionDeniedError) return new AiFailure('account', apiDetails(error));
  if (error instanceof Anthropic.RequestTimeoutError) return new AiFailure('timeout', apiDetails(error));
  if (error instanceof Anthropic.RateLimitError) return new AiFailure('rate_limit', apiDetails(error));
  if (error instanceof Anthropic.InternalServerError) return new AiFailure('server', apiDetails(error));
  if (error instanceof Anthropic.APIError) return new AiFailure('bad_request', apiDetails(error));
  if (error instanceof Anthropic.AnthropicError) return new AiFailure('sdk');
  return null;
}
