import pg from 'pg';
import { inject } from 'vitest';

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

export interface TestDatabase {
  name: string;
  url: string;
  /** Remove o banco deste arquivo de teste (chame em afterAll, depois de fechar o app). */
  drop(): Promise<void>;
}

let counter = 0;

/**
 * Cria um banco exclusivo para o arquivo de teste: cópia física do banco-modelo (já migrado, com extensões,
 * índices parciais, CHECKs e triggers). Os bancos de arquivo são removidos ao final.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const { adminUrl, template, runId } = inject('testDb');
  const name = `octopus_test_${runId}_${process.pid.toString(36)}_${(counter += 1)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  } finally {
    await admin.end();
  }
  return {
    name,
    url: withDatabase(adminUrl, name),
    async drop() {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
}
