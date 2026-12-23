import type { ErrorKind } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import type { ProviderHttpResponse } from '../http/provider-http.js';
import { ProviderError } from '../provider.types.js';
import { classifyMetaError, ensureMetaOk, isMetaError, metaRetryAfterSeconds } from './meta.errors.js';
import { type ProviderErrorDetail, retryAfterFromHeaders } from './provider-errors.js';
import {
  classifyTikTokError,
  classifyTikTokFailReason,
  ensureTikTokOk,
  isTikTokError,
} from './tiktok.errors.js';
import {
  classifyYouTubeError,
  ensureYouTubeOk,
  isYouTubeError,
  secondsUntilPacificMidnight,
  YOUTUBE_NO_CHANNEL_MESSAGE,
} from './youtube.errors.js';

const SECRET = 'EAAG-token-super-secreto-1234567890';

function response(status: number, body: unknown, headers: Record<string, string> = {}): ProviderHttpResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body,
    text: JSON.stringify(body),
  };
}

const graph = (code: number, subcode?: number, extra: Record<string, unknown> = {}) =>
  response(400, {
    error: { message: 'Erro da Graph API', type: 'OAuthException', code, error_subcode: subcode, ...extra },
  });

function detail(error: ProviderError): ProviderErrorDetail {
  return error.cause as ProviderErrorDetail;
}

