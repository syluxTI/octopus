import { CSRF_HEADER, WORKSPACE_HEADER } from '@octopus/shared';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiError, server } from '@/test/server';
import { WS_HOME, WS_OTHER } from '@/test/fixtures';
import {
  ApiError,
  apiFetch,
  apiUpload,
  buildUrl,
  errorMessage,
  GENERIC_ERROR_MESSAGE,
  NETWORK_ERROR_MESSAGE,
  setCsrfToken,
  UNAUTHORIZED_EVENT,
} from './api';
import { setSelectedWorkspaceId } from './workspace';

/** Captura os cabeçalhos da requisição recebida pelo servidor de teste. */
function capture(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, reply: () => Response = () => HttpResponse.json({ ok: true })) {
  const seen: { headers: Headers | null; body: unknown; url: string | null } = { headers: null, body: undefined, url: null };
  server.use(
    http[method](`*/api/v1${path}`, async ({ request }) => {
      seen.headers = request.headers;
      seen.url = request.url;
      if (request.headers.get('content-type')?.includes('application/json')) seen.body = await request.json();
      return reply();
    }),
  );
  return seen;
}

function listenUnauthorized() {
  const handler = vi.fn();
  window.addEventListener(UNAUTHORIZED_EVENT, handler);
  return { handler, stop: () => window.removeEventListener(UNAUTHORIZED_EVENT, handler) };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('a chamada deveria ter falhado');
}

afterEach(() => vi.restoreAllMocks());

describe('buildUrl', () => {
  it('prefixa /api/v1, ignora vazios e repete chaves de listas', () => {
    expect(buildUrl('/users')).toBe('/api/v1/users');
    expect(buildUrl('users', { page: 2, search: '', role: undefined, status: null, tag: ['a', 'b'], on: false })).toBe(
      '/api/v1/users?page=2&tag=a&tag=b&on=false',
    );
  });
});

describe('apiFetch — cabeçalhos', () => {
  it('envia cookies e não manda CSRF em GET', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const seen = capture('get', '/me');
    setCsrfToken('tok');
    await apiFetch('/me');
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ credentials: 'include', method: 'GET' });
    expect(seen.headers?.get(CSRF_HEADER)).toBeNull();
    expect(seen.headers?.get('accept')).toBe('application/json');
  });

  it.each(['post', 'put', 'patch', 'delete'] as const)('manda o CSRF em %s', async (method) => {
    const seen = capture(method, '/coisa');
    setCsrfToken('tok-123');
    await apiFetch('/coisa', { method: method.toUpperCase() as 'POST', body: { a: 1 } });
    expect(seen.headers?.get(CSRF_HEADER)).toBe('tok-123');
    expect(seen.headers?.get('content-type')).toContain('application/json');
    expect(seen.body).toEqual({ a: 1 });
  });

  it('não inventa CSRF quando ainda não há token', async () => {
    const seen = capture('post', '/auth/login');
    await apiFetch('/auth/login', { method: 'POST', body: {} });
    expect(seen.headers?.has(CSRF_HEADER)).toBe(false);
  });

  it('manda a área de trabalho escolhida pelo ADMIN e respeita workspace: false', async () => {
    const seen = capture('get', '/blocks');
    await apiFetch('/blocks');
    expect(seen.headers?.has(WORKSPACE_HEADER)).toBe(false);

    setSelectedWorkspaceId(WS_OTHER.id);
    await apiFetch('/blocks');
    expect(seen.headers?.get(WORKSPACE_HEADER)).toBe(WS_OTHER.id);

    await apiFetch('/blocks', { workspace: false });
    expect(seen.headers?.has(WORKSPACE_HEADER)).toBe(false);

    setSelectedWorkspaceId(null);
    await apiFetch('/blocks');
    expect(seen.headers?.has(WORKSPACE_HEADER)).toBe(false);
  });

  it('com workspace: <id> manda ESSA área, qualquer que seja a escolhida agora', async () => {
    const seen = capture('delete', '/media/uploads/abc');
    await apiFetch('/media/uploads/abc', { method: 'DELETE', workspace: WS_OTHER.id });
    expect(seen.headers?.get(WORKSPACE_HEADER)).toBe(WS_OTHER.id);

    setSelectedWorkspaceId(WS_OTHER.id);
    await apiFetch('/media/uploads/abc', { method: 'DELETE', workspace: WS_HOME.id });
    expect(seen.headers?.get(WORKSPACE_HEADER)).toBe(WS_HOME.id);
  });

  it('monta a query string', async () => {
    const seen = capture('get', '/users');
    await apiFetch('/users', { query: { page: 3, search: 'ana', role: undefined } });
    expect(new URL(seen.url!).search).toBe('?page=3&search=ana');
  });
});

