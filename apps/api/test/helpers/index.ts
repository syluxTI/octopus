/**
 * Utilidades de teste da API — importe sempre daqui:
 *   import { createTestApp, createLoggedUser, loginAs, anonymous, type TestApp } from './helpers/index.js';
 * Cada arquivo traz no topo como usar: app.ts (app + banco), client.ts (HTTP com cookie e CSRF),
 * factories.ts (área, usuário, usuário logado), routes.ts (rotas registradas), db.ts (banco por arquivo),
 * connections.ts (redes falsas, login completo pela API e contas conectadas direto no banco),
 * media.ts (vídeos de teste gerados na hora, envio completo pela API e vídeo READY direto no banco).
 */
export * from './app.js';
export * from './client.js';
export * from './connections.js';
export * from './db.js';
export * from './factories.js';
export * from './media.js';
export * from './publications.js';
export * from './publishing.js';
export * from './routes.js';
