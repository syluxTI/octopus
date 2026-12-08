import { asRecord, type JsonRecord, readArray, readRecord, readString, redactSecrets } from '../http/json.js';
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
 * Erros do YouTube/Google — docs/integracoes.md §4.5.
 *
 * Dois formatos:
 *  - APIs do YouTube: `{"error":{"code":403,"message","errors":[{"reason","domain","message"}]}}`; classifica-se
 *    pelo `reason`.
 *  - OAuth (`oauth2.googleapis.com/token` e `/revoke`): `{"error":"invalid_grant","error_description"}`.
 *
 * `ProviderError.code` é o `reason` (ou o código OAuth).
 *
 * Decisões:
 *  - `rateLimitExceeded` e `uploadRateLimitExceeded` são TRANSIENT (a doc manda repetir com espera curta).
 *  - `quotaExceeded` sai com `retryAfterSeconds` até a meia-noite do horário do Pacífico, quando a cota do projeto
 *    zera; `uploadLimitExceeded` (limite diário do canal) com 24 h.
 *  - Problemas da conta (`youtubeSignupRequired`, conta suspensa ou encerrada) saem como PERMISSION: definitivos
 *    até o dono resolver no YouTube.
 */

const YOUTUBE = 'YOUTUBE' as const;

/** Código usado também quando `channels.list` responde sem nenhum canal. */
export const YOUTUBE_SIGNUP_REQUIRED = 'youtubeSignupRequired';

const content = (message: (label: string) => string): ErrorRule => ({ kind: 'CONTENT', message });
const appConfig: ErrorRule = {
  kind: 'UNKNOWN',
  message: (label) =>
    `O ${label} recusou as credenciais ou a configuração do aplicativo neste servidor. Avise o administrador.`,
};

/** Mensagem para conta Google sem canal (também usada pelo provedor de login). */
export const YOUTUBE_NO_CHANNEL_MESSAGE =
  'Esta conta Google ainda não tem um canal no YouTube. Crie o canal em youtube.com e conecte de novo.';

const RULES: Record<string, ErrorRule> = {
  // Transitórios (espera curta)
  rateLimitExceeded: { kind: 'TRANSIENT' },
  uploadRateLimitExceeded: { kind: 'TRANSIENT' },
  // Conteúdo
  invalidTitle: content((label) => `O ${label} não aceitou o título do vídeo.`),
  invalidDescription: content((label) => `O ${label} não aceitou a descrição do vídeo.`),
  invalidTags: content((label) => `O ${label} não aceitou as tags do vídeo.`),
  invalidCategoryId: content((label) => `O ${label} não aceitou a categoria do vídeo.`),
  invalidPublishAt: content((label) => `O ${label} não aceitou a data de publicação agendada.`),
  invalidVideoMetadata: content((label) => `O ${label} não aceitou os dados do vídeo.`),
  mediaBodyRequired: content((label) => `O ${label} não recebeu o arquivo do vídeo.`),
  invalidFilename: content((label) => `O ${label} não aceitou o nome do arquivo do vídeo.`),
  // Limites
  quotaExceeded: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `A cota diária do aplicativo no ${label} acabou. Ela volta à meia-noite do horário do Pacífico (EUA).`,
  },
  uploadLimitExceeded: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `Este canal atingiu o limite diário de envios do ${label}. Tente de novo em 24 horas.`,
    retryAfterSeconds: ONE_DAY_SECONDS,
  },
  // Token inválido
  authorizationRequired: { kind: 'AUTH' },
  invalid_grant: { kind: 'AUTH' },
  // Permissão
  insufficientPermissions: { kind: 'PERMISSION' },
  forbidden: { kind: 'PERMISSION' },
  forbiddenPrivacySetting: {
    kind: 'PERMISSION',
    message: (label) => `Esta conta não pode usar a privacidade escolhida no ${label}.`,
  },
  // Conta
  [YOUTUBE_SIGNUP_REQUIRED]: { kind: 'PERMISSION', message: () => YOUTUBE_NO_CHANNEL_MESSAGE },
  authenticatedUserAccountSuspended: {
    kind: 'PERMISSION',
    message: (label) =>
      `Esta conta do ${label} está suspensa. Resolva a pendência no ${label} e conecte de novo.`,
  },
  authenticatedUserAccountClosed: {
    kind: 'PERMISSION',
    message: (label) => `Esta conta do ${label} foi encerrada.`,
  },
  // OAuth: problema nas credenciais/configuração do aplicativo, não na conta do usuário
  invalid_client: appConfig,
  invalid_request: appConfig,
  invalid_scope: appConfig,
  unauthorized_client: appConfig,
  unsupported_grant_type: appConfig,
};

export interface YouTubeErrorInfo {
  /** `reason` do primeiro erro (ou o código OAuth); null quando a resposta não informa. */
  reason: string | null;
  message: string | null;
}