describe('apiFetch — respostas', () => {
  it('devolve undefined em 204 e em corpo vazio', async () => {
    server.use(
      http.post('*/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
      http.get('*/api/v1/vazio', () => new HttpResponse('', { status: 200 })),
    );
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
    await expect(apiFetch('/vazio')).resolves.toBeUndefined();
  });

  it('valida a leitura pelo schema do contrato', async () => {
    server.use(http.get('*/api/v1/coisa', () => HttpResponse.json({ id: 7 })));
    await expect(apiFetch('/coisa', { schema: z.object({ id: z.number() }) })).resolves.toEqual({ id: 7 });
    const error = await failure(apiFetch('/coisa', { schema: z.object({ id: z.string() }) }));
    expect(error.code).toBe('UNKNOWN_ERROR');
    expect(error.message).toBe(GENERIC_ERROR_MESSAGE);
  });

  it('gravação confirmada pela API nunca vira erro por causa do formato da resposta', async () => {
    server.use(http.post('*/api/v1/coisa', () => HttpResponse.json({ id: 7 })));
    await expect(apiFetch('/coisa', { method: 'POST', schema: z.object({ id: z.string() }) })).resolves.toEqual({ id: 7 });
  });

  it('resposta 200 que não é JSON vira UNKNOWN_ERROR', async () => {
    server.use(http.get('*/api/v1/html', () => new HttpResponse('<html>', { status: 200 })));
    expect((await failure(apiFetch('/html'))).code).toBe('UNKNOWN_ERROR');
  });
});

describe('apiFetch — erros', () => {
  it('transforma o corpo de erro do contrato em ApiError', async () => {
    server.use(
      http.post('*/api/v1/users', () =>
        apiError(422, 'VALIDATION_ERROR', 'Confira os campos.', {
          details: [{ path: 'email', message: 'E-mail inválido' }],
          meta: { limit: 5 },
          requestId: 'req-1',
        }),
      ),
    );
    const error = await failure(apiFetch('/users', { method: 'POST', body: {} }));
    expect(error).toMatchObject({ status: 422, code: 'VALIDATION_ERROR', message: 'Confira os campos.', requestId: 'req-1' });
    expect(error.details).toEqual([{ path: 'email', message: 'E-mail inválido' }]);
    expect(error.meta).toEqual({ limit: 5 });
    expect(error.fieldMessage('email')).toBe('E-mail inválido');
    expect(error.fieldMessage('name')).toBeUndefined();
    expect(error.isNetwork).toBe(false);
    expect(errorMessage(error)).toBe('Confira os campos.');
  });

  it('lê retryAfterSeconds do corpo e, na falta, do cabeçalho Retry-After', async () => {
    server.use(
      http.post('*/api/v1/auth/login', () => apiError(429, 'ACCOUNT_LOCKED', 'Aguarde.', { retryAfterSeconds: 300 })),
      http.get('*/api/v1/limitado', () =>
        HttpResponse.json({ statusCode: 429, code: 'RATE_LIMITED', message: 'Devagar.' }, { status: 429, headers: { 'Retry-After': '42' } }),
      ),
    );
    expect((await failure(apiFetch('/auth/login', { method: 'POST', body: {} }))).retryAfterSeconds).toBe(300);
    expect((await failure(apiFetch('/limitado'))).retryAfterSeconds).toBe(42);
  });

  it('erro fora do formato do contrato vira UNKNOWN_ERROR com mensagem genérica', async () => {
    server.use(
      http.get('*/api/v1/quebrado', () => new HttpResponse('<html>502</html>', { status: 502 })),
      http.get('*/api/v1/estranho', () => HttpResponse.json({ erro: 'x' }, { status: 500 })),
    );
    for (const path of ['/quebrado', '/estranho']) {
      const error = await failure(apiFetch(path));
      expect(error.code).toBe('UNKNOWN_ERROR');
      expect(error.message).toBe(GENERIC_ERROR_MESSAGE);
      expect(error.details).toEqual([]);
    }
  });

  it('falha de rede vira NETWORK_ERROR', async () => {
    server.use(http.get('*/api/v1/fora', () => HttpResponse.error()));
    const error = await failure(apiFetch('/fora'));
    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR', message: NETWORK_ERROR_MESSAGE, isNetwork: true });
  });

  it('errorMessage usa o texto genérico para erros que não vieram da API', () => {
    expect(errorMessage(new Error('boom'))).toBe(GENERIC_ERROR_MESSAGE);
  });
});

describe('apiFetch — 401', () => {
  it('avisa a raiz do app (que leva ao login) e ainda lança o erro', async () => {
    server.use(http.get('*/api/v1/me', () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')));
    const { handler, stop } = listenUnauthorized();
    const error = await failure(apiFetch('/me'));
    stop();
    expect(error.code).toBe('UNAUTHENTICATED');
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0]?.[0] as CustomEvent<{ path: string }>).detail).toEqual({ path: '/me' });
  });

  it("com onUnauthorized: 'throw' só lança (login e leitura da sessão)", async () => {
    server.use(http.post('*/api/v1/auth/login', () => apiError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha incorretos.')));
    const { handler, stop } = listenUnauthorized();
    const error = await failure(apiFetch('/auth/login', { method: 'POST', body: {}, onUnauthorized: 'throw' }));
    stop();
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(handler).not.toHaveBeenCalled();
  });

  it('o 401 de uma requisição que partiu de outra sessão não avisa a raiz: a sessão de agora não cai', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.put('*/api/v1/media/uploads/abc/parts/1', async () => {
        await held;
        return apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.');
      }),
    );
    const { handler, stop } = listenUnauthorized();
    // Uma parte grande sai na sessão de uma pessoa...
    setCsrfToken('sessao-da-primeira-pessoa');
    const late = failure(apiUpload('/media/uploads/abc/parts/1', new Blob(['x']), { method: 'PUT' }));
    // ...ela sai, e outra entra no mesmo navegador antes de a resposta chegar.
    setCsrfToken(null);
    setCsrfToken('sessao-da-segunda-pessoa');
    release();
    expect((await late).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();

    // Na sessão de agora, o 401 continua avisando.
    server.use(http.get('*/api/v1/me', () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')));
    await failure(apiFetch('/me'));
    stop();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('403 não dispara o aviso de sessão encerrada', async () => {
    server.use(http.get('*/api/v1/users', () => apiError(403, 'FORBIDDEN', 'Sem permissão.')));
    const { handler, stop } = listenUnauthorized();
    await failure(apiFetch('/users'));
    stop();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('apiUpload', () => {
  it('envia multipart com CSRF, área de trabalho e o método pedido', async () => {
    const seen = capture('put', '/me/photo');
    setCsrfToken('tok');
    setSelectedWorkspaceId(WS_OTHER.id);
    const form = new FormData();
    form.append('file', new Blob(['png'], { type: 'image/png' }), 'foto.png');
    await apiUpload('/me/photo', form, { method: 'PUT' });
    expect(seen.headers?.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
    expect(seen.headers?.get(CSRF_HEADER)).toBe('tok');
    expect(seen.headers?.get(WORKSPACE_HEADER)).toBe(WS_OTHER.id);
  });

  it('usa POST por padrão', async () => {
    const seen = capture('post', '/media');
    await apiUpload('/media', new FormData());
    expect(seen.url).toContain('/api/v1/media');
  });
});
