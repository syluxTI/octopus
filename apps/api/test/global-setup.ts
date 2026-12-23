import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

/**
 * ISOLAMENTO DO BANCO NOS TESTES: ""template database"".
 *
 * 1. (aqui, uma vez por execucao) cria um banco MODELO e aplica as migrations nele com `prisma migrate deploy`.
 *    O nome do modelo carrega o hash das migrations: se nada mudou, o modelo da execucao anterior e reaproveitado.
 * 2. (test/helpers/db.ts, por ARQUIVO de teste) `CREATE DATABASE ... TEMPLATE modelo`: copia fisica, ~dezenas de ms,
 *    ja com extensoes, enums, indices parciais, CHECKs e triggers. Cada arquivo roda no seu banco -> paralelismo total.
 */
const execFileAsync = promisify(execFile);
const apiRoot = path.resolve(import.meta.dirname, '..');
const DEFAULT_ADMIN_URL = 'postgresql://polvo:polvo@127.0.0.1:5463/postgres';

declare module 'vitest' {
  export interface ProvidedContext {
    testDb: { adminUrl: string; template: string; runId: string };
  }
}

function migrationsHash(): string {
  const hash = createHash('sha256');
  const dir = path.join(apiRoot, 'prisma', 'migrations');
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    if (entry.endsWith('.sql')) hash.update(entry).update(readFileSync(path.join(dir, entry)));
  }
  return hash.digest('hex').slice(0, 12);
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const started = performance.now();
  const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'] ?? DEFAULT_ADMIN_URL;
  const template = `octopus_test_tpl_${migrationsHash()}`;
  const runId = `${Date.now().toString(36)}${process.pid.toString(36)}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  let reused = true;
  try {
    // Trava consultiva: duas execucoes simultaneas (ex.: 2 workspaces) nao criam o modelo ao mesmo tempo.
    await admin.query('SELECT pg_advisory_lock(hashtext($1))', [template]);
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [template]);
    if (existing.rowCount === 0) {
      reused = false;
      const building = `${template}_building`;
      await admin.query(`DROP DATABASE IF EXISTS "${building}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${building}"`);
      const require = createRequire(import.meta.url);
      const prismaCli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
      await execFileAsync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
        cwd: apiRoot,
        env: {
          ...process.env,
          DATABASE_URL: withDatabase(adminUrl, building),
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
        },
      });
      // So vira "modelo" depois de migrado por completo (rename e atomico).
      await admin.query(`ALTER DATABASE "${building}" RENAME TO "${template}"`);
    }
    await admin.query('SELECT pg_advisory_unlock(hashtext($1))', [template]);
  } finally {
    await admin.end();
  }

  project.provide('testDb', { adminUrl, template, runId });
  console.log(
    `[db] modelo ${template} ${reused ? 'reaproveitado' : 'criado + migrate deploy'} em ${(performance.now() - started).toFixed(0)} ms`,
  );

  return async () => {
    // Rede de seguranca: remove bancos desta execucao que algum arquivo nao tenha apagado.
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    try {
      const leftovers = await client.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE datname LIKE $1',
        [`octopus_test_${runId}_%`],
      );
      for (const { datname } of leftovers.rows)
        await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    } finally {
      await client.end();
    }
    // Mesma rede de seguranca para o RabbitMQ: filas e exchanges de arquivos que morreram antes do afterAll.
    try {
      const { sweepAmqp } = await import('./infra/support.js');
      await sweepAmqp(`octopus-test-${runId}`);
    } catch (error) {
      console.warn(`[amqp] varredura das filas de teste falhou: ${(error as Error).message}`);
    }
  };
}
