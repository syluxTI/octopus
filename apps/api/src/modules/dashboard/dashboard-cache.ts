import { randomBytes } from 'node:crypto';
import type { CacheService } from '../../infra/redis/cache.service.js';

/**
 * CACHE DO DASHBOARD — chaves `dashboard:<área>:<versão>:<consulta>:<filtros>`, com prazo de
 * DASHBOARD_CACHE_SECONDS.
 *
 * Quando chegam métricas novas, a coleta chama `invalidateDashboardCache`: a área ganha uma VERSÃO nova e as
 * chaves antigas são apagadas. A versão existe por causa de uma corrida: uma consulta que começou a ler o banco
 * ANTES da coleta gravar e terminou DEPOIS da derrubada guardaria números velhos. Com a versão, ela guarda sob a
 * versão antiga, que ninguém mais lê. A versão fica fora do prefixo apagado e tem prazo longo; sem ela vale "0".
 *
 * Tudo aqui é melhor esforço (o `CacheService` nunca lança): sem Redis, toda consulta vai ao banco.
 */
export type DashboardCacheRoute = 'summary' | 'timeseries' | 'top-videos';

const VERSION_TTL_SECONDS = 24 * 60 * 60;
const VERSION_PATTERN = /^[a-f0-9]{1,32}$/;

export function dashboardCachePrefix(workspaceId: string): string {
  return `dashboard:${workspaceId}:`;
}

function versionKey(workspaceId: string): string {
  return `dashboard-versao:${workspaceId}`;
}

/** Versão em vigor do cache da área (leia ANTES de consultar o banco e use a mesma para guardar). */
export async function dashboardCacheVersion(cache: CacheService, workspaceId: string): Promise<string> {
  const value = await cache.getJson<unknown>(versionKey(workspaceId));
  return typeof value === 'string' && VERSION_PATTERN.test(value) ? value : '0';
}

/** `parts`: os filtros já normalizados (período resolvido, destino, bloco, perfil...). Ausente vira "-". */
export function dashboardCacheKey(
  workspaceId: string,
  version: string,
  route: DashboardCacheRoute,
  parts: readonly (string | number | undefined)[],
): string {
  return `${dashboardCachePrefix(workspaceId)}${version}:${route}:${parts.map((part) => part ?? '-').join(':')}`;
}

/** Derruba tudo que o Dashboard guardou para a área. Nunca lança. */
export async function invalidateDashboardCache(cache: CacheService, workspaceId: string): Promise<void> {
  await cache.setJson(versionKey(workspaceId), randomBytes(8).toString('hex'), VERSION_TTL_SECONDS);
  await cache.invalidatePrefix(dashboardCachePrefix(workspaceId));
}
