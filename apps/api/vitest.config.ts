import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC emite os metadados de decorators (design:paramtypes) que a injeção de dependência do Nest exige.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      // Os testes usam o FONTE do pacote compartilhado: não exigem build prévio.
      '@octopus/shared': path.resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
    },
  },
  test: {
    include: ['src/**/*.spec.ts', 'src/**/*.int-spec.ts', 'test/**/*.spec.ts', 'test/**/*.int-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    pool: 'forks', // processos isolados; cada ARQUIVO de teste cria o próprio banco
    // Cada arquivo sobe um app com banco, Redis e 14 filas no RabbitMQ local. Com um processo por núcleo o broker
    // atrasa e os testes que medem tempo (travas, parada de consumidor, saúde) oscilam; 4 é estável e mal muda o total.
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      APP_ENV: 'local',
      LOG_LEVEL: 'silent',
    },
  },
});
