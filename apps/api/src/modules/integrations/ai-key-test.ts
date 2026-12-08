import Anthropic from '@anthropic-ai/sdk';
import type { AiModelInfo } from '../texts/ai-client.js';

/**
 * Tradução do resultado do teste da chave da IA (`POST /integrations/ai/test`) em frases pt-BR prontas para a
 * tela. O teste consulta a ficha do modelo (GET /v1/models/{id}), que confere a chave e o modelo sem gerar texto.
 *
 * As frases nunca repetem a chave nem a mensagem crua da Anthropic; `outcome` é o resumo que vai para a auditoria.
 */
export type AiKeyTestOutcome =
  | 'accepted'
  | 'model_deprecated'
  | 'model_retired'
  | 'key_rejected'
  | 'key_forbidden'
  | 'model_unknown'
  | 'account_blocked'
  | 'rate_limited'
  | 'overloaded'
  | 'no_response'
  | 'refused';

export interface AiKeyTestResult {
  ok: boolean;
  outcome: AiKeyTestOutcome;
  message: string;
}

const TRY_AGAIN = 'Tente de novo em instantes.';

/** A Anthropic aceitou a chave e devolveu a ficha do modelo. */
export function describeAiModel(model: string, info: AiModelInfo): AiKeyTestResult {
  // O nome de exibição é enfeite: a tela já mostra o identificador, que é o que o Admin digitou.
  const label = info.display_name && info.display_name !== model ? `${info.display_name} (${model})` : model;
  if (info.lifecycle === 'retired') {
    return {
      ok: false,
      outcome: 'model_retired',
      message: `A chave foi aceita, mas o modelo ${label} foi desativado pela Anthropic. Escolha outro modelo.`,
    };
  }
  if (info.lifecycle === 'deprecated') {
    return {
      ok: true,
      outcome: 'model_deprecated',
      message:
        `A Anthropic aceitou a chave e o modelo ${label} ainda responde, mas ele está em fim de vida: ` +
        'escolha um modelo atual antes que seja desativado.',
    };
  }
  return {
    ok: true,
    outcome: 'accepted',
    message: `Tudo certo: a Anthropic aceitou a chave e conhece o modelo ${label}.`,
  };
}

/**
 * A consulta falhou: diz o motivo pelas classes tipadas da SDK, da mais específica para a mais geral (na SDK de
 * TypeScript, `APIUserAbortError` e `APIConnectionError` também derivam de `APIError`). Devolve null quando o
 * erro não é da SDK: aí é defeito nosso e deve subir como erro interno.
 */
export function describeAiTestError(model: string, error: unknown): AiKeyTestResult | null {
  const failed = (outcome: AiKeyTestOutcome, message: string): AiKeyTestResult => ({
    ok: false,
    outcome,
    message,
  });

  // O teto da chamada aborta o pedido pelo sinal: a SDK relata como cancelamento.
  if (
    error instanceof Anthropic.APIUserAbortError ||
    error instanceof Anthropic.APIConnectionTimeoutError ||
    error instanceof Anthropic.APIConnectionError ||
    error instanceof Anthropic.RequestTimeoutError
  ) {
    return failed(
      'no_response',
      `Sem resposta da Anthropic. Confira se o servidor tem acesso à internet. ${TRY_AGAIN}`,
    );
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return failed(
      'key_rejected',
      'A Anthropic recusou a chave. Confira se ela foi copiada inteira e se continua ativa no console da Anthropic.',
    );
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return failed(
      'key_forbidden',
      'A chave existe, mas não tem permissão para esta consulta. Confira as permissões da chave no console da Anthropic.',
    );
  }
  if (error instanceof Anthropic.NotFoundError) {
    return failed(
      'model_unknown',
      `A chave foi aceita, mas esta conta não conhece o modelo "${model}". Confira o identificador do modelo.`,
    );
  }
  if (error instanceof Anthropic.OrganizationOnHoldError || error instanceof Anthropic.PaymentRequiredError) {
    return failed(
      'account_blocked',
      'A Anthropic bloqueou os pedidos desta conta (conta suspensa ou sem crédito). Confira a situação da conta no console da Anthropic.',
    );
  }
  if (error instanceof Anthropic.RateLimitError) {
    return failed('rate_limited', `A conta atingiu o limite de pedidos da Anthropic. ${TRY_AGAIN}`);
  }
  if (error instanceof Anthropic.InternalServerError) {
    return failed('overloaded', `A Anthropic está sobrecarregada ou instável no momento. ${TRY_AGAIN}`);
  }
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === 'number' ? ` (HTTP ${error.status})` : '';
    return failed('refused', `A Anthropic recusou a consulta${status}. Confira a chave e o modelo.`);
  }
  if (error instanceof Anthropic.AnthropicError) {
    return failed('no_response', `Não foi possível consultar a Anthropic. ${TRY_AGAIN}`);
  }
  return null;
}
