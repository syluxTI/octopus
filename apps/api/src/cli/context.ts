import { AppConfig } from '../config/app-config.js';
import { type Env, EnvValidationError, loadEnv, loadEnvFile } from '../config/env.js';
import { PasswordService } from '../infra/password/password.service.js';
import { PrismaService } from '../infra/prisma/prisma.service.js';
import { AuditService } from '../modules/audit/audit.service.js';

/** Dependências dos comandos de CLI (sem subir o Nest): os mesmos serviços, a mesma configuração validada. */
export interface CliContext {
  env: Env;
  config: AppConfig;
  prisma: PrismaService;
  passwords: PasswordService;
  audit: AuditService;
}

export function createCliContext(env: Env = loadEnv()): CliContext {
  const config = new AppConfig(env);
  const prisma = new PrismaService(config);
  return { env, config, prisma, passwords: new PasswordService(), audit: new AuditService(prisma) };
}

/** Executa um comando de CLI: carrega o .env (desenvolvimento), valida a configuração, conecta, executa e fecha o banco. */
export async function runCli(name: string, command: (ctx: CliContext) => Promise<void>): Promise<void> {
  loadEnvFile();
  let ctx: CliContext | undefined;
  try {
    ctx = createCliContext();
    await ctx.prisma.$connect();
    await command(ctx);
  } catch (error) {
    if (error instanceof EnvValidationError) console.error(`[${name}] ${error.message}`);
    else console.error(`[${name}] falhou:`, error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await ctx?.prisma.$disconnect();
  }
}
