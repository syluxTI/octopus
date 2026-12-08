import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { AiFailure, classifyAiError, readAdaptReply } from './adapt-reply.js';
import type { AiMessage } from './ai-client.js';

function message(overrides: Partial<AiMessage> & { json?: unknown } = {}): AiMessage {
  const { json, ...rest } = overrides;
  return {
    id: 'msg_teste',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: JSON.stringify(json ?? {}), citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    ...rest,
  } as AiMessage;
}

function failureOf(run: () => unknown): AiFailure {
  try {
    run();
  } catch (error) {
    if (error instanceof AiFailure) return error;
    throw error;
  }
  throw new Error('deveria ter falhado');
}

const apiError = (status: number, type: string): unknown =>
  Anthropic.APIError.generate(
    status,
    { type: 'error', error: { type, message: 'detalhe técnico da API' } },
    undefined,
    new Headers({ 'request-id': 'req_teste' }),
  );

describe('readAdaptReply', () => {
  it('devolve o texto de cada destino pedido, com título só quando veio', () => {
    const drafts = readAdaptReply(
      message({
        json: {
          INSTAGRAM_REELS: { body: '  Legenda #moda  ' },
          YOUTUBE_VIDEO: { title: ' Título ', body: 'Descrição' },
          TIKTOK_VIDEO: { body: 'não foi pedido' },
        },
      }),
      ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'],
    );
    expect([...drafts.entries()]).toEqual([
      ['INSTAGRAM_REELS', { title: null, body: 'Legenda #moda' }],
      ['YOUTUBE_VIDEO', { title: 'Título', body: 'Descrição' }],
    ]);
  });

  it('deixa de fora o destino ausente, vazio ou fora do formato', () => {
    const drafts = readAdaptReply(
      message({
        json: {
          INSTAGRAM_REELS: { body: '   ' },
          TIKTOK_VIDEO: 'texto solto',
          FACEBOOK_REELS: { body: 'ok' },
        },
      }),
      ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'FACEBOOK_REELS', 'YOUTUBE_SHORTS'],
    );
    expect([...drafts.keys()]).toEqual(['FACEBOOK_REELS']);
  });

  it('lê só os blocos de texto, mesmo com raciocínio e troca de modelo antes', () => {
    const drafts = readAdaptReply(
      message({
        model: 'claude-opus-5',
        content: [
          { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } },
          { type: 'thinking', thinking: '', signature: 'assinatura' },
          { type: 'text', text: '{"TIKTOK_VIDEO":{"body":"Legenda"}}', citations: null },
        ] as AiMessage['content'],
      }),
      ['TIKTOK_VIDEO'],
    );
    expect(drafts.get('TIKTOK_VIDEO')).toEqual({ title: null, body: 'Legenda' });
  });

  it('confere stop_reason antes do conteúdo: recusa, corte por teto e parada inesperada não são resposta', () => {
    const usable = { json: { TIKTOK_VIDEO: { body: 'Legenda' } } };
    const refusal = failureOf(() =>
      readAdaptReply(
        message({
          ...usable,
          stop_reason: 'refusal',
          stop_details: { type: 'refusal', category: 'cyber' } as AiMessage['stop_details'],
        }),
        ['TIKTOK_VIDEO'],
      ),
    );
    expect(refusal.reason).toBe('refusal');
    expect(refusal.details.refusalCategory).toBe('cyber');
    expect(refusal.transient).toBe(false);

    expect(
      failureOf(() => readAdaptReply(message({ ...usable, stop_reason: 'max_tokens' }), ['TIKTOK_VIDEO']))
        .reason,
    ).toBe('max_tokens');
    const paused = failureOf(() =>
      readAdaptReply(message({ ...usable, stop_reason: 'pause_turn' }), ['TIKTOK_VIDEO']),
    );
    expect(paused.reason).toBe('unexpected_stop');
    expect(paused.details.stopReason).toBe('pause_turn');
  });

  it('resposta que não é um objeto JSON é inaproveitável', () => {
    for (const text of ['', 'Claro! Aqui estão os textos:', '[1,2]', '"texto"', '{"TIKTOK_VIDEO":']) {
      const failure = failureOf(() =>
        readAdaptReply(message({ content: [{ type: 'text', text, citations: null }] }), ['TIKTOK_VIDEO']),
      );
      expect(failure.reason).toBe('invalid_output');
    }
  });
});

describe('classifyAiError', () => {
  it('traduz os erros tipados da SDK, do mais específico para o mais geral', () => {
    const cases: Array<[unknown, string, boolean]> = [
      [new Anthropic.APIUserAbortError(), 'timeout', true],
      [new Anthropic.APIConnectionTimeoutError(), 'timeout', true],
      [new Anthropic.APIConnectionError({ message: 'Connection error.' }), 'network', true],
      [apiError(401, 'authentication_error'), 'account', false],
      [apiError(402, 'billing_error'), 'account', false],
      [apiError(403, 'permission_error'), 'account', false],
      [apiError(408, 'timeout_error'), 'timeout', true],
      [apiError(429, 'rate_limit_error'), 'rate_limit', true],
      [apiError(500, 'api_error'), 'server', true],
      [apiError(529, 'overloaded_error'), 'server', true],
      [apiError(400, 'invalid_request_error'), 'bad_request', false],
      [apiError(404, 'not_found_error'), 'bad_request', false],
      [new Anthropic.AnthropicError('erro de configuração'), 'sdk', false],
    ];
    for (const [error, reason, transient] of cases) {
      const failure = classifyAiError(error);
      expect(failure?.reason, String(error)).toBe(reason);
      expect(failure?.transient).toBe(transient);
    }
  });

  it('guarda status, tipo, id da requisição e a mensagem da API para o log', () => {
    expect(classifyAiError(apiError(429, 'rate_limit_error'))?.details).toEqual({
      status: 429,
      errorType: 'rate_limit_error',
      requestId: 'req_teste',
      apiMessage: 'detalhe técnico da API',
    });
  });

  it('erro que não é da SDK não vira "IA indisponível"', () => {
    expect(classifyAiError(new TypeError('defeito nosso'))).toBeNull();
    expect(classifyAiError('texto')).toBeNull();
    const failure = new AiFailure('max_tokens');
    expect(classifyAiError(failure)).toBe(failure);
  });
});
