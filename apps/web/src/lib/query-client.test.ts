import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { createQueryClient, shouldRetry } from './query-client';
import { queryKeys } from './query-keys';

const apiError = (status: number, code: ApiError['code']) => new ApiError({ status, code, message: 'x' });

describe('shouldRetry', () => {
  it('repete só falhas passageiras, no máximo duas vezes', () => {
    expect(shouldRetry(0, apiError(0, 'NETWORK_ERROR'))).toBe(true);
    expect(shouldRetry(1, apiError(503, 'SERVICE_UNAVAILABLE'))).toBe(true);
    expect(shouldRetry(2, apiError(503, 'SERVICE_UNAVAILABLE'))).toBe(false);
    expect(shouldRetry(0, apiError(404, 'NOT_FOUND'))).toBe(false);
    expect(shouldRetry(0, apiError(401, 'UNAUTHENTICATED'))).toBe(false);
    expect(shouldRetry(0, new Error('boom'))).toBe(false);
  });
});

describe('createQueryClient', () => {
  it('PASSWORD_CHANGE_REQUIRED em qualquer consulta manda reler a sessão', async () => {
    const client = createQueryClient();
    client.setQueryData(queryKeys.session(), { ok: true });
    await client
      .fetchQuery({
        queryKey: queryKeys.me.account(),
        queryFn: () => Promise.reject(apiError(403, 'PASSWORD_CHANGE_REQUIRED')),
        retry: false,
      })
      .catch(() => undefined);
    expect(client.getQueryState(queryKeys.session())?.isInvalidated).toBe(true);
  });

  it('outros erros não mexem na sessão', async () => {
    const client = createQueryClient();
    client.setQueryData(queryKeys.session(), { ok: true });
    await client
      .fetchQuery({ queryKey: queryKeys.me.account(), queryFn: () => Promise.reject(apiError(403, 'FORBIDDEN')), retry: false })
      .catch(() => undefined);
    expect(client.getQueryState(queryKeys.session())?.isInvalidated).toBe(false);
  });
});
