import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  appConfigResponseSchema,
  healthResponseSchema,
  legalInfoResponseSchema,
  type RealtimeEvent,
  readinessResponseSchema,
  type Role,
} from '@octopus/shared';
import type { Request } from 'express';
import { ZodSerializerInterceptor } from 'nestjs-zod';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApp } from '../../src/app.setup.js';
import type { AuthContext } from '../../src/common/auth/auth.types.js';
import { IS_PUBLIC_KEY, RAW_RESPONSE_KEY, ROLES_KEY } from '../../src/common/decorators/index.js';
import { AppConfig, AppConfigModule } from '../../src/config/app-config.js';
import { AmqpService } from '../../src/infra/amqp/amqp.service.js';
import { InfraModule } from '../../src/infra/infra.module.js';
import { AppLoggerModule } from '../../src/infra/logger/logger.module.js';
import { PrismaModule } from '../../src/infra/prisma/prisma.module.js';
import { RealtimeBus } from '../../src/infra/realtime/realtime-bus.js';
import { RedisService } from '../../src/infra/redis/redis.service.js';
import { StreamService } from '../../src/modules/system/stream.service.js';
import { SystemController } from '../../src/modules/system/system.controller.js';
import { SystemModule } from '../../src/modules/system/system.module.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import {
  cleanupAmqp,
  cleanupRedis,
  DEAD_AMQP_URL,
  DEAD_REDIS_URL,
  type EnvOverrides,
  quietLogs,
  sleep,
  testConfig,
  uniquePrefix,
  until,
} from './support.js';

quietLogs();

const TEST_AUTH_HEADER = 'x-test-auth';

/**
 * Guarda de teste no lugar dos guardas reais (que pertencem a outro módulo): respeita @Public e @Roles e
 * preenche `request.auth` com o que vier no cabeçalho x-test-auth (JSON).
 */
@Injectable()
class TestAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers[TEST_AUTH_HEADER];
    if (typeof header !== 'string') throw new UnauthorizedException();
    const auth = JSON.parse(header) as AuthContext;
    auth.session.expiresAt = new Date(auth.session.expiresAt);
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
    if (!roles?.includes(auth.user.role)) throw new ForbiddenException();
    req.auth = auth;
    return true;
  }
}

function authFor(workspaceId: string, role: Role = 'CLIENT', expiresInMs = 3_600_000): AuthContext {
  return {
    user: {
      id: randomUUID(),
      role,
      name: 'Pessoa de Teste',
      email: 'pessoa@teste.local',
      workspaceId,
      mustChangePassword: false,
    },
    session: { id: randomUUID(), expiresAt: new Date(Date.now() + expiresInMs) },
    workspace: { id: workspaceId, name: 'Área de teste' },
  };
}

const authHeader = (auth: AuthContext): Record<string, string> => ({
  [TEST_AUTH_HEADER]: JSON.stringify(auth),
});

interface TestSystemApp {
  app: NestExpressApplication;
  port: number;
  close(): Promise<void>;
}

