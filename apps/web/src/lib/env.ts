/** true no servidor de desenvolvimento do Vite (e nos testes); false no pacote de produção. */
export function isDevelopment(): boolean {
  return import.meta.env.DEV;
}