describe('classifyMetaError', () => {
  const cases: Array<[label: string, input: ProviderHttpResponse, kind: ErrorKind, code: string]> = [
    ['token expirado', graph(190, 463), 'AUTH', '190/463'],
    ['sessão inválida', graph(102), 'AUTH', '102'],
    ['exige token de Página', graph(190, 2069032), 'AUTH', '190/2069032'],
    ['limite do app', graph(4), 'RATE_LIMIT', '4'],
    ['limite do usuário', graph(17), 'RATE_LIMIT', '17'],
    ['limite de Páginas', graph(32), 'RATE_LIMIT', '32'],
    ['limite personalizado', graph(613), 'RATE_LIMIT', '613'],
    ['limite de Página (BUC)', graph(80001), 'RATE_LIMIT', '80001'],
    ['limite do Instagram (BUC)', graph(80002), 'RATE_LIMIT', '80002'],
    ['limite do aplicativo', graph(341), 'RATE_LIMIT', '341'],
    ['limite diário de publicação', graph(9, 2207042), 'RATE_LIMIT', '9/2207042'],
    ['permissão negada', graph(10), 'PERMISSION', '10'],
    ['faixa 200 a 299', graph(200), 'PERMISSION', '200'],
    ['faixa 200 a 299 (fim)', graph(299), 'PERMISSION', '299'],
    ['sem tarefa na Página', graph(1, 2853006), 'PERMISSION', '1/2853006'],
    ['suspeita de spam', graph(4, 2207051), 'PERMISSION', '4/2207051'],
    ['conta restrita', graph(25, 2207050), 'PERMISSION', '25/2207050'],
    ['bloqueio por política', graph(368), 'PERMISSION', '368'],
    ['erro desconhecido da API', graph(1), 'TRANSIENT', '1'],
    ['serviço indisponível', graph(2), 'TRANSIENT', '2'],
    ['demora no download', graph(-2, 2207003), 'TRANSIENT', '-2/2207003'],
    ['mídia não está pronta', graph(9007, 2207027), 'TRANSIENT', '9007/2207027'],
    ['recriar contêiner', graph(-2, 2207020), 'TRANSIENT', '-2/2207020'],
    ['formato do vídeo', graph(352, 2207026), 'CONTENT', '352/2207026'],
    ['legenda longa', graph(36004, 2207010), 'CONTENT', '36004/2207010'],
    ['capa fora do vídeo', graph(1, 2207057), 'CONTENT', '1/2207057'],
    ['parâmetro inválido', graph(100), 'CONTENT', '100'],
    ['post duplicado', graph(506), 'CONTENT', '506'],
    ['duração do Reel', graph(1363128), 'CONTENT', '1363128'],
    ['proporção do Reel em subcódigo', graph(100, 1363040), 'CONTENT', '100/1363040'],
    ['código que a tabela não conhece', graph(999999), 'UNKNOWN', '999999'],
    [
      'login do Instagram',
      response(400, { error_type: 'OAuthException', code: 400, error_message: 'x' }),
      'UNKNOWN',
      'OAuthException',
    ],
  ];

  it.each(cases)('%s', (_label, input, kind, code) => {
    const error = classifyMetaError('INSTAGRAM', input);
    expect(error).toBeInstanceOf(ProviderError);
    expect({ kind: error.kind, code: error.code }).toEqual({ kind, code });
    expect(error.httpStatus).toBe(400);
  });

  it('classifica pelo código mesmo com HTTP 200 e só usa o status como último recurso', () => {
    expect(isMetaError(response(200, { error: { code: 190 } }))).toBe(true);
    expect(classifyMetaError('FACEBOOK', response(503, null)).kind).toBe('TRANSIENT');
    expect(classifyMetaError('FACEBOOK', response(429, null)).kind).toBe('RATE_LIMIT');
    // 401/403 sem código da Graph API não dizem nada: os erros da Meta vêm quase todos com HTTP 400.
    expect(classifyMetaError('FACEBOOK', response(401, null)).kind).toBe('UNKNOWN');
    expect(
      classifyMetaError('FACEBOOK', response(400, { error: { type: 'ProcessingFailedError' } })).kind,
    ).toBe('TRANSIENT');
  });

  it('usa o prazo informado pela rede (minutos em X-Business-Use-Case-Usage) como retryAfterSeconds', () => {
    const usage = JSON.stringify({
      '1789': [
        { type: 'pages', call_count: 100, estimated_time_to_regain_access: 19 },
        { type: 'instagram', call_count: 10, estimated_time_to_regain_access: 0 },
      ],
    });
    const error = classifyMetaError(
      'FACEBOOK',
      response(400, { error: { code: 80001 } }, { 'x-business-use-case-usage': usage }),
    );
    expect(error.kind).toBe('RATE_LIMIT');
    expect(error.retryAfterSeconds).toBe(19 * 60);

    expect(
      metaRetryAfterSeconds(new Headers({ 'x-business-use-case-usage': 'isto não é JSON' })),
    ).toBeUndefined();
    expect(metaRetryAfterSeconds(new Headers({ 'retry-after': '30' }))).toBe(30);
    // Limite diário de publicação: sem prazo da rede, vale a janela de 24 h da doc.
    expect(classifyMetaError('INSTAGRAM', graph(9, 2207042)).retryAfterSeconds).toBe(86_400);
    // Só limites carregam prazo.
    expect(classifyMetaError('FACEBOOK', graph(190), new Date()).retryAfterSeconds).toBeUndefined();
  });

  it('mensagem em pt-BR sem o texto da rede; o diagnóstico vai mascarado na causa', () => {
    const error = classifyMetaError(
      'FACEBOOK',
      graph(190, 463, {
        message: `Error validating access token ${SECRET}: Session has expired`,
        fbtrace_id: 'AbC123',
      }),
    );
    expect(error.message).toBe(
      'A conexão com o Facebook expirou ou foi revogada. Conecte a conta novamente.',
    );
    expect(detail(error)).toEqual({
      network: 'FACEBOOK',
      httpStatus: 400,
      code: '190/463',
      networkMessage: 'Error validating access token [oculto] Session has expired',
      traceId: 'AbC123',
    });
    expect(JSON.stringify([error.message, error.cause])).not.toContain(SECRET);
    expect(classifyMetaError('INSTAGRAM', graph(999999)).message).toBe(
      'O Instagram devolveu um erro inesperado (código 999999).',
    );
  });

  it('ensureMetaOk devolve o corpo de sucesso e lança o erro classificado', () => {
    expect(ensureMetaOk('FACEBOOK', response(200, { id: '1' }))).toEqual({ id: '1' });
    expect(() => ensureMetaOk('FACEBOOK', graph(10))).toThrow(ProviderError);
    const unexpected = (() => {
      try {
        ensureMetaOk('FACEBOOK', response(200, 'texto'));
      } catch (error) {
        return error as ProviderError;
      }
      return null;
    })();
    expect(unexpected).toMatchObject({ kind: 'UNKNOWN', code: 'unexpected_response' });
  });
});

