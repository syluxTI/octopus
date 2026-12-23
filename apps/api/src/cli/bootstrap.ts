import { runCli } from './context.js';
import { runBootstrap } from './lib/bootstrap.js';

/** `npm run bootstrap -w @octopus/api` (dist/cli/bootstrap.js): cria a área e o administrador iniciais, uma vez. */
await runCli('bootstrap', async (ctx) => {
  await runBootstrap(ctx);
});
