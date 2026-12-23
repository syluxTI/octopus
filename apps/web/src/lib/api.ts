import {
  apiErrorBodySchema,
  CSRF_HEADER,
  WORKSPACE_HEADER,
  type ApiErrorBody,
  type ErrorCode,
} from '@octopus/shared';
import type { ZodType } from 'zod';
import { getSelectedWorkspaceId } from './workspace';

export const API_PREFIX = '/api/v1';

/**
 * Evento global disparado em `window` quando uma rota autenticada responde 401: a raiz do app limpa a sessão
 * e leva ao login preservando o destino (app/RootLayout.tsx).
 */
export const UNAUTHORIZED_EVENT = 'octopus:unauthorized';

export const GENERIC_ERROR_MESSAGE = 'Algo deu errado. Tente de novo em instantes.';
export const NETWORK_ERROR_MESSAGE = 'Não foi possível falar com o servidor. Confira sua conexão.';

/** Códigos do contrato + dois do cliente: sem resposta do servidor e resposta fora do formato. */
export type ApiErrorCode = ErrorCode | 'NETWORK_ERROR' | 'UNKNOWN_ERROR';

/**
 * Erro de qualquer chamada à API, a partir do corpo de erro do contrato (`ApiErrorBody`).
 * A tela decide o que fazer pelo `code`; `message` já vem em pt-BR, pronta para exibir.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  /** Erros por campo (VALIDATION_ERROR): `path` com pontos + mensagem. */
  readonly details: NonNullable<ApiErrorBody['details']>;
  /** Segundos até poder tentar de novo (ACCOUNT_LOCKED, RATE_LIMITED). */
  readonly retryAfterSeconds: number | undefined;
  readonly meta: ApiErrorBody['meta'];
  readonly requestId: string | undefined;

  constructor(init: {
    status: number;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorBody['details'];
    retryAfterSeconds?: number | undefined;
    meta?: ApiErrorBody['meta'];
    requestId?: string | undefined;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? [];
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.meta = init.meta;
    this.requestId = init.requestId;
  }

  /** Falha de rede (sem resposta do servidor). */
  get isNetwork(): boolean {
    return this.code === 'NETWORK_ERROR';
  }

  /** Mensagem do erro de um campo (`path` do contrato), se houver. */
  fieldMessage(path: string): string | undefined {
    return this.details.find((detail) => detail.path === path)?.message;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Mensagem para exibir a partir de qualquer erro (ApiError ou inesperado). */
export function errorMessage(error: unknown): string {
  return isApiError(error) ? error.message : GENERIC_ERROR_MESSAGE;
}

// ── CSRF: só em memória (nunca em storage); vem de GET /auth/session e do login ─
let csrfToken: string | null = null;
/** Conta as trocas de sessão (entrar, sair, expirar): diz de qual sessão partiu cada requisição. */
let sessionEpoch = 0;
export function setCsrfToken(token: string | null): void {
  if (token !== csrfToken) sessionEpoch += 1;
  csrfToken = token;
}
export function getCsrfToken(): string | null {
  return csrfToken;
}

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number | boolean)[];
export type QueryParams = Record<string, QueryValue>;
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequestOptions<T> {
  method?: HttpMethod;
  /** Corpo JSON. */
  body?: unknown;
  query?: QueryParams;
  /** Schema Zod do contrato: valida a resposta de sucesso. */
  schema?: ZodType<T>;
  signal?: AbortSignal | undefined;
  /**
   * O que fazer num 401: 'redirect' (padrão) avisa a raiz do app, que limpa a sessão e leva ao login;
   * 'throw' só lança o ApiError (login e leitura da sessão tratam sozinhos).
   */
  onUnauthorized?: 'redirect' | 'throw';
  /**
   * false = não envia o cabeçalho de área de trabalho mesmo com uma área escolhida; um id = envia ESSA área, e não
   * a escolhida agora (ex.: apagar no servidor o envio de um rascunho da área anterior).
   */
  workspace?: boolean | string;
}

/** Monta `/api/v1` + caminho + query string (ignora valores vazios; listas viram chaves repetidas). */
export function buildUrl(path: string, query?: QueryParams): string {
  const url = `${API_PREFIX}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value as readonly (string | number | boolean)[]) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const search = params.toString();
  return search ? `${url}?${search}` : url;
}

const SAFE_METHODS = new Set<HttpMethod>(['GET']);

async function readError(response: Response): Promise<ApiError> {
  let parsed: ApiErrorBody | null;
  try {
    const result = apiErrorBodySchema.safeParse(await response.json());
    parsed = result.success ? result.data : null;
  } catch {
    parsed = null;
  }
  const retryHeader = Number(response.headers.get('retry-after'));
  return new ApiError({
    status: response.status,
    code: parsed?.code ?? 'UNKNOWN_ERROR',
    message: parsed?.message ?? GENERIC_ERROR_MESSAGE,
    details: parsed?.details,
    retryAfterSeconds:
      parsed?.retryAfterSeconds ?? (Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : undefined),
    meta: parsed?.meta,
    requestId: parsed?.requestId,
  });
}

async function request<T>(path: string, init: RequestInit, method: HttpMethod, opts: ApiRequestOptions<T>): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  // CSRF em todo método que altera (POST, PUT, PATCH, DELETE).
  if (!SAFE_METHODS.has(method) && csrfToken) headers.set(CSRF_HEADER, csrfToken);
  // ADMIN operando em outra área de trabalho.
  const workspaceId =
    opts.workspace === false ? null : typeof opts.workspace === 'string' ? opts.workspace : getSelectedWorkspaceId();
  if (workspaceId) headers.set(WORKSPACE_HEADER, workspaceId);
  const epoch = sessionEpoch;

  let response: Response;
  try {
    response = await fetch(buildUrl(path, opts.query), {
      ...init,
      method,
      headers,
      credentials: 'include',
      signal: opts.signal ?? null,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE });
  }

  if (!response.ok) {
    const error = await readError(response);
    // O 401 de uma requisição que partiu de OUTRA sessão (a pessoa saiu, outra entrou neste navegador) não derruba
    // a sessão de agora.
    if (response.status === 401 && opts.onUnauthorized !== 'throw' && epoch === sessionEpoch) {
      window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { path } }));
    }
    throw error;
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError({ status: response.status, code: 'UNKNOWN_ERROR', message: GENERIC_ERROR_MESSAGE });
  }
  if (opts.schema) {
    const result = opts.schema.safeParse(data);
    if (!result.success) {
      // Gravação que a API confirmou (2xx) nunca vira "não salvou": devolve o corpo como veio. Só leitura falha.
      if (!SAFE_METHODS.has(method)) return data as T;
      throw new ApiError({ status: response.status, code: 'UNKNOWN_ERROR', message: GENERIC_ERROR_MESSAGE });
    }
    return result.data;
  }
  return data as T;
}

/**
 * Chamada JSON à API (`/api/v1` + path). Envia o cookie de sessão, o CSRF nos métodos que alteram e a área de
 * trabalho escolhida pelo ADMIN. Erros viram `ApiError`.
 */
export function apiFetch<T = unknown>(path: string, opts: ApiRequestOptions<T> = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const init: RequestInit = {};
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  return request<T>(path, init, method, opts);
}

/**
 * Envio de arquivo: multipart (`FormData`; o navegador define o Content-Type com o boundary) ou corpo binário
 * (`Blob`; vai com o tipo do próprio Blob — as partes de vídeo usam application/octet-stream).
 * POST por padrão; PUT em /me/photo e nas partes de vídeo.
 */
export function apiUpload<T = unknown>(
  path: string,
  body: FormData | Blob,
  opts: Omit<ApiRequestOptions<T>, 'body' | 'method'> & { method?: 'POST' | 'PUT' } = {},
): Promise<T> {
  const { method = 'POST', ...rest } = opts;
  return request<T>(path, { body }, method, rest);
}
