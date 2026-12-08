import { Logger } from '@nestjs/common';
import { type FetchLike, ProviderHttpClient } from '../http/provider-http.js';
import { ProviderError } from '../provider.types.js';

/**
 * `fetch` falso para os testes dos provedores (e dos adaptadores das Ondas 3 e 4): registra cada chamada e devolve
 * respostas prontas, na ordem. Nenhum teste fala com a internet.
 *
 *   const { http, calls } = fakeFetch([{ json: { access_token: 'abc' } }, { status: 400, json: { error: ... } }]);
 *   const provider = new TikTokOAuthProvider({ clientKey: 'k', clientSecret: 's', http });
 */
export interface RecordedCall {
  url: URL;
  method: string;
  headers: Headers;
  /** Corpo enviado, quando é texto. */
  body: string | null;
  /** Corpo interpretado como formulário (vazio quando não há corpo de texto). */
  form: URLSearchParams;
}

export interface FakeReply {
  status?: number;
  json?: unknown;
  /** Corpo bruto (tem prioridade sobre `json`). */
  text?: string;
  headers?: Record<string, string>;
}

export type FakeReplySource =
  Array<FakeReply | Error> | ((call: RecordedCall, index: number) => FakeReply | Error);

/**
 * Cala o logger padrão do Nest nos testes (mesma convenção de test/infra/support.ts): o cliente HTTP registra cada
 * chamada e cada falha simulada. Para ver os logs ao depurar: TEST_LOGS=1.
 */
export function quietProviderLogs(): void {
  if (!process.env['TEST_LOGS']) Logger.overrideLogger(false);
}

export function fakeFetch(replies: FakeReplySource = []): {
  fetch: FetchLike;
  http: ProviderHttpClient;
  calls: RecordedCall[];
} {
  quietProviderLogs();
  const calls: RecordedCall[] = [];
  const fetchFn: FetchLike = (input, init) => {
    const body = typeof init?.body === 'string' ? init.body : null;
    const call: RecordedCall = {
      url: new URL(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body,
      form: new URLSearchParams(body ?? ''),
    };
    const index = calls.push(call) - 1;
    const reply = typeof replies === 'function' ? replies(call, index) : replies[index];
    if (reply === undefined) {
      return Promise.reject(
        new Error(`chamada inesperada: ${call.method} ${call.url.host}${call.url.pathname}`),
      );
    }
    if (reply instanceof Error) return Promise.reject(reply);
    const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
    return Promise.resolve(new Response(text, { status: reply.status ?? 200, headers: reply.headers }));
  };
  return { fetch: fetchFn, http: new ProviderHttpClient(fetchFn), calls };
}

/** O `ProviderError` com que a promessa foi rejeitada (falha o teste se ela resolver ou rejeitar com outra coisa). */
export async function providerRejection(promise: Promise<unknown>): Promise<ProviderError> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ProviderError))
    throw new Error('esperava a promessa rejeitada com um ProviderError');
  return error;
}
