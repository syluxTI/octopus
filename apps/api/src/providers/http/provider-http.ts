import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { NETWORK_LABELS, type Network } from '@octopus/shared';
import { ProviderError } from '../provider.types.js';
import { parseJsonSafe } from './json.js';

/**
 * CLIENTE HTTP DAS REDES — a única porta de saída para Instagram, Facebook, TikTok e YouTube.
 *
 *  - Roda sobre o `fetch` global; a função é injetável (`PROVIDER_FETCH`) e os testes passam uma falsa.
 *  - Tempo limite em toda chamada (inclui a leitura do corpo).
 *  - Corpo JSON (`json`), formulário (`form`) ou bytes (`body`, para as partes de vídeo da Onda 3: `Uint8Array`
 *    ou `ReadableStream`; com fluxo, informe o `content-length` em `headers`).
 *  - NÃO lança por causa do status HTTP: devolve a resposta e quem chamou classifica com as funções de
 *    `providers/errors/*`. Só falha de rede, tempo esgotado e cancelamento viram `ProviderError('TRANSIENT')`.
 *  - A resposta é lida com limite de tamanho e o JSON é interpretado sem lançar (`body` fica null se não for JSON).
 *  - SEGREDOS: o log (nível debug) traz apenas método, host, caminho, status e duração — nunca a query string,
 *    os cabeçalhos ou o corpo, que é onde ficam tokens, `code` e `client_secret`. As mensagens de erro também não
 *    carregam a URL.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Token de injeção da função `fetch` usada pelo cliente (troque nos testes de outros módulos). */
export const PROVIDER_FETCH = Symbol('PROVIDER_FETCH');

export const PROVIDER_HTTP_TIMEOUT_MS = 20_000;
/** Respostas de API das redes são pequenas; acima disto o corpo é cortado (e deixa de ser lido como JSON). */
export const PROVIDER_HTTP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type ProviderHttpValue = string | number | boolean | null | undefined;
export type ProviderHttpBody = NonNullable<RequestInit['body']>;

export interface ProviderHttpRequest {
  /** Rede chamada: entra nas mensagens de erro e no log. */
  network: Network;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  url: string;
  /** Parâmetros acrescentados à URL (null/undefined são ignorados). */
  query?: Record<string, ProviderHttpValue>;
  headers?: Record<string, string>;
  /** Vira `Authorization: Bearer <token>`. */
  bearerToken?: string;
  /** Corpo JSON (`Content-Type: application/json; charset=UTF-8`). */
  json?: unknown;
  /** Corpo `application/x-www-form-urlencoded` (null/undefined são ignorados). */
  form?: Record<string, ProviderHttpValue>;
  /** Corpo bruto (bytes ou texto); o `Content-Type` vem em `headers`. */
  body?: ProviderHttpBody;
  timeoutMs?: number;
  /** Cancelamento por quem chamou (soma-se ao tempo limite). */
  signal?: AbortSignal;
}

export interface ProviderHttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Corpo já interpretado como JSON; null quando vazio, cortado ou não-JSON. */
  body: unknown;
  /** Corpo como texto (no máximo `PROVIDER_HTTP_MAX_RESPONSE_BYTES`). */
  text: string;
}

function toSearchParams(values: Record<string, ProviderHttpValue>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  return params;
}

async function readLimited(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated };
}

/** Motivo técnico de uma falha de transporte, sem URL nem dados da requisição. */
function transportReason(error: unknown): string {
  if (!(error instanceof Error)) return 'erro desconhecido';
  const cause: unknown = error.cause;
  const code =
    typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
      ? cause.code
      : null;
  return code ?? error.name;
}

@Injectable()
export class ProviderHttpClient {
  private readonly logger = new Logger('ProviderHttp');
  private readonly fetchFn: FetchLike;

  constructor(@Optional() @Inject(PROVIDER_FETCH) fetchFn?: FetchLike) {
    // Sem função injetada, resolve o `fetch` global a cada chamada (permite `vi.stubGlobal('fetch', ...)`).
    this.fetchFn = fetchFn ?? ((input, init) => fetch(input, init));
  }

  async request(request: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    const label = NETWORK_LABELS[request.network];
    const method = request.method ?? 'GET';
    const url = new URL(request.url);
    if (request.query) {
      for (const [key, value] of toSearchParams(request.query)) url.searchParams.set(key, value);
    }
    // Só método, host e caminho: a query string pode carregar token, código ou segredo.
    const target = `${method} ${url.host}${url.pathname}`;

    const headers = new Headers(request.headers);
    if (!headers.has('accept')) headers.set('accept', 'application/json');
    if (request.bearerToken) headers.set('authorization', `Bearer ${request.bearerToken}`);

    let body: ProviderHttpBody | undefined;
    if (request.json !== undefined) {
      body = JSON.stringify(request.json);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=UTF-8');
    } else if (request.form) {
      body = toSearchParams(request.form).toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    } else if (request.body !== undefined) {
      body = request.body;
    }

    const timeoutMs = request.timeoutMs ?? PROVIDER_HTTP_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
    const startedAt = Date.now();

    try {
      const init: RequestInit = { method, headers, body, signal };
      // Corpo em fluxo (envio de vídeo sem carregar o arquivo na memória): o `fetch` do Node exige `duplex`.
      // O tamanho vai no cabeçalho `content-length` informado por quem chama (sem ele o envio sai em "chunked").
      if (body instanceof ReadableStream) init.duplex = 'half';
      const response = await this.fetchFn(url.toString(), init);
      const { text, truncated } = await readLimited(response, PROVIDER_HTTP_MAX_RESPONSE_BYTES);
      this.logger.debug(`${target} -> ${response.status} em ${Date.now() - startedAt} ms`);
      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        body: truncated ? null : parseJsonSafe(text),
        text,
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      const cancelled = request.signal?.aborted === true;
      const timedOut = !cancelled && timeout.aborted;
      const reason = cancelled
        ? 'cancelada'
        : timedOut
          ? `sem resposta em ${timeoutMs} ms`
          : transportReason(error);
      this.logger.warn(`${target} falhou: ${reason}`);
      throw new ProviderError(
        'TRANSIENT',
        cancelled
          ? `A chamada ao ${label} foi cancelada antes de terminar.`
          : timedOut
            ? `O ${label} demorou demais para responder. Tente de novo em instantes.`
            : `Não foi possível falar com o ${label} agora. Tente de novo em instantes.`,
        {
          code: cancelled ? 'request_aborted' : timedOut ? 'request_timeout' : 'network_error',
          // Causa sem a URL e sem o erro original (que poderia carregar dados da requisição).
          cause: { network: request.network, target, reason },
        },
      );
    }
  }
}
