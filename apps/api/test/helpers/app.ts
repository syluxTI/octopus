/**
 * APP DE TESTE — sobe o AppModule REAL (mesma configuração HTTP de main.ts, via `configureApp`) contra um banco
 * PostgreSQL exclusivo do arquivo de teste.
 *
 *   let ctx: TestApp;
 *   beforeAll(async () => { ctx = await createTestApp(); });
 *   afterAll(async () => { await ctx.close(); });
 *
 * `createTestApp({ SESSION_IDLE_HOURS: '1' })` sobrescreve variáveis de ambiente (sempre como texto).
 * `createTestApp(env, { configure: (builder) => builder.overrideProvider(X).useValue(fake) })` troca provedores
 * do AppModule (ex.: um adaptador de rede falso) antes de o app subir.
 * Padrões dos testes: PROCESS_ROLE=api (o worker não consome filas; use { PROCESS_ROLE: 'all' } se precisar),
 * LOG_LEVEL=silent, limites de taxa folgados, simulação das redes ligada, APP_URL = TEST_APP_URL, prefixos
 * REDIS_PREFIX/AMQP_PREFIX únicos por app e pasta de armazenamento temporária (apagada em `close()`).
 *
 * Importe tudo de `test/helpers/index.js`: createTestApp, loginAs/anonymous (client.ts), fábricas (factories.ts)
 * e listRoutes (routes.ts).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { AppConfig } from '../../src/config/app-config.js';
import { type Env, loadEnv } from '../../src/config/env.js';
import { PasswordService } from '../../src/infra/password/password.service.js';
import { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { cleanupAmqp, cleanupRedis } from '../infra/support.js';
import { createTestDatabase, type TestDatabase } from './db.js';

export interface TestApp {
  app: NestExpressApplication;
  /** Servidor HTTP para o supertest. */
  server: Server;
  prisma: PrismaService;
  config: AppConfig;
  passwords: PasswordService;
  database: TestDatabase;
  /** Fecha o app (conexões) e apaga o banco, as filas, as chaves do Redis e a pasta temporária. Chame em afterAll. */
  close(): Promise<void>;
}

export type EnvOverrides = Partial<Record<keyof Env, string>>;

/** Origem usada pelos testes como APP_URL (é a única aceita no cabeçalho Origin). */
export const TEST_APP_URL = 'http://app.test';

/** Variáveis de ambiente de um app de teste (útil também para testar comandos de CLI). */
export function buildTestEnv(database: TestDatabase, overrides: EnvOverrides = {}, storageDir?: string): Env {
  const prefix = database.name.replace(/_/g, '-');
  return loadEnv({
    APP_ENV: 'local',
    NODE_ENV: 'test',
    PROCESS_ROLE: 'api',
    DATABASE_URL: database.url,
    DATABASE_POOL_MAX: '5',
    APP_URL: TEST_APP_URL,
    LOG_LEVEL: 'silent',
    TRUST_PROXY: '1',
    REDIS_URL: process.env['TEST_REDIS_URL'],
    AMQP_URL: process.env['TEST_AMQP_URL'],
    REDIS_PREFIX: prefix,
    AMQP_PREFIX: prefix,
    THROTTLE_ANON_PER_MINUTE: '100000',
    THROTTLE_USER_PER_MINUTE: '100000',
    PROVIDERS_SIMULATION: 'true',
    METRICS_ENABLED: 'false',
    ...(storageDir ? { STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: storageDir } : {}),
    ...overrides,
  });
}

export interface TestAppOptions {
  /** Troca provedores do AppModule antes de compilar (`builder.overrideProvider(...)`). Devolva o builder. */
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

export async function createTestApp(env: EnvOverrides = {}, options: TestAppOptions = {}): Promise<TestApp> {
  const database = await createTestDatabase();
  const storageDir = mkdtempSync(path.join(tmpdir(), 'octopus-test-'));
  const config = new AppConfig(buildTestEnv(database, env, storageDir));
  const builder = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(AppConfig).useValue(config);
  const moduleRef = await (options.configure?.(builder) ?? builder).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(new ExpressAdapter());
  configureApp(app);
  await app.init();

  return {
    app,
    server: app.getHttpServer(),
    prisma: app.get(PrismaService),
    config,
    passwords: app.get(PasswordService),
    database,
    async close() {
      await app.close();
      // Filas, exchanges e chaves deste app (o prefixo é exclusivo dele); falha aqui não derruba o teste.
      await Promise.allSettled([
        cleanupAmqp(config.env.AMQP_PREFIX, config.env.AMQP_URL),
        cleanupRedis(config.env.REDIS_PREFIX, config.env.REDIS_URL),
      ]);
      await database.drop();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}