/** App só com os módulos desta entrega (mesma configuração HTTP de main.ts) e o guarda de teste. */
async function createSystemApp(database: TestDatabase, env: EnvOverrides): Promise<TestSystemApp> {
  const config = testConfig({ DATABASE_URL: database.url, PROCESS_ROLE: 'all', ...env });
  const moduleRef = await Test.createTestingModule({
    imports: [AppConfigModule, AppLoggerModule, PrismaModule, InfraModule, WorkerModule, SystemModule],
    providers: [
      { provide: APP_GUARD, useClass: TestAuthGuard },
      { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
    ],
  })
    .overrideProvider(AppConfig)
    .useValue(config)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(new ExpressAdapter());
  configureApp(app);
  const server: http.Server = await app.listen(0, '127.0.0.1');
  return { app, port: (server.address() as AddressInfo).port, close: () => app.close() };
}

/** Função da rota no protótipo do controlador (onde ficam os metadados dos decoradores), sem desvincular o método. */
function handlerOf(name: 'appConfig' | 'stream' | 'legal' | 'health'): object {
  return (SystemController.prototype as unknown as Record<string, object>)[name] as object;
}

interface OpenStream {
  status: number;
  headers: http.IncomingHttpHeaders;
  text(): string;
  /** Eventos SSE recebidos até agora (`event:` + `data:` já interpretado). */
  events(): { event: string; data: RealtimeEvent }[];
  closed(): boolean;
  destroy(): void;
}

/** Conexão SSE de verdade, para provar cabeçalhos, filtro e encerramento. */
function openStream(port: number, headers: Record<string, string>): Promise<OpenStream> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    let closed = false;
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/v1/stream',
        headers: { accept: 'text/event-stream', ...headers },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => chunks.push(chunk));
        res.on('close', () => (closed = true));
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text: () => chunks.join(''),
          events: () =>
            chunks
              .join('')
              .split('\n\n')
              .filter((block) => block.startsWith('event: '))
              .map((block) => {
                const [eventLine, dataLine] = block.split('\n') as [string, string];
                return {
                  event: eventLine.slice('event: '.length),
                  data: JSON.parse(dataLine.slice('data: '.length)) as RealtimeEvent,
                };
              }),
          closed: () => closed,
          destroy: () => req.destroy(),
        });
      },
    );
    req.on('error', reject);
  });
}

