import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { HealthService } from '../modules/system/health.service.js';

const PREFIX = '/api/v1';

/**
 * Servidor HTTP mínimo de saúde do WORKER. Só existe quando o papel é exatamente `worker` (nos papéis `api` e
 * `all` quem responde é o SystemModule, pelo HTTP do Nest). Escuta em PORT/HOST e responde:
 *
 *   GET /health          200 { status, version, role, uptimeSeconds }
 *   GET /health/ready    200 ou 503 { status, checks: { database, redis, rabbitmq } }
 *
 * Os mesmos caminhos também atendem com o prefixo /api/v1 (a checagem da plataforma pode ser a mesma da API).
 */
@Injectable()
export class WorkerHealthServer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHealthServer.name);
  private server: Server | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly health: HealthService,
  ) {}

  /** Porta em que o servidor está escutando (`undefined` se não foi iniciado). */
  get port(): number | undefined {
    const address = this.server?.address();
    return address && typeof address === 'object' ? address.port : undefined;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.role !== 'worker') return;
    const { PORT, HOST } = this.config.env;
    const server = createServer((request, response) => {
      this.handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(PORT, HOST, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      // O worker continua trabalhando mesmo sem a porta de saúde (a plataforma acusará a checagem).
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Servidor de saúde do worker não subiu em ${HOST}:${PORT}: ${reason}`);
      return;
    }
    server.on('error', (error) => this.logger.error(`Erro no servidor de saúde do worker: ${error.message}`));
    this.server = server;
    this.logger.log(`Saúde do worker em ${HOST}:${PORT}/health`);
  }

  async onModuleDestroy(): Promise<void> {
    const { server } = this;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const rawPath = (request.url ?? '/').split('?')[0] ?? '/';
    const route = rawPath.startsWith(`${PREFIX}/`) ? rawPath.slice(PREFIX.length) : rawPath;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(response, 405, { message: 'Método não permitido' });
      return;
    }
    if (route === '/health') {
      send(response, 200, this.health.liveness());
      return;
    }
    if (route === '/health/ready') {
      const readiness = await this.health.readiness();
      send(response, readiness.status === 'ok' ? 200 : 503, readiness);
      return;
    }
    send(response, 404, { message: 'Não encontrado' });
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  response.end(payload);
}
