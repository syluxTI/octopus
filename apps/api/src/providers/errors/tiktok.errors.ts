import { asRecord, type JsonRecord, readRecord, readString, redactSecrets } from '../http/json.js';
import type { ProviderHttpResponse } from '../http/provider-http.js';
import type { ProviderError } from '../provider.types.js';
import {
  buildProviderError,
  type ErrorRule,
  ONE_DAY_SECONDS,
  retryAfterFromHeaders,
  ruleFromHttpStatus,
  unexpectedResponseError,
} from './provider-errors.js';

/**
 * Erros do TikTok — docs/integracoes.md §3.5.
 *
 * Dois formatos:
 *  - API v2: `{"data":{...},"error":{"code":"ok"|"<código>","message","log_id"}}`. Pode vir erro de negócio com
 *    HTTP 200, então o `error.code` é sempre lido; `ok` significa sucesso.
 *  - OAuth (`/v2/oauth/token/`, `/v2/oauth/revoke/`): `{"error":"invalid_grant","error_description","log_id"}`.
 *
 * `ProviderError.code` é o código textual da rede (ou o `fail_reason` da consulta de status, na Onda 3).
 *
 * Decisões onde a doc não tem um tipo exato:
 *  - Erros de configuração do aplicativo (`url_ownership_unverified`,
 *    `unaudited_client_can_only_post_to_private_accounts`) saem como CONTENT: definitivos, com o motivo, sem mexer
 *    na conexão.
 *  - Conta banida de postar (`spam_risk_user_banned_from_posting`) sai como PERMISSION.
 *  - `rate_limit_exceeded` sai com 60 s (janela deslizante de 1 minuto) quando a rede não manda `Retry-After`;
 *    os tetos diários (`spam_risk_too_many_posts`, `reached_active_user_cap`) com 24 h.
 */

const TIKTOK = 'TIKTOK' as const;

const content = (message: (label: string) => string): ErrorRule => ({ kind: 'CONTENT', message });
const appConfig: ErrorRule = {
  kind: 'UNKNOWN',
  message: (label) =>
    `O ${label} recusou as credenciais ou a configuração do aplicativo neste servidor. Avise o administrador.`,
};

const RULES: Record<string, ErrorRule> = {
  // Transitórios
  internal_error: { kind: 'TRANSIENT' },
  internal: { kind: 'TRANSIENT' },
  video_pull_failed: { kind: 'TRANSIENT' },
  server_error: { kind: 'TRANSIENT' },
  temporarily_unavailable: { kind: 'TRANSIENT' },
  // Conteúdo
  invalid_param: content((label) => `O ${label} recusou a requisição: parâmetro inválido.`),
  invalid_params: content((label) => `O ${label} recusou a requisição: parâmetro inválido.`),
  privacy_level_option_mismatch: content(
    (label) => `A privacidade escolhida não está entre as opções que esta conta do ${label} aceita.`,
  ),
  file_format_check_failed: content((label) => `O ${label} não aceitou o formato do vídeo.`),
  duration_check_failed: content((label) => `O ${label} não aceitou a duração do vídeo.`),
  frame_rate_check_failed: content((label) => `O ${label} não aceitou a taxa de quadros do vídeo.`),
  picture_size_check_failed: content((label) => `O ${label} não aceitou a resolução do vídeo.`),
  publish_cancelled: content((label) => `A publicação foi cancelada no ${label}.`),
  spam_risk: content((label) => `O ${label} recusou a publicação por risco de spam.`),
  spam_risk_text: content((label) => `O ${label} recusou o texto da publicação por risco de spam.`),
  // Configuração do aplicativo (definitivo, com o motivo)
  url_ownership_unverified: content(
    (label) => `O ${label} não reconhece o domínio de onde o vídeo seria baixado. Avise o administrador.`,
  ),
  unaudited_client_can_only_post_to_private_accounts: content(
    (label) =>
      `O aplicativo ainda não passou pela auditoria do ${label}: só é possível publicar em contas privadas, com visibilidade "somente eu".`,
  ),
  // Limites
  rate_limit_exceeded: { kind: 'RATE_LIMIT', retryAfterSeconds: 60 },
  spam_risk_too_many_posts: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `Esta conta atingiu o limite diário de publicações do ${label}. Tente de novo amanhã.`,
    retryAfterSeconds: ONE_DAY_SECONDS,
  },
  // Envio como rascunho (D15, §8.9): no máximo 5 rascunhos pendentes por conta em 24 horas (403).
  spam_risk_too_many_pending_share: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `A conta já tem 5 rascunhos pendentes no ${label}. Conclua ou descarte os rascunhos no aplicativo do ` +
      `${label}; o Octopus tenta enviar de novo em 24 horas.`,
    retryAfterSeconds: ONE_DAY_SECONDS,
  },
  reached_active_user_cap: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `O aplicativo atingiu o teto de contas que podem publicar no ${label} em 24 horas. Tente de novo amanhã.`,
    retryAfterSeconds: ONE_DAY_SECONDS,
  },
  // Token inválido
  access_token_invalid: { kind: 'AUTH' },
  invalid_grant: { kind: 'AUTH' },
  access_denied: { kind: 'AUTH' },
  // Permissão
  scope_not_authorized: { kind: 'PERMISSION' },
  auth_removed: {
    kind: 'PERMISSION',
    message: (label) => `A autorização do Octopus foi removida no ${label}. Conecte a conta novamente.`,
  },
  spam_risk_user_banned_from_posting: {
    kind: 'PERMISSION',
    message: (label) =>
      `Esta conta está impedida de publicar no ${label}. Resolva a pendência no aplicativo do ${label}.`,
  },
  // OAuth: problema nas credenciais/configuração do aplicativo, não na conta do usuário
  invalid_client: appConfig,
  invalid_request: appConfig,
  invalid_scope: appConfig,
  unauthorized_client: appConfig,
  unsupported_grant_type: appConfig,
  unsupported_response_type: appConfig,
};

