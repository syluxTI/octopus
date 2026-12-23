/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { ROLES, type Role } from '@octopus/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLoggedUser,
  createTestApp,
  describeRoute,
  listRoutes,
  type RegisteredRoute,
  type TestApp,
  type TestClient,
} from './helpers/index.js';

/**
 * COBERTURA DE PERFIS: percorre TODAS as rotas registradas no app (inclusive as dos módulos das próximas ondas) e
 * falha se alguma violar as regras de acesso. Nenhuma edição é necessária ao criar rotas autenticadas: o teste
 * as descobre sozinho.
 *
 * Rota pública nova (sem sessão)? É uma decisão de segurança: inclua-a em PUBLIC_ROUTE_ALLOWLIST, com o motivo.
 */
const PUBLIC_ROUTE_ALLOWLIST = new Set([
  'POST /api/v1/auth/login', // é o que cria a sessão
  'GET /api/v1/health', // sonda do orquestrador (não consulta dependências)
  'GET /api/v1/health/ready', // sonda de prontidão
  // Dados das páginas públicas de Privacidade/Termos/Exclusão (nome do sistema, quem opera, contato): nada sigiloso.
  'GET /api/v1/public/legal',
  // Retorno do login oficial das redes: quem chega é o navegador vindo da rede. A proteção é o `state` de uso
  // único, guardado por 10 minutos e preso à sessão que iniciou o login (contracts/connections.ts).
  'GET /api/v1/oauth/:network/callback',
  // Avisos do TikTok (servidor a servidor, sem navegador): a proteção é a assinatura `TikTok-Signature`
  // (HMAC-SHA256 do corpo bruto com o segredo do aplicativo); sem assinatura válida responde 401 e nada muda.
  'POST /api/v1/webhooks/tiktok',
]);

const UUID = '00000000-0000-7000-8000-000000000000';
const concretePath = (route: RegisteredRoute): string => route.path.replace(/:[A-Za-z]+/g, UUID);

describe('cobertura de perfis em todas as rotas', () => {
  let ctx: TestApp;
  let routes: RegisteredRoute[];
  const clients = new Map<Role, TestClient>();

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = listRoutes(ctx);
    for (const role of ROLES) clients.set(role, (await createLoggedUser(ctx, role)).client);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('descobre as rotas da base de acesso (o teste não é vazio)', () => {
    const found = new Set(routes.map(describeRoute));
    for (const expected of [
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/logout',
      'GET /api/v1/auth/session',
      'GET /api/v1/me',
      'PATCH /api/v1/me',
      'PUT /api/v1/me/photo',
      'DELETE /api/v1/me/photo',
      'POST /api/v1/me/password',
      'GET /api/v1/users/:id/photo',
      'GET /api/v1/workspaces',
      'POST /api/v1/workspaces',
      'PATCH /api/v1/workspaces/:id',
      'GET /api/v1/users',
      'POST /api/v1/users',
      'GET /api/v1/users/:id',
      'PATCH /api/v1/users/:id',
      'POST /api/v1/users/:id/block',
      'POST /api/v1/users/:id/unblock',
      'POST /api/v1/users/:id/password',
    ]) {
      expect(found, expected).toContain(expected);
    }
  });

  it('TODA rota declara @Public() ou @Roles(...)', () => {
    const missing = routes.filter((route) => !route.isPublic && route.roles.length === 0).map(describeRoute);
    expect(missing, `rotas sem @Public nem @Roles: ${missing.join(', ')}`).toEqual([]);
  });

  it('@Roles só aceita perfis válidos', () => {
    const invalid = routes
      .filter((route) => route.roles.some((role) => !(ROLES as readonly string[]).includes(role)))
      .map(describeRoute);
    expect(invalid).toEqual([]);
  });

  it('só as rotas da lista de permissão são públicas', () => {
    const unexpected = routes
      .filter((route) => route.isPublic && !PUBLIC_ROUTE_ALLOWLIST.has(describeRoute(route)))
      .map(describeRoute);
    expect(
      unexpected,
      `rotas públicas fora de PUBLIC_ROUTE_ALLOWLIST (test/rbac-coverage.int-spec.ts): ${unexpected.join(', ')}`,
    ).toEqual([]);
  });

  it('rota pública não declara @Roles (seria enganoso)', () => {
    expect(routes.filter((route) => route.isPublic && route.roles.length > 0).map(describeRoute)).toEqual([]);
  });

  it('as rotas de usuários e de áreas são só de ADMIN', () => {
    const adminOnly = routes.filter(
      (route) => /^\/api\/v1\/(users|workspaces)(\/|$)/.test(route.path) && !route.path.endsWith('/photo'),
    );
    expect(adminOnly.length).toBeGreaterThanOrEqual(10);
    for (const route of adminOnly) expect(route.roles, describeRoute(route)).toEqual(['ADMIN']);
  });

  it('toda rota com corpo de resposta passa por schema de saída (@ZodResponse); exceções: 204 e @RawResponse()', () => {
    const missing = routes
      .filter((route) => route.httpCode !== 204 && !route.rawResponse && !route.hasResponseSchema)
      .map(describeRoute);
    expect(missing, `rotas sem schema de saída: ${missing.join(', ')}`).toEqual([]);
  });

  it('@AllowPasswordChangeRequired fica só em sessão, logout e troca de senha', () => {
    const allowed = routes
      .filter((route) => route.allowPasswordChange)
      .map(describeRoute)
      .sort();
    expect(allowed).toEqual([
      'GET /api/v1/auth/session',
      'POST /api/v1/auth/logout',
      'POST /api/v1/me/password',
    ]);
  });

  it('não há rotas duplicadas', () => {
    const all = routes.map(describeRoute);
    expect(new Set(all).size).toBe(all.length);
  });

  it('rotas estáticas vêm antes das dinâmicas do mesmo recurso', () => {
    routes.forEach((route, index) => {
      if (route.path.includes(':')) return;
      const segments = route.path.split('/');
      const shadowing = routes.findIndex(
        (other, otherIndex) =>
          otherIndex < index &&
          other.method === route.method &&
          other.path.includes(':') &&
          other.path.split('/').length === segments.length &&
          other.path.split('/').every((segment, i) => segment.startsWith(':') || segment === segments[i]),
      );
      expect(shadowing, `${describeRoute(route)} é ofuscada por uma rota dinâmica registrada antes`).toBe(-1);
    });
  });

  it('varredura em execução: anônimo -> 401; perfil não autorizado -> 403; nunca 5xx', async () => {
    const failures: string[] = [];
    for (const route of routes.filter((candidate) => !candidate.isPublic)) {
      const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
      const url = concretePath(route);

      const anon = await request(ctx.server)[method](url);
      if (anon.status !== 401 || anon.body.code !== 'UNAUTHENTICATED') {
        failures.push(`${describeRoute(route)} anônimo -> ${anon.status} ${String(anon.body.code)}`);
      }
      for (const role of ROLES.filter((candidate) => !route.roles.includes(candidate))) {
        const response = await (clients.get(role) as TestClient)[method](url);
        if (response.status !== 403 || response.body.code !== 'FORBIDDEN') {
          failures.push(
            `${describeRoute(route)} como ${role} -> ${response.status} ${String(response.body.code)}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