describe('SystemModule (app de teste com os módulos da infraestrutura)', () => {
  const REDIS_PREFIX = uniquePrefix('system');
  const AMQP_PREFIX = uniquePrefix('system');
  let database: TestDatabase;
  let ctx: TestSystemApp;

  beforeAll(async () => {
    database = await createTestDatabase();
    ctx = await createSystemApp(database, {
      REDIS_PREFIX,
      AMQP_PREFIX,
      APP_NAME: 'Octopus Teste',
      LEGAL_COMPANY_NAME: 'Sylux Testes Ltda',
      LEGAL_CONTACT_EMAIL: 'Privacidade@Teste.local',
      PROVIDERS_SIMULATION: 'false',
      META_APP_ID: 'app',
      META_APP_SECRET: 'segredo',
      GOOGLE_CLIENT_ID: 'cliente',
      GOOGLE_CLIENT_SECRET: 'segredo',
      MEDIA_MAX_BYTES: '52428800',
    });
  });
  afterAll(async () => {
    await ctx.close();
    await database.drop();
    await cleanupRedis(REDIS_PREFIX);
    await cleanupAmqp(AMQP_PREFIX);
  });

  const api = () => request(`http://127.0.0.1:${ctx.port}`);

  describe('saúde', () => {
    it('GET /health é público, não consulta dependências e segue o contrato', async () => {
      const response = await api().get('/api/v1/health').expect(200);
      expect(healthResponseSchema.parse(response.body)).toEqual(response.body);
      expect(response.body).toMatchObject({
        status: 'ok',
        role: 'all',
        version: expect.any(String) as string,
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('GET /health/ready é público e responde 200 com cada dependência no ar', async () => {
      // Com a suíte inteira em paralelo o RabbitMQ pode demorar mais que a espera da subida para declarar as filas.
      expect(await ctx.app.get(AmqpService).waitUntilReady(20_000)).toBe(true);
      expect(await ctx.app.get(RedisService).waitUntilReady(20_000)).toBe(true);
      const response = await api().get('/api/v1/health/ready').expect(200);
      expect(readinessResponseSchema.parse(response.body)).toEqual(response.body);
      expect(response.body).toEqual({
        status: 'ok',
        checks: { database: 'up', redis: 'up', rabbitmq: 'up' },
      });
    });
  });

  describe('GET /config', () => {
    it('exige sessão e perfil', async () => {
      await api().get('/api/v1/config').expect(401);
      const roles = Reflect.getMetadata(ROLES_KEY, handlerOf('appConfig')) as Role[];
      expect([...roles].sort()).toEqual(['ADMIN', 'CLIENT']);
    });

    it.each(['ADMIN', 'CLIENT'] as const)(
      'perfil %s recebe a configuração pública do servidor',
      async (role) => {
        const response = await api()
          .get('/api/v1/config')
          .set(authHeader(authFor(randomUUID(), role)))
          .expect(200);
        expect(appConfigResponseSchema.parse(response.body)).toEqual(response.body);
        expect(response.body).toEqual({
          appName: 'Octopus Teste',
          timezone: 'America/Sao_Paulo',
          networksConfigured: ['FACEBOOK', 'YOUTUBE'],
          simulation: false,
          aiEnabled: false,
          mediaMaxBytes: 52_428_800,
          // Banco vazio e sem teto configurado (STORAGE_QUOTA_BYTES=0).
          storage: { usedBytes: 0, quotaBytes: null },
        });
      },
    );

    it('a resposta não carrega segredos nem variáveis fora do contrato', async () => {
      const response = await api()
        .get('/api/v1/config')
        .set(authHeader(authFor(randomUUID())))
        .expect(200);
      expect(Object.keys(response.body as object).sort()).toEqual(
        [
          'aiEnabled',
          'appName',
          'mediaMaxBytes',
          'networksConfigured',
          'simulation',
          'storage',
          'timezone',
        ].sort(),
      );
      expect(JSON.stringify(response.body)).not.toContain('segredo');
    });
  });

  describe('GET /public/legal', () => {
    it('é pública (sem sessão), fica sob o limite de requisições e devolve só os dados legais', async () => {
      const handler = handlerOf('legal');
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      // Diferente das sondas de saúde, NÃO dispensa o limite de requisições (vale o de anônimo, por IP).
      expect(
        Reflect.getMetadataKeys(handler).filter((key) => String(key).startsWith('THROTTLER:SKIP')),
      ).toEqual([]);
      expect(
        Reflect.getMetadataKeys(handlerOf('health')).filter((key) =>
          String(key).startsWith('THROTTLER:SKIP'),
        ),
      ).not.toEqual([]);

      const response = await api().get('/api/v1/public/legal').expect(200);
      expect(legalInfoResponseSchema.parse(response.body)).toEqual(response.body);
      expect(response.body).toEqual({
        appName: 'Octopus Teste',
        companyName: 'Sylux Testes Ltda',
        contactEmail: 'privacidade@teste.local',
        appUrl: ctx.app.get(AppConfig).env.APP_URL,
      });
      expect(JSON.stringify(response.body)).not.toContain('segredo');
    });
  });

  describe('GET /stream (SSE)', () => {
    const publish = (event: RealtimeEvent): Promise<boolean> => ctx.app.get(RealtimeBus).publish(event);
    const mediaEvent = (workspaceId: string): RealtimeEvent => ({
      type: 'media.updated',
      workspaceId,
      at: new Date().toISOString(),
      mediaAssetId: randomUUID(),
    });

    it('exige sessão; a rota é marcada como resposta crua e com os dois perfis', async () => {
      await api().get('/api/v1/stream').expect(401);
      const handler = handlerOf('stream');
      expect(Reflect.getMetadata(RAW_RESPONSE_KEY, handler)).toBe(true);
      expect([...(Reflect.getMetadata(ROLES_KEY, handler) as Role[])].sort()).toEqual(['ADMIN', 'CLIENT']);
    });

    it('abre o fluxo com os cabeçalhos de SSE sem buffer, o tempo de reconexão e um comentário inicial', async () => {
      const stream = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      try {
        expect(stream.status).toBe(200);
        expect(stream.headers['content-type']).toBe('text/event-stream; charset=utf-8');
        expect(stream.headers['cache-control']).toBe('no-cache, no-transform');
        expect(stream.headers['x-accel-buffering']).toBe('no');
        expect(stream.headers['connection']).toBe('keep-alive');
        await until(() => stream.text().includes(': conectado'), 2_000, 'comentário inicial');
        expect(stream.text().startsWith('retry: 5000\n\n')).toBe(true);
      } finally {
        stream.destroy();
      }
    });

    it('entrega só os eventos da área de trabalho EFETIVA da requisição', async () => {
      const workspaceA = randomUUID();
      const workspaceB = randomUUID();
      // Um ADMIN olhando a área B: o que vale é request.auth.workspace.id, não a área do próprio usuário.
      const adminOnB = authFor(workspaceA, 'ADMIN');
      adminOnB.workspace = { id: workspaceB, name: 'Área B' };
      const streamA = await openStream(ctx.port, authHeader(authFor(workspaceA)));
      const streamA2 = await openStream(ctx.port, authHeader(authFor(workspaceA)));
      const streamB = await openStream(ctx.port, authHeader(adminOnB));
      try {
        await until(
          () => [streamA, streamA2, streamB].every((stream) => stream.text().includes(': conectado')),
          2_000,
          'fluxos abertos',
        );
        await ctx.app.get(RealtimeBus).whenSubscribed();

        const forA: RealtimeEvent = {
          type: 'target.updated',
          workspaceId: workspaceA,
          at: new Date().toISOString(),
          publicationId: randomUUID(),
          targetId: randomUUID(),
          profileId: randomUUID(),
          destination: 'YOUTUBE_SHORTS',
          status: 'PUBLISHING',
        };
        const forB = mediaEvent(workspaceB);
        const forNobody = mediaEvent(randomUUID());
        expect(await publish(forA)).toBe(true);
        expect(await publish(forB)).toBe(true);
        expect(await publish(forNobody)).toBe(true);
        const lastForA: RealtimeEvent = {
          type: 'metrics.updated',
          workspaceId: workspaceA,
          at: new Date().toISOString(),
        };
        expect(await publish(lastForA)).toBe(true);

        await until(
          () => streamA.events().length === 2 && streamA2.events().length === 2,
          3_000,
          'eventos de A',
        );
        await until(() => streamB.events().length === 1, 3_000, 'evento de B');
        await sleep(150); // tempo para um eventual vazamento chegar

        expect(streamA.events()).toEqual([
          { event: 'target.updated', data: forA },
          { event: 'metrics.updated', data: lastForA },
        ]);
        expect(streamA2.events()).toEqual(streamA.events());
        expect(streamB.events()).toEqual([{ event: 'media.updated', data: forB }]);
        // Formato do protocolo: "event: <type>\ndata: <JSON>\n\n".
        expect(streamB.text()).toContain(`event: media.updated\ndata: ${JSON.stringify(forB)}\n\n`);
      } finally {
        for (const stream of [streamA, streamA2, streamB]) stream.destroy();
      }
    });

    it('manda comentário de ping periodicamente (25 s em produção)', async () => {
      const streams = ctx.app.get(StreamService);
      expect(streams.pingIntervalMs).toBe(25_000);
      streams.pingIntervalMs = 80;
      const stream = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      try {
        await until(() => stream.text().split(': ping\n\n').length - 1 >= 3, 2_000, 'três pings');
        expect(stream.events()).toEqual([]);
      } finally {
        streams.pingIntervalMs = 25_000;
        stream.destroy();
      }
    });

    it('libera a assinatura quando o cliente desconecta', async () => {
      const bus = ctx.app.get(RealtimeBus);
      const streams = ctx.app.get(StreamService);
      await until(() => streams.connectionCount === 0, 2_000, 'conexões anteriores encerradas');
      const listenersBefore = bus.listenerCount;

      const first = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      const second = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      await until(() => streams.connectionCount === 2, 2_000, 'duas conexões');
      expect(bus.listenerCount).toBe(listenersBefore + 2);

      first.destroy();
      await until(() => streams.connectionCount === 1, 2_000, 'uma conexão liberada');
      expect(bus.listenerCount).toBe(listenersBefore + 1);
      second.destroy();
      await until(() => streams.connectionCount === 0, 2_000, 'todas liberadas');
      expect(bus.listenerCount).toBe(listenersBefore);
    });

    it('encerra o fluxo quando a sessão chega ao limite e quando ela é revogada', async () => {
      const streams = ctx.app.get(StreamService);
      const expiring = await openStream(ctx.port, authHeader(authFor(randomUUID(), 'CLIENT', 300)));
      await until(() => expiring.closed(), 3_000, 'fluxo encerrado no limite da sessão');

      const auth = authFor(randomUUID());
      const sameSession = await openStream(ctx.port, authHeader(auth));
      const otherUser = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      await until(() => streams.connectionCount === 2, 2_000, 'duas conexões');
      expect(streams.closeSession(auth.session.id)).toBe(1);
      await until(() => sameSession.closed(), 2_000, 'fluxo da sessão revogada encerrado');
      expect(otherUser.closed()).toBe(false);

      const blocked = authFor(randomUUID());
      const blockedStream = await openStream(ctx.port, authHeader(blocked));
      await until(() => streams.connectionCount === 2, 2_000, 'duas conexões');
      expect(streams.closeUser(blocked.user.id)).toBe(1);
      await until(() => blockedStream.closed(), 2_000, 'fluxo do usuário bloqueado encerrado');
      expect(otherUser.closed()).toBe(false);
      otherUser.destroy();
      await until(() => streams.connectionCount === 0, 2_000, 'tudo liberado');
    });
  });
});

describe('SystemModule com dependências fora do ar (tolerância)', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.drop();
  });

  it('a aplicação sobe mesmo assim; /health responde 200 e /health/ready 503 com o detalhe', async () => {
    const startedAt = Date.now();
    const ctx = await createSystemApp(database, {
      REDIS_URL: DEAD_REDIS_URL,
      AMQP_URL: DEAD_AMQP_URL,
      REDIS_PREFIX: uniquePrefix('system-morto'),
      AMQP_PREFIX: uniquePrefix('system-morto'),
    });
    try {
      expect(Date.now() - startedAt).toBeLessThan(15_000);
      const api = request(`http://127.0.0.1:${ctx.port}`);
      await api.get('/api/v1/health').expect(200);

      const checkStartedAt = Date.now();
      const response = await api.get('/api/v1/health/ready').expect(503);
      expect(Date.now() - checkStartedAt).toBeLessThan(3_000);
      expect(response.body).toEqual({
        status: 'degraded',
        checks: { database: 'up', redis: 'down', rabbitmq: 'down' },
      });

      // Rotas que não dependem do que caiu seguem funcionando. Sem e-mail de contato configurado: null.
      const legal = await api.get('/api/v1/public/legal').expect(200);
      expect(legal.body).toMatchObject({ companyName: 'Sylux', contactEmail: null });
      await api
        .get('/api/v1/config')
        .set(authHeader(authFor(randomUUID())))
        .expect(200);
      const stream = await openStream(ctx.port, authHeader(authFor(randomUUID())));
      expect(stream.status).toBe(200);
      stream.destroy();
    } finally {
      const closeStartedAt = Date.now();
      await ctx.close();
      expect(Date.now() - closeStartedAt).toBeLessThan(10_000);
    }
  });

  it('banco fora do ar também vira 503 com o detalhe (sem derrubar o processo)', async () => {
    const REDIS_PREFIX = uniquePrefix('system-db');
    const AMQP_PREFIX = uniquePrefix('system-db');
    const ctx = await createSystemApp(database, { REDIS_PREFIX, AMQP_PREFIX });
    try {
      const api = request(`http://127.0.0.1:${ctx.port}`);
      // Com a máquina carregada, a primeira conferência pode estourar o tempo de uma dependência: espera ficar pronto.
      await expect
        .poll(async () => (await api.get('/api/v1/health/ready')).status, { timeout: 15_000, interval: 250 })
        .toBe(200);
      // Derruba só o banco deste teste: as conexões do pool caem e não há como reconectar.
      await database.drop();
      const response = await api.get('/api/v1/health/ready').expect(503);
      expect(response.body).toEqual({
        status: 'degraded',
        checks: { database: 'down', redis: 'up', rabbitmq: 'up' },
      });
      await api.get('/api/v1/health').expect(200);
    } finally {
      await ctx.close();
      await cleanupRedis(REDIS_PREFIX);
      await cleanupAmqp(AMQP_PREFIX);
    }
  });
});
