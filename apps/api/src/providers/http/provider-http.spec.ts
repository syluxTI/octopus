import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, providerRejection, quietProviderLogs } from '../testing/fake-fetch.js';
import { parseJsonSafe, readNumber, readString, redactSecrets } from './json.js';
import { type FetchLike, PROVIDER_HTTP_MAX_RESPONSE_BYTES, ProviderHttpClient } from './provider-http.js';

const SECRET_TOKEN = 'EAAG-token-super-secreto-1234567890';

quietProviderLogs();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ProviderHttpClient', () => {
  it('monta query, cabeçalhos e corpo de formulário', async () => {
    const { http, calls } = fakeFetch([{ json: { ok: true } }]);
    const response = await http.request({
      network: 'TIKTOK',
      method: 'POST',
      url: 'https://open.tiktokapis.com/v2/oauth/token/?fixo=1',
      query: { a: 'b c', vazio: undefined, nulo: null, n: 2 },
      form: { client_secret: 's3', code: 'c/1', ausente: undefined },
      bearerToken: SECRET_TOKEN,
    });

    expect(response).toMatchObject({ status: 200, ok: true, body: { ok: true } });
    const call = calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url.origin + call.url.pathname).toBe('https://open.tiktokapis.com/v2/oauth/token/');
    expect(Object.fromEntries(call.url.searchParams)).toEqual({ fixo: '1', a: 'b c', n: '2' });
    expect(call.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(call.headers.get('authorization')).toBe(`Bearer ${SECRET_TOKEN}`);
    expect(call.headers.get('accept')).toBe('application/json');
    expect(Object.fromEntries(call.form)).toEqual({ client_secret: 's3', code: 'c/1' });
  });

  it('envia corpo JSON e GET sem corpo', async () => {
    const { http, calls } = fakeFetch([{ json: {} }, { json: {} }]);
    await http.request({ network: 'TIKTOK', method: 'POST', url: 'https://api.teste/x', json: { a: 1 } });
    await http.request({ network: 'TIKTOK', url: 'https://api.teste/y' });

    expect(calls[0]!.headers.get('content-type')).toBe('application/json; charset=UTF-8');
    expect(calls[0]!.body).toBe('{"a":1}');
    expect(calls[1]!.method).toBe('GET');
    expect(calls[1]!.body).toBeNull();
  });

  it('não lança por status de erro e lê o corpo com segurança', async () => {
    const { http } = fakeFetch([
      { status: 400, json: { error: { code: 190 } } },
      { status: 502, text: '<html>Bad Gateway</html>' },
      { status: 200, text: '' },
    ]);
    const failed = await http.request({ network: 'FACEBOOK', url: 'https://graph.facebook.com/v27.0/me' });
    expect(failed).toMatchObject({ status: 400, ok: false, body: { error: { code: 190 } } });

    const html = await http.request({ network: 'FACEBOOK', url: 'https://graph.facebook.com/v27.0/me' });
    expect(html).toMatchObject({ status: 502, ok: false, body: null, text: '<html>Bad Gateway</html>' });

    const empty = await http.request({ network: 'FACEBOOK', url: 'https://graph.facebook.com/v27.0/me' });
    expect(empty).toMatchObject({ status: 200, body: null, text: '' });
  });

  it('corta respostas grandes demais em vez de carregar tudo', async () => {
    const huge = `{"a":"${'x'.repeat(PROVIDER_HTTP_MAX_RESPONSE_BYTES + 10)}"}`;
    const { http } = fakeFetch([{ text: huge }]);
    const response = await http.request({ network: 'YOUTUBE', url: 'https://www.googleapis.com/x' });
    expect(response.body).toBeNull();
    expect(response.text.length).toBe(PROVIDER_HTTP_MAX_RESPONSE_BYTES);
  });

  it('falha de rede vira TRANSIENT, sem URL nem segredos na mensagem e na causa', async () => {
    const networkFailure = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const { http } = fakeFetch([networkFailure]);
    const error = await providerRejection(
      http.request({
        network: 'INSTAGRAM',
        url: 'https://graph.instagram.com/access_token',
        query: { access_token: SECRET_TOKEN, client_secret: 'segredo-do-app' },
      }),
    );

    expect(error.kind).toBe('TRANSIENT');
    expect(error.code).toBe('network_error');
    expect(error.message).toBe('Não foi possível falar com o Instagram agora. Tente de novo em instantes.');
    expect(error.cause).toEqual({
      network: 'INSTAGRAM',
      target: 'GET graph.instagram.com/access_token',
      reason: 'ECONNREFUSED',
    });
    expect(JSON.stringify([error.message, error.cause])).not.toContain(SECRET_TOKEN);
  });

  it('tempo esgotado vira TRANSIENT', async () => {
    const hanging: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('abortado'));
        });
      });
    const http = new ProviderHttpClient(hanging);
    const error = await providerRejection(
      http.request({ network: 'YOUTUBE', url: 'https://oauth2.googleapis.com/token', timeoutMs: 20 }),
    );

    expect(error.kind).toBe('TRANSIENT');
    expect(error.code).toBe('request_timeout');
    expect(error.message).toBe('O YouTube demorou demais para responder. Tente de novo em instantes.');
  });

  it('cancelamento por quem chamou vira TRANSIENT com código próprio', async () => {
    const controller = new AbortController();
    const hanging: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('abortado'));
        });
      });
    const http = new ProviderHttpClient(hanging);
    const pending = providerRejection(
      http.request({ network: 'TIKTOK', url: 'https://api.teste/x', signal: controller.signal }),
    );
    controller.abort();
    const error = await pending;
    expect(error.kind).toBe('TRANSIENT');
    expect(error.code).toBe('request_aborted');
  });

  it('nunca registra em log a query string, os cabeçalhos ou o corpo', async () => {
    const logged: string[] = [];
    for (const level of ['debug', 'log', 'warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const { http } = fakeFetch([{ json: { access_token: SECRET_TOKEN } }, new TypeError('fetch failed')]);
    const request = {
      network: 'FACEBOOK' as const,
      url: 'https://graph.facebook.com/v27.0/oauth/access_token',
      query: { client_secret: 'segredo-do-app', code: 'codigo-de-autorizacao', access_token: SECRET_TOKEN },
      form: { refresh_token: 'refresh-secreto' },
      bearerToken: SECRET_TOKEN,
    };
    await http.request(request);
    await http.request(request).catch(() => undefined);

    const output = logged.join('\n');
    expect(output).toContain('graph.facebook.com/v27.0/oauth/access_token');
    for (const secret of [SECRET_TOKEN, 'segredo-do-app', 'codigo-de-autorizacao', 'refresh-secreto', '?']) {
      expect(output).not.toContain(secret);
    }
  });
});

describe('leitura segura de JSON', () => {
  it('aceita números como texto e textos como número', () => {
    expect(readString({ id: 123 }, 'id')).toBe('123');
    expect(readString({ id: '  ' }, 'id')).toBeNull();
    expect(readNumber({ n: '42' }, 'n')).toBe(42);
    expect(readNumber({ n: 'abc' }, 'n')).toBeNull();
    expect(readNumber(null, 'n')).toBeNull();
    expect(parseJsonSafe('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonSafe('<html>')).toBeNull();
  });

  it('mascara segredos informados e sequências com cara de token', () => {
    const text = `Invalid token ${SECRET_TOKEN} for app abcd-1234, see https://exemplo.com/caminho/bem/longo?x=1`;
    const redacted = redactSecrets(text, ['abcd-1234']);
    expect(redacted).toBe('Invalid token [oculto] for app [oculto], see [oculto]');
  });
});
