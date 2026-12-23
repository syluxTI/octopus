import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfig } from '../../config/app-config.js';
import { Prisma, PrismaClient } from '../../generated/prisma/client.js';

/** Cliente de transação do Prisma (o que `$transaction(async (tx) => ...)` entrega). */
export type TxClient = Prisma.TransactionClient;
/** Aceita tanto o serviço quanto um cliente de transação. */
export type DbClient = PrismaClient | TxClient;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: AppConfig) {
    // Prisma 7: o pool é do driver `pg` (os padrões mudaram em relação ao Prisma 6).
    const adapter = new PrismaPg({
      connectionString: config.env.DATABASE_URL,
      max: config.env.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 5_000, // padrão do pg = 0 (espera para sempre)
      idleTimeoutMillis: 30_000,
      application_name: 'octopus-api',
    });
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    // Conecta no boot: configuração errada falha na subida, não na primeira requisição.
    await this.$connect();
  }

  /** Encerra o pool do `pg` criado pelo adaptador (shutdown gracioso). */
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
