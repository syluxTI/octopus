import { type ErrorKind, NETWORK_LABELS, type Network } from '@octopus/shared';
import { ProviderError } from '../provider.types.js';

/**
 * Base comum dos classificadores de erro das redes (`meta.errors.ts`, `tiktok.errors.ts`, `youtube.errors.ts`).
 *
 * Todo `ProviderError` criado aqui tem:
 *   - `message` em pt-BR, pronta para o usuário final, SEM o texto original da rede (que pode ecoar parâmetros);
 *   - `code` com o código/subcódigo da rede; `httpStatus`; `retryAfterSeconds` quando há prazo;
 *   - `cause` = `ProviderErrorDetail`: dados de diagnóstico já sem segredos (é o que o worker registra quando o
 *     tipo é UNKNOWN).
 */
export interface ProviderErrorDetail {
  network: Network;
  httpStatus: number;
  /** Código da rede, como em `ProviderError.code`. */
  code: string | null;
  /** Mensagem original da rede com segredos mascarados (`redactSecrets`). Só diagnóstico: não exibir. */
  networkMessage: string | null;
  /** Identificador de rastreio da rede (fbtrace_id, log_id), para suporte. */
  traceId: string | null;
}

/** Regra de uma tabela de classificação. `message` recebe o rótulo da rede ("Instagram"). */
export interface ErrorRule {
  kind: ErrorKind;
  message?: (label: string) => string;
  /** Espera recomendada pela documentação da rede quando ela não informa o prazo na resposta. */
  retryAfterSeconds?: number;
}

export const ONE_DAY_SECONDS = 24 * 60 * 60;

/** Mensagens padrão por tipo de erro. */
export const DEFAULT_ERROR_MESSAGES: Record<ErrorKind, (label: string, code: string | null) => string> = {
  AUTH: (label) => `A conexão com o ${label} expirou ou foi revogada. Conecte a conta novamente.`,
  RATE_LIMIT: (label) => `O ${label} limitou as requisições por enquanto. Tente de novo mais tarde.`,
  TRANSIENT: (label) => `O ${label} está instável no momento. Tente de novo em instantes.`,
  PERMISSION: (label) =>
    `Falta permissão para esta ação no ${label}. Reconecte a conta e aceite todas as permissões pedidas.`,
  CONTENT: (label) => `O ${label} recusou o conteúdo enviado.`,
  UNKNOWN: (label, code) => `O ${label} devolveu um erro inesperado${code ? ` (código ${code})` : ''}.`,
};

export function buildProviderError(
  rule: ErrorRule,
  detail: ProviderErrorDetail,
  retryAfterSeconds?: number,
): ProviderError {
  const label = NETWORK_LABELS[detail.network];
  const message = rule.message ? rule.message(label) : DEFAULT_ERROR_MESSAGES[rule.kind](label, detail.code);
  const wait = retryAfterSeconds ?? rule.retryAfterSeconds;
  return new ProviderError(rule.kind, message, {
    code: detail.code ?? undefined,
    httpStatus: detail.httpStatus,
    retryAfterSeconds: rule.kind === 'RATE_LIMIT' ? wait : undefined,
    cause: detail,
  });
}

/** Resposta em formato que o Octopus não reconhece (corpo vazio, não-JSON ou sem um campo obrigatório). */
export function unexpectedResponseError(network: Network, httpStatus = 200): ProviderError {
  return buildProviderError(
    httpStatus >= 500
      ? { kind: 'TRANSIENT' }
      : {
          kind: 'UNKNOWN',
          message: (label) => `O ${label} devolveu uma resposta que o Octopus não reconheceu. Tente de novo.`,
        },
    { network, httpStatus, code: 'unexpected_response', networkMessage: null, traceId: null },
  );
}

/** Cabeçalho HTTP padrão `Retry-After` (segundos ou data), em segundos a partir de `now`. */
export function retryAfterFromHeaders(headers: Headers, now: Date = new Date()): number | undefined {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return seconds > 0 ? seconds : undefined;
  }
  const date = Date.parse(raw);
  if (Number.isNaN(date)) return undefined;
  const seconds = Math.ceil((date - now.getTime()) / 1000);
  return seconds > 0 ? seconds : undefined;
}

/**
 * Regra de último recurso, pelo status HTTP, para erros cujo código a tabela da rede não conhece.
 * `trustStatus=false` (Meta): só 5xx e 429 contam, porque os erros da Graph API vêm quase todos com HTTP 400.
 */
export function ruleFromHttpStatus(status: number, trustStatus: boolean): ErrorRule {
  if (status >= 500) return { kind: 'TRANSIENT' };
  if (status === 429) return { kind: 'RATE_LIMIT' };
  if (trustStatus && status === 401) return { kind: 'AUTH' };
  return { kind: 'UNKNOWN' };
}
