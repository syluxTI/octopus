import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { RequestHandler } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppConfig } from './config/app-config.js';

export const GLOBAL_PREFIX = 'api/v1';
export const API_VERSION = '0.1.0';

/** Respostas da API nunca são guardadas por cache/proxy (dados de sessão e de clientes). */
const noStore: RequestHandler = (req, res, next) => {
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
};

/** Configuração HTTP compartilhada entre main.ts e os testes de integração (mesmo app nos dois). */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfig);

  app.useLogger(app.get(Logger));

  // Express 5: número de proxies confiáveis. Define req.ip / req.protocol / req.secure.
  app.set('trust proxy', config.env.TRUST_PROXY);
  app.disable('x-powered-by');

  // Ordem importa: helmet antes de qualquer coisa que possa responder.
  app.use(helmet());
  app.use(noStore);
  app.useBodyParser('json', { limit: config.env.JSON_BODY_LIMIT });
  app.use(cookieParser());

  // CORS só em desenvolvimento (em produção o front e a API compartilham a origem via proxy).
  if (!config.isProduction && config.env.CORS_ORIGINS) {
    app.enableCors({
      origin: config.env.CORS_ORIGINS.split(',').map((origin) => origin.trim()),
      credentials: true,
    });
  }

  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.enableShutdownHooks(); // SIGTERM/SIGINT -> onModuleDestroy (fecha banco, Redis, RabbitMQ)
}
