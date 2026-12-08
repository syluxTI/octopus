import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { configFixture } from './fixtures';

export const API = '/api/v1';

/** Corpo de erro do contrato (`ApiErrorBody`) para os handlers de teste. */
export function errorBody(statusCode: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { statusCode, code, message, ...extra };
}

/** Resposta de erro pronta: `apiError(409, 'EMAIL_IN_USE', '...')`. */
export function apiError(statusCode: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return HttpResponse.json(errorBody(statusCode, code, message, extra), { status: statusCode });
}

/** Handlers base: sem sessão (401) e configuração sem simulação. Cada teste sobrescreve com `server.use(...)`. */
export const baseHandlers = [
  http.get(`*${API}/auth/session`, () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')),
  http.get(`*${API}/config`, () => HttpResponse.json(configFixture())),
];

export const server = setupServer(...baseHandlers);
