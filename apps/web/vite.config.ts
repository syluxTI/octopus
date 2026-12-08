import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Desenvolvimento: o front roda em 5273 e repassa /api para a API local (3433) — mesma origem, como em produção.
const API_TARGET = process.env['API_PROXY_TARGET'] ?? 'http://127.0.0.1:3433';
const proxy = { '/api': { target: API_TARGET, changeOrigin: false } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { tsconfigPaths: true },
  server: {
    host: process.env['WEB_DEV_HOST'] ?? '127.0.0.1',
    port: Number(process.env['WEB_DEV_PORT'] ?? 5273),
    strictPort: true,
    proxy,
  },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env['WEB_PREVIEW_PORT'] ?? 4273),
    strictPort: true,
    proxy,
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false,
    restoreMocks: true,
  },
  build: {
    target: 'baseline-widely-available',
    sourcemap: false,
  },
});