export interface TikTokErrorInfo {
  code: string;
  message: string | null;
  logId: string | null;
}

/** Lê o erro de uma resposta do TikTok; null quando não há erro (`error.code` = "ok" ou ausente). */
export function readTikTokError(body: unknown): TikTokErrorInfo | null {
  const oauthCode = readString(body, 'error');
  if (oauthCode) {
    return {
      code: oauthCode,
      message: readString(body, 'error_description'),
      logId: readString(body, 'log_id'),
    };
  }
  const error = readRecord(body, 'error');
  const code = readString(error, 'code');
  if (!error || !code || code === 'ok') return null;
  return { code, message: readString(error, 'message'), logId: readString(error, 'log_id') };
}

function build(info: TikTokErrorInfo | null, httpStatus: number, retryAfterSeconds?: number): ProviderError {
  const rule = (info ? RULES[info.code] : undefined) ?? ruleFromHttpStatus(httpStatus, true);
  return buildProviderError(
    rule,
    {
      network: TIKTOK,
      httpStatus,
      code: info?.code ?? null,
      networkMessage: info?.message ? redactSecrets(info.message) : null,
      traceId: info?.logId ?? null,
    },
    retryAfterSeconds,
  );
}

/** A resposta é um erro do TikTok? (status de falha ou `error.code` diferente de "ok"). */
export function isTikTokError(response: ProviderHttpResponse): boolean {
  return !response.ok || readTikTokError(response.body) !== null;
}

/** Converte uma resposta de erro do TikTok em `ProviderError` já classificado. */
export function classifyTikTokError(response: ProviderHttpResponse, now: Date = new Date()): ProviderError {
  return build(readTikTokError(response.body), response.status, retryAfterFromHeaders(response.headers, now));
}

/**
 * Classifica um `fail_reason` da consulta de status do post (`/v2/post/publish/status/fetch/`), que chega dentro
 * de uma resposta de sucesso. Motivo desconhecido sai como UNKNOWN.
 */
export function classifyTikTokFailReason(failReason: string): ProviderError {
  return build({ code: failReason, message: null, logId: null }, 200);
}

/** Devolve o corpo JSON (objeto) de uma resposta de sucesso; lança o `ProviderError` classificado se for erro. */
export function ensureTikTokOk(response: ProviderHttpResponse, now: Date = new Date()): JsonRecord {
  if (isTikTokError(response)) throw classifyTikTokError(response, now);
  const body = asRecord(response.body);
  if (!body) throw unexpectedResponseError(TIKTOK, response.status);
  return body;
}