/** Lê o erro de uma resposta do Google; null quando o corpo não traz erro. */
export function readYouTubeError(body: unknown): YouTubeErrorInfo | null {
  const oauthCode = readString(body, 'error');
  if (oauthCode) return { reason: oauthCode, message: readString(body, 'error_description') };
  const error = readRecord(body, 'error');
  if (!error) return null;
  const reasons = readArray(error, 'errors')
    .map((entry) => readString(entry, 'reason'))
    .filter((reason): reason is string => reason !== null);
  // Havendo vários motivos, vale o primeiro que a tabela conhece.
  const reason = reasons.find((candidate) => RULES[candidate] !== undefined) ?? reasons[0] ?? null;
  return { reason, message: readString(error, 'message') };
}

/** Segundos até a próxima meia-noite em America/Los_Angeles (quando a cota do projeto zera). */
export function secondsUntilPacificMidnight(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  const elapsed = read('hour') * 3600 + read('minute') * 60 + read('second');
  return Math.max(60, ONE_DAY_SECONDS - elapsed);
}

/** A resposta é um erro do Google? (status de falha ou corpo com `error`). */
export function isYouTubeError(response: ProviderHttpResponse): boolean {
  return !response.ok || readYouTubeError(response.body) !== null;
}

/** Converte uma resposta de erro do YouTube/Google em `ProviderError` já classificado. */
export function classifyYouTubeError(response: ProviderHttpResponse, now: Date = new Date()): ProviderError {
  const info = readYouTubeError(response.body);
  const reason = info?.reason ?? null;
  const rule = (reason ? RULES[reason] : undefined) ?? ruleFromHttpStatus(response.status, true);
  const retryAfterSeconds =
    reason === 'quotaExceeded'
      ? secondsUntilPacificMidnight(now)
      : retryAfterFromHeaders(response.headers, now);
  return buildProviderError(
    rule,
    {
      network: YOUTUBE,
      httpStatus: response.status,
      code: reason,
      networkMessage: info?.message ? redactSecrets(info.message) : null,
      traceId: null,
    },
    retryAfterSeconds,
  );
}

/** Devolve o corpo JSON (objeto) de uma resposta de sucesso; lança o `ProviderError` classificado se for erro. */
export function ensureYouTubeOk(response: ProviderHttpResponse, now: Date = new Date()): JsonRecord {
  if (isYouTubeError(response)) throw classifyYouTubeError(response, now);
  const body = asRecord(response.body);
  if (!body) throw unexpectedResponseError(YOUTUBE, response.status);
  return body;
}

// ── Publicação (Onda 3) ─────────────────────────────────────────────────────
const UPLOAD_FAILURES: Record<string, ErrorRule> = {
  codec: content((label) => `O ${label} não reconheceu o codec do vídeo.`),
  conversion: content((label) => `O ${label} não conseguiu converter o vídeo.`),
  emptyFile: content((label) => `O arquivo enviado ao ${label} está vazio.`),
  invalidFile: content((label) => `O ${label} não aceitou o arquivo: o formato não é de vídeo válido.`),
  tooSmall: content((label) => `O arquivo é pequeno demais para o ${label}.`),
  // O envio foi interrompido do lado da rede: vale enviar de novo.
  uploadAborted: { kind: 'TRANSIENT' },
};

const rejected = (reason: string): ErrorRule => content((label) => `O ${label} rejeitou o vídeo: ${reason}.`);

const UPLOAD_REJECTIONS: Record<string, ErrorRule> = {
  duplicate: rejected('ele é igual a outro já enviado neste canal'),
  copyright: rejected('violação de direitos autorais'),
  claim: rejected('há uma reivindicação de direitos autorais sobre o conteúdo'),
  inappropriate: rejected('conteúdo considerado inadequado'),
  legal: rejected('motivo legal'),
  length: rejected('a duração passa do limite deste canal'),
  termsOfUse: rejected('violação dos Termos de Uso'),
  trademark: rejected('violação de marca registrada'),
  uploaderAccountClosed: RULES['authenticatedUserAccountClosed'] ?? { kind: 'PERMISSION' },
  uploaderAccountSuspended: RULES['authenticatedUserAccountSuspended'] ?? { kind: 'PERMISSION' },
};

/**
 * Vídeo que o YouTube recusou DEPOIS do envio (`status.uploadStatus` = `failed`, `rejected` ou `deleted`, com
 * `failureReason` / `rejectionReason`, §4.2). `ProviderError.code` sai como "<uploadStatus>" ou
 * "<uploadStatus>/<motivo>".
 */
export function classifyYouTubeUploadStatus(
  uploadStatus: 'failed' | 'rejected' | 'deleted',
  reason: string | null,
): ProviderError {
  const table =
    uploadStatus === 'failed' ? UPLOAD_FAILURES : uploadStatus === 'rejected' ? UPLOAD_REJECTIONS : {};
  const fallback: ErrorRule =
    uploadStatus === 'deleted'
      ? content((label) => `O vídeo foi excluído do ${label} antes de a publicação terminar.`)
      : uploadStatus === 'failed'
        ? content((label) => `O ${label} não conseguiu processar o vídeo enviado.`)
        : content((label) => `O ${label} rejeitou o vídeo enviado.`);
  return buildProviderError((reason ? table[reason] : undefined) ?? fallback, {
    network: YOUTUBE,
    httpStatus: 200,
    code: reason ? `${uploadStatus}/${reason}` : uploadStatus,
    networkMessage: null,
    traceId: null,
  });
}
