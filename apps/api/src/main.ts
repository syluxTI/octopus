import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { AppConfig } from './config/app-config.js';
import { loadEnvFile } from './config/env.js';

loadEnvFile();

/**
 * Um código, dois papéis (PROCESS_ROLE):
 *  - `api`    serve HTTP; não consome filas.
 *  - `worker` consome filas e roda o agendador; sem HTTP (a saúde do processo é servida pelo WorkerModule).
 *  - `all`    os dois no mesmo processo (padrão em desenvolvimento).
 * O grafo de módulos é o mesmo nos três; quem decide o que liga é `AppConfig.runsHttp` / `runsWorker`.
 */
if (process.env['PROCESS_ROLE'] === 'worker') {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks(); // SIGTERM -> para de consumir, termina o que está em andamento, fecha conexões
  app.get(Logger).log(`Worker no ar (${app.get(AppConfig).env.APP_ENV})`, 'Bootstrap');
} else {
  // ExpressAdapter explícito: no Nest 13 o adaptador padrão passa a ser o NodeAdapter.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, new ExpressAdapter(), {
    bufferLogs: true, // segura os logs do boot até o logger (pino) estar pronto
  });
  configureApp(app);

  const { env } = app.get(AppConfig);
  // '::' = todas as interfaces IPv6 e, em Linux dual-stack, também IPv4.
  await app.listen(env.PORT, env.HOST);
  app.get(Logger).log(`API no ar em ${env.HOST}:${env.PORT} (${env.APP_ENV}, papel ${env.PROCESS_ROLE})`, 'Bootstrap');
}
