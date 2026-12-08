import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { AiModelInfo } from '../texts/ai-client.js';
import { describeAiModel, describeAiTestError } from './ai-key-test.js';

const MODEL = 'claude-opus-5-5';

const modelInfo = (overrides: Partial<AiModelInfo> = {}): AiModelInfo =>
  ({
    id: MODEL,
    type: 'model',
    display_name: 'Claude Opus 5.5',
    created_at: '2026-01-01T00:00:00Z',
    lifecycle: 'active',
    deprecated_at: null,
    ...overrides,
  }) as AiModelInfo;

/** Erro como a SDK o cria a partir de uma resposta HTTP da Anthropic. */
const apiError = (
  status: number,
  type: string,
  message = 'detalhe cru da Anthropic sk-ant-segredo',
): unknown =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, message, new Headers());

describe('teste da chave da IA: frases prontas', () => {
  it('modelo ativo: tudo certo, com o nome de exibição e o identificador', () => {
    expect(describeAiModel(MODEL, modelInfo())).toEqual({
      ok: true,
      outcome: 'accepted',
      message:
        'Tudo certo: a Anthropic aceitou a chave e conhece o modelo Claude Opus 5.5 (claude-opus-5-5).',
    });
    expect(describeAiModel(MODEL, modelInfo({ display_name: MODEL })).message).toBe(
      'Tudo certo: a Anthropic aceitou a chave e conhece o modelo claude-opus-5-5.',
    );
  });

  it('modelo em fim de vida ainda passa, com aviso; modelo desativado não passa', () => {
    const deprecated = describeAiModel(MODEL, modelInfo({ lifecycle: 'deprecated' }));
    expect(deprecated).toMatchObject({ ok: true, outcome: 'model_deprecated' });
    expect(deprecated.message).toMatch(/fim de vida/);

    const retired = describeAiModel(MODEL, modelInfo({ lifecycle: 'retired' }));
    expect(retired).toMatchObject({ ok: false, outcome: 'model_retired' });
    expect(retired.message).toMatch(/desativado pela Anthropic/);
  });

  it.each([
    [401, 'authentication_error', 'key_rejected', /recusou a chave/],
    [403, 'permission_error', 'key_forbidden', /não tem permissão/],
    [404, 'not_found_error', 'model_unknown', /não conhece o modelo "claude-opus-5-5"/],
    [402, 'billing_error', 'account_blocked', /suspensa ou sem crédito/],
    [429, 'rate_limit_error', 'rate_limited', /limite de pedidos/],
    [500, 'api_error', 'overloaded', /sobrecarregada ou instável/],
    [529, 'overloaded_error', 'overloaded', /sobrecarregada ou instável/],
    [408, 'timeout_error', 'no_response', /Sem resposta da Anthropic/],
    [400, 'invalid_request_error', 'refused', /recusou a consulta \(HTTP 400\)/],
  ] as const)('HTTP %i (%s) → %s', (status, type, outcome, phrase) => {
    const result = describeAiTestError(MODEL, apiError(status, type));
    expect(result).toMatchObject({ ok: false, outcome });
    expect(result?.message).toMatch(phrase);
    // A frase é nossa: nada da mensagem crua da Anthropic vai para a tela.
    expect(result?.message).not.toContain('detalhe cru');
    expect(result?.message).not.toContain('sk-ant-segredo');
  });

  it('sem conexão, tempo esgotado e teto da chamada viram "sem resposta da Anthropic"', () => {
    for (const error of [
      new Anthropic.APIConnectionError({ message: 'ECONNREFUSED' }),
      new Anthropic.APIConnectionTimeoutError(),
      new Anthropic.APIUserAbortError(),
    ]) {
      const result = describeAiTestError(MODEL, error);
      expect(result).toMatchObject({ ok: false, outcome: 'no_response' });
      expect(result?.message).toMatch(/^Sem resposta da Anthropic\./);
    }
  });

  it('erro que não é da SDK não vira frase: é defeito nosso e sobe como erro interno', () => {
    expect(describeAiTestError(MODEL, new Error('defeito'))).toBeNull();
    expect(describeAiTestError(MODEL, 'texto')).toBeNull();
  });
});