describe('classifyTikTokError', () => {
  const api = (code: string, status = 400) =>
    response(status, { data: {}, error: { code, message: 'Erro', log_id: 'log-1' } });
  const oauth = (code: string) =>
    response(400, { error: code, error_description: 'Descrição', log_id: 'log-2' });

  const cases: Array<
    [label: string, input: ProviderHttpResponse, kind: ErrorKind, code: string | undefined]
  > = [
    ['token inválido', api('access_token_invalid', 401), 'AUTH', 'access_token_invalid'],
    ['refresh recusado', oauth('invalid_grant'), 'AUTH', 'invalid_grant'],
    ['limite por minuto', api('rate_limit_exceeded', 429), 'RATE_LIMIT', 'rate_limit_exceeded'],
    ['limite diário da conta', api('spam_risk_too_many_posts'), 'RATE_LIMIT', 'spam_risk_too_many_posts'],
    ['teto de criadores do app', api('reached_active_user_cap'), 'RATE_LIMIT', 'reached_active_user_cap'],
    ['falta de escopo', api('scope_not_authorized', 401), 'PERMISSION', 'scope_not_authorized'],
    [
      'conta banida de postar',
      api('spam_risk_user_banned_from_posting'),
      'PERMISSION',
      'spam_risk_user_banned_from_posting',
    ],
    ['erro interno', api('internal_error', 500), 'TRANSIENT', 'internal_error'],
    ['parâmetro inválido', api('invalid_params'), 'CONTENT', 'invalid_params'],
    [
      'privacidade fora das opções',
      api('privacy_level_option_mismatch'),
      'CONTENT',
      'privacy_level_option_mismatch',
    ],
    [
      'app sem auditoria',
      api('unaudited_client_can_only_post_to_private_accounts', 403),
      'CONTENT',
      'unaudited_client_can_only_post_to_private_accounts',
    ],
    ['credencial do app recusada', oauth('invalid_client'), 'UNKNOWN', 'invalid_client'],
    ['código que a tabela não conhece', api('algo_novo'), 'UNKNOWN', 'algo_novo'],
    ['5xx sem corpo', response(502, null), 'TRANSIENT', undefined],
    ['429 sem corpo', response(429, null), 'RATE_LIMIT', undefined],
    ['401 sem corpo', response(401, null), 'AUTH', undefined],
  ];

  it.each(cases)('%s', (_label, input, kind, code) => {
    const error = classifyTikTokError(input);
    expect({ kind: error.kind, code: error.code }).toEqual({ kind, code });
    expect(error.httpStatus).toBe(input.status);
  });

  it('erro de negócio com HTTP 200 é erro; `ok` é sucesso', () => {
    const business = response(200, {
      data: {},
      error: { code: 'spam_risk_too_many_posts', message: '', log_id: 'x' },
    });
    expect(isTikTokError(business)).toBe(true);
    expect(() => ensureTikTokOk(business)).toThrow(ProviderError);
    const success = response(200, {
      data: { user: { open_id: 'a' } },
      error: { code: 'ok', message: '', log_id: 'x' },
    });
    expect(isTikTokError(success)).toBe(false);
    expect(ensureTikTokOk(success)).toMatchObject({ data: { user: { open_id: 'a' } } });
  });

  it('prazos: Retry-After da rede, 60 s da janela por minuto e 24 h dos tetos diários', () => {
    expect(classifyTikTokError(api('rate_limit_exceeded', 429)).retryAfterSeconds).toBe(60);
    const informed = response(429, { error: { code: 'rate_limit_exceeded' } }, { 'retry-after': '7' });
    expect(classifyTikTokError(informed).retryAfterSeconds).toBe(7);
    expect(classifyTikTokError(api('spam_risk_too_many_posts')).retryAfterSeconds).toBe(86_400);
  });

  it('mensagem sem segredos e log_id na causa', () => {
    const error = classifyTikTokError(
      response(401, {
        error: { code: 'access_token_invalid', message: `The token ${SECRET} is invalid`, log_id: 'log-9' },
      }),
    );
    expect(error.message).toBe('A conexão com o TikTok expirou ou foi revogada. Conecte a conta novamente.');
    expect(detail(error)).toMatchObject({
      traceId: 'log-9',
      networkMessage: 'The token [oculto] is invalid',
    });
    expect(JSON.stringify([error.message, error.cause])).not.toContain(SECRET);
  });

  it('classifica o fail_reason da consulta de status', () => {
    expect(classifyTikTokFailReason('video_pull_failed').kind).toBe('TRANSIENT');
    expect(classifyTikTokFailReason('duration_check_failed').kind).toBe('CONTENT');
    expect(classifyTikTokFailReason('auth_removed').kind).toBe('PERMISSION');
    expect(classifyTikTokFailReason('motivo_novo')).toMatchObject({ kind: 'UNKNOWN', code: 'motivo_novo' });
  });
});

