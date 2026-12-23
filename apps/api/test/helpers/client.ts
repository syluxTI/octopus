/**
 * CLIENTE HTTP DE TESTE — supertest com cookie de sessão e X-CSRF-Token automáticos.
 *
 *   const admin = await loginAs(ctx, { email, password });      // login real pela API
 *   await admin.get('/users').expect(200);                       // caminhos relativos ganham /api/v1
 *   await admin.post('/workspaces').send({ name: 'Cliente X' }).expect(201);
 *   await admin.inWorkspace(otherId).get('/blocks');             // ADMIN operando em outra área (WORKSPACE_HEADER)
 *   await anonymous(ctx).get('/health').expect(200);             // sem cookie
 *
 * Cada método devolve o `Test` do supertest (encadeie `.send()`, `.attach()`, `.set()`, `.expect()`).
 * Para omitir o CSRF de propósito use `client.agent` (o agente bruto, que só carrega o cookie).
 */
import { CSRF_HEADER, type SessionResponse, WORKSPACE_HEADER } from '@octopus/shared';
import request from 'supertest';
import type { TestApp } from './app.js';

type Agent = ReturnType<typeof request.agent>;
type Req = ReturnType<Agent['get']>;

export interface HttpVerbs {
  get(url: string): Req;
  post(url: string): Req;
  put(url: string): Req;
  patch(url: string): Req;
  delete(url: string): Req;
}

export interface TestClient extends HttpVerbs {
  /** Resposta do login (usuário, área ativa, token CSRF). */
  session: SessionResponse;
  csrfToken: string;
  /** Agente bruto do supertest: mantém o cookie, mas NÃO envia o CSRF. */
  agent: Agent;
  /** Mesmo cliente, enviando o cabeçalho de área de trabalho (só tem efeito para ADMIN). */
  inWorkspace(workspaceId: string): HttpVerbs;
}

export interface Credentials {
  email: string;
  password: string;
}

export const API = '/api/v1';

const url = (path: string): string => (path.startsWith('/api/') ? path : `${API}${path}`);

/** Faz login pela API real e devolve o cliente autenticado. Lança erro se o login não devolver 200. */
export async function loginAs(ctx: TestApp, credentials: Credentials): Promise<TestClient> {
  const agent = request.agent(ctx.server);
  const response = await agent.post(`${API}/auth/login`).send(credentials);
  if (response.status !== 200) {
    throw new Error(`loginAs falhou: HTTP ${response.status} ${JSON.stringify(response.body)}`);
  }
  const session = response.body as SessionResponse;
  const verbs = (decorate: (req: Req) => Req): HttpVerbs => {
    const unsafe = (req: Req): Req => decorate(req.set(CSRF_HEADER, session.csrfToken));
    return {
      get: (path) => decorate(agent.get(url(path))),
      post: (path) => unsafe(agent.post(url(path))),
      put: (path) => unsafe(agent.put(url(path))),
      patch: (path) => unsafe(agent.patch(url(path))),
      delete: (path) => unsafe(agent.delete(url(path))),
    };
  };
  return {
    session,
    csrfToken: session.csrfToken,
    agent,
    ...verbs((req) => req),
    inWorkspace: (workspaceId) => verbs((req) => req.set(WORKSPACE_HEADER, workspaceId)),
  };
}

/** Requisições anônimas (sem cookie) ao app de teste. Caminhos relativos ganham o prefixo /api/v1. */
export function anonymous(ctx: TestApp): HttpVerbs {
  return {
    get: (path) => request(ctx.server).get(url(path)),
    post: (path) => request(ctx.server).post(url(path)),
    put: (path) => request(ctx.server).put(url(path)),
    patch: (path) => request(ctx.server).patch(url(path)),
    delete: (path) => request(ctx.server).delete(url(path)),
  };
}
