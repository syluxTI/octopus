import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

// O Prisma 7 NAO carrega .env sozinho. Node >= 20.12 tem process.loadEnvFile(),
// entao nao precisamos do pacote dotenv. Em producao as variaveis vem do ambiente.
const envFile = path.join(import.meta.dirname, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // (sem seed do Prisma: dados iniciais vêm do comando bootstrap)
  },
  datasource: {
    // process.env direto (e nao env('DATABASE_URL')) para que `prisma generate`
    // funcione sem banco/variavel definida (ex.: build da imagem Docker).
    url: process.env['DATABASE_URL'] ?? '',
  },
});
