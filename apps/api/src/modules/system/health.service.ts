import { Injectable } from '@nestjs/common';
import type { HealthResponse, ReadinessResponse } from '@octopus/shared';
import { API_VERSION } from '../../app.setup.js';
import { AppConfig } from '../../config/app-config.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';

/** Tempo limite de cada checagem de dependência. */
export const READINESS_TIMEOUT_MS = 1_500;

/**
 * Saúde do processo, compartilhada pelo GET /health da API e pelo servidor de saúde do worker.
 *  - `liveness`: o processo está de pé (não consulta dependências).
 *  - `readiness`: banco, Redis e RabbitMQ respondem, cada um com tempo limite curto e em paralelo.
 */
@Injectable()
export class HealthService {
  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly amqp: AmqpService,
  ) {}

  liveness(): HealthResponse {
    return {
      status: 'ok',
      version: API_VERSION,
      role: this.config.role,
      uptimeSeconds: Math.round(process.uptime()),
    };
  }

  async readiness(): Promise<ReadinessResponse> {
    const [database, redis, rabbitmq] = await Promise.all([
      isUp(async () => {
        await this.prisma.$queryRaw`SELECT 1`;
        return true;
      }),
      isUp(() => this.redis.ping(READINESS_TIMEOUT_MS)),
      isUp(() => this.amqp.checkHealth()),
    ]);
    const allUp = database && redis && rabbitmq;
    return {
      status: allUp ? 'ok' : 'degraded',
      checks: {
        database: database ? 'up' : 'down',
        redis: redis ? 'up' : 'down',
        rabbitmq: rabbitmq ? 'up' : 'down',
      },
    };
  }
}

/** Executa a checagem com tempo limite; erro ou demora contam como "fora do ar". */
async function isUp(check: () => Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      check(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), READINESS_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
