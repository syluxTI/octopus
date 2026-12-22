import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { GLOBAL_PREFIX } from '../../app.setup.js';

/**
 * CORPO BRUTO DOS WEBHOOKS — a assinatura do TikTok é calculada sobre os bytes exatos recebidos; o corpo já
 * interpretado como JSON não serve (espaços, ordem das chaves e inteiros de 64 bits mudam ao reescrever).
 *
 * O app é criado sem `rawBody` (main.ts e o app de teste são da coordenação), e o leitor de JSON global
 * (`app.useBodyParser` em app.setup.ts) é registrado antes dos módulos — ele consumiria o corpo antes de qualquer
 * middleware de módulo. Por isso este instalador registra um leitor só para as rotas de webhook e o coloca NA
 * FRENTE da pilha do Express: ele guarda os bytes em `req.rawBody` (o mesmo campo do `rawBody: true` do Nest) e o
 * JSON em `req.body`; o leitor global encontra o corpo já lido e não faz nada.
 * Se a coordenação ligar `rawBody: true` na criação do app, este arquivo pode ser removido: o controlador lê
 * `req.rawBody` nos dois casos.
 */
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
export const WEBHOOKS_PATH = `/${GLOBAL_PREFIX}/webhooks`;

export type RawBodyRequest = Request & { rawBody?: Buffer };

export const captureRawBody: RequestHandler = (req: Request, res: Response, next: NextFunction): void => {
  const request = req as RawBodyRequest;
  if (req.method !== 'POST' || request.rawBody !== undefined || req.readableEnded) {
    next();
    return;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  let rejected = false;
  req.on('data', (chunk: Buffer) => {
    if (rejected) return;
    total += chunk.length;
    if (total > WEBHOOK_MAX_BODY_BYTES) {
      rejected = true;
      res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: 'Corpo grande demais.' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('error', () => {
    if (!rejected && !res.headersSent) res.status(400).end();
    rejected = true;
  });
  req.on('end', () => {
    if (rejected) return;
    request.rawBody = Buffer.concat(chunks, total);
    let parsed: unknown = {};
    try {
      parsed = total > 0 ? (JSON.parse(request.rawBody.toString('utf8')) as unknown) : {};
    } catch {
      // Corpo que não é JSON: a assinatura é conferida sobre os bytes e o controlador recusa o conteúdo.
    }
    req.body = parsed;
    next();
  });
};

interface ExpressWithStack {
  use(path: string, handler: RequestHandler): unknown;
  router?: { stack?: unknown[] };
  _router?: { stack?: unknown[] };
}

@Injectable()
export class WebhookRawBodyInstaller implements OnModuleInit {
  private readonly logger = new Logger(WebhookRawBodyInstaller.name);

  constructor(private readonly host: HttpAdapterHost) {}

  onModuleInit(): void {
    // Papel `worker`: não há servidor HTTP.
    const adapter = this.host.httpAdapter as { getInstance?: () => unknown } | undefined;
    const app = adapter?.getInstance?.() as ExpressWithStack | undefined;
    if (!app || typeof app.use !== 'function') return;
    app.use(WEBHOOKS_PATH, captureRawBody);
    // Express 5 guarda a pilha em `app.router`; o 4, em `app._router`.
    const stack = app.router?.stack ?? app._router?.stack;
    const layer = Array.isArray(stack) && stack.length > 1 ? stack.pop() : undefined;
    if (stack && layer !== undefined) {
      stack.unshift(layer);
      return;
    }
    this.logger.warn(
      'Não foi possível antecipar o leitor de corpo bruto dos webhooks; a assinatura será conferida sobre o JSON reescrito.',
    );
  }
}