describe('classifyYouTubeError', () => {
  const api = (status: number, reason: string) =>
    response(status, {
      error: { code: status, message: 'Erro', errors: [{ reason, domain: 'youtube', message: 'Erro' }] },
    });
  const oauth = (code: string) => response(400, { error: code, error_description: 'Bad Request' });

  const cases: Array<
    [label: string, input: ProviderHttpResponse, kind: ErrorKind, code: string | undefined]
  > = [
    ['token inválido', api(401, 'authorizationRequired'), 'AUTH', 'authorizationRequired'],
    ['refresh recusado', oauth('invalid_grant'), 'AUTH', 'invalid_grant'],
    ['401 sem motivo conhecido', api(401, 'authError'), 'AUTH', 'authError'],
    ['cota do projeto', api(403, 'quotaExceeded'), 'RATE_LIMIT', 'quotaExceeded'],
    ['limite diário do canal', api(400, 'uploadLimitExceeded'), 'RATE_LIMIT', 'uploadLimitExceeded'],
    ['429 genérico', response(429, null), 'RATE_LIMIT', undefined],
    ['espera curta', api(403, 'rateLimitExceeded'), 'TRANSIENT', 'rateLimitExceeded'],
    ['espera curta no envio', api(429, 'uploadRateLimitExceeded'), 'TRANSIENT', 'uploadRateLimitExceeded'],
    ['erro do servidor', response(503, null), 'TRANSIENT', undefined],
    ['título inválido', api(400, 'invalidTitle'), 'CONTENT', 'invalidTitle'],
    ['faltou escopo', api(403, 'insufficientPermissions'), 'PERMISSION', 'insufficientPermissions'],
    ['conta sem canal', api(401, 'youtubeSignupRequired'), 'PERMISSION', 'youtubeSignupRequired'],
    [
      'conta suspensa',
      api(403, 'authenticatedUserAccountSuspended'),
      'PERMISSION',
      'authenticatedUserAccountSuspended',
    ],
    ['credencial do app recusada', oauth('invalid_client'), 'UNKNOWN', 'invalid_client'],
    ['403 que a tabela não conhece', api(403, 'accessNotConfigured'), 'UNKNOWN', 'accessNotConfigured'],
  ];

  it.each(cases)('%s', (_label, input, kind, code) => {
    const error = classifyYouTubeError(input);
    expect({ kind: error.kind, code: error.code }).toEqual({ kind, code });
    expect(error.httpStatus).toBe(input.status);
  });

  it('conta sem canal tem mensagem clara', () => {
    expect(classifyYouTubeError(api(401, 'youtubeSignupRequired')).message).toBe(YOUTUBE_NO_CHANNEL_MESSAGE);
  });

  it('cota do projeto espera até a meia-noite do Pacífico; limite do canal, 24 h', () => {
    // 2026-12-02T20:00:00Z = 12:00 em Los Angeles (PST, UTC-8): faltam 12 horas.
    const now = new Date('2026-12-02T20:00:00Z');
    expect(secondsUntilPacificMidnight(now)).toBe(12 * 3600);
    expect(classifyYouTubeError(api(403, 'quotaExceeded'), now).retryAfterSeconds).toBe(12 * 3600);
    expect(classifyYouTubeError(api(400, 'uploadLimitExceeded'), now).retryAfterSeconds).toBe(86_400);
  });

  it('mensagem sem segredos; ensureYouTubeOk devolve o corpo de sucesso', () => {
    const error = classifyYouTubeError(
      response(401, {
        error: { code: 401, message: `Invalid Credentials ${SECRET}`, errors: [{ reason: 'authError' }] },
      }),
    );
    expect(error.message).toBe('A conexão com o YouTube expirou ou foi revogada. Conecte a conta novamente.');
    expect(JSON.stringify([error.message, error.cause])).not.toContain(SECRET);
    expect(isYouTubeError(response(200, { items: [] }))).toBe(false);
    expect(ensureYouTubeOk(response(200, { items: [] }))).toEqual({ items: [] });
  });
});

describe('retryAfterFromHeaders', () => {
  it('aceita segundos e data', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(retryAfterFromHeaders(new Headers({ 'retry-after': '120' }), now)).toBe(120);
    expect(retryAfterFromHeaders(new Headers({ 'retry-after': 'Wed, 02 Dec 2026 12:01:30 GMT' }), now)).toBe(
      90,
    );
    expect(retryAfterFromHeaders(new Headers({ 'retry-after': 'depois' }), now)).toBeUndefined();
    expect(retryAfterFromHeaders(new Headers(), now)).toBeUndefined();
  });
});
