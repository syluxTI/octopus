import { Global, Module } from '@nestjs/common';
import { AmqpService } from './amqp/amqp.service.js';
import { TokenCipher } from './crypto/token-cipher.js';
import { RealtimeBus } from './realtime/realtime-bus.js';
import { CacheService } from './redis/cache.service.js';
import { EphemeralStore } from './redis/ephemeral-store.js';
import { LockService } from './redis/lock.service.js';
import { RateCounterService } from './redis/rate-counter.service.js';
import { RedisService } from './redis/redis.service.js';
import { StorageService } from './storage/storage.service.js';

const PROVIDERS = [
  RedisService,
  CacheService,
  LockService,
  RateCounterService,
  EphemeralStore,
  AmqpService,
  StorageService,
  TokenCipher,
  RealtimeBus,
];

/**
 * Infraestrutura compartilhada por API e worker: RabbitMQ, Redis (cache, travas, contadores, guarda-volumes),
 * armazenamento de vídeos, cofre de tokens e barramento de tempo real. Dono: agente `infra-fila` (Onda 1).
 *
 * Global: qualquer módulo injeta estes serviços sem importar nada. Redis e RabbitMQ são tolerantes — a
 * aplicação sobe com eles fora do ar (erro no log, /health/ready em 503) e se recupera quando voltam.
 */
@Global()
@Module({ providers: PROVIDERS, exports: PROVIDERS })
export class InfraModule {}
