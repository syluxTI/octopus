/** Caminhos do front (um lugar só: rotas, links e redirecionamentos usam estas constantes). */
export const PATHS = {
  login: '/login',
  changePassword: '/trocar-senha',
  dashboard: '/dashboard',
  publish: '/publicar',
  connections: '/conexoes',
  library: '/biblioteca',
  comments: '/comentarios',
  settings: '/configuracoes',
  settingsUsers: '/configuracoes/usuarios',
  settingsWorkspaces: '/configuracoes/areas',
  settingsIntegrations: '/configuracoes/integracoes',
  designSystem: '/design-system',
  // Páginas públicas exigidas pelas plataformas (Meta, TikTok e Google): abrem sem sessão.
  privacy: '/privacidade',
  terms: '/termos',
  dataDeletion: '/exclusao-de-dados',
} as const;

/** Caminhos que nunca pedem sessão nem levam ao login. */
export const PUBLIC_PATHS: readonly string[] = [PATHS.privacy, PATHS.terms, PATHS.dataDeletion];
export function isPublicPath(pathname: string): boolean {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PUBLIC_PATHS.includes(clean);
}

/** Âncora do cartão de preferências de comentários em Configurações ("/configuracoes#comentarios"). */
export const COMMENT_SETTINGS_ANCHOR = 'comentarios';
export const COMMENT_SETTINGS_PATH = `${PATHS.settings}#${COMMENT_SETTINGS_ANCHOR}`;

/** Acompanhamento de um lote recém-enviado (RF-14): "/publicar/lote/<batchId>". */
export const PUBLISH_BATCH_ROUTE = 'publicar/lote/:batchId';
export function publishBatchPath(batchId: string): string {
  return `${PATHS.publish}/lote/${batchId}`;
}

/**
 * RF-25 (reutilizar): "/publicar?reutilizar=<id da publicação>" abre Publicar com o vídeo e o texto-base dela já
 * preenchidos.
 */
export const PUBLISH_REUSE_PARAM = 'reutilizar';
export function publishReusePath(publicationId: string): string {
  return `${PATHS.publish}?${PUBLISH_REUSE_PARAM}=${encodeURIComponent(publicationId)}`;
}

/** Para onde a pessoa vai depois de entrar (sem destino guardado). */
export const HOME_PATH = PATHS.dashboard;

/** Parâmetro de busca que guarda o destino durante o login. */
export const NEXT_PARAM = 'next';

/**
 * Destino seguro depois do login: só caminhos internos ("/algo"). Qualquer outra coisa — endereço completo,
 * "//site", a própria tela de login — cai no início.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return HOME_PATH;
  if (next === PATHS.login || next.startsWith(`${PATHS.login}?`)) return HOME_PATH;
  return next;
}

/** Endereço do login guardando de onde a pessoa veio. */
export function loginPathWithNext(pathname: string, search = ''): string {
  const target = `${pathname}${search}`;
  if (target === '/' || target === HOME_PATH || pathname === PATHS.login) return PATHS.login;
  return `${PATHS.login}?${NEXT_PARAM}=${encodeURIComponent(target)}`;
}
