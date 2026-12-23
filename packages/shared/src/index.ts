/**
 * @octopus/shared — contrato único entre API, worker e web.
 * Schemas Zod (validação nos dois lados), tipos inferidos, enums, rótulos pt-BR e utilidades puras.
 * Nada aqui depende de Node ou de navegador. Visão geral: docs/PLANEJAMENTO.md.
 *
 * Pertence à coordenação: se faltar campo ou rota, relate; não altere por conta própria.
 */
export * from './enums.js';
export * from './fields.js';
export * from './errors.js';
export * from './pagination.js';
export * from './time.js';
export * from './platforms.js';
export * from './contracts/auth.js';
export * from './contracts/me.js';
export * from './contracts/users.js';
export * from './contracts/system.js';
export * from './contracts/connections.js';
export * from './contracts/media.js';
export * from './contracts/publications.js';
export * from './contracts/dashboard.js';
export * from './contracts/integrations.js';
export * from './contracts/comments.js';
