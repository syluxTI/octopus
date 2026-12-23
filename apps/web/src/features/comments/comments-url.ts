import { COMMENT_NETWORKS, idSchema, type CommentNetwork, type CommentStatus } from '@octopus/shared';
import { PATHS } from '@/app/paths';

/**
 * A visão da aba Comentários mora no endereço: caixa, rede, perfil, busca e página são parâmetros de consulta de
 * /comentarios. Recarregar, voltar no navegador e compartilhar o link mantêm o que a pessoa via.
 *
 *   /comentarios                                   caixa "Pendentes" (padrão)
 *   /comentarios?caixa=respondidos&rede=instagram&perfil=<id>&busca=preço&pagina=2
 *
 * Valor desconhecido ou malformado é ignorado (vale como "sem filtro"), nunca vira erro de tela.
 */
export const COMMENT_PARAMS = {
  box: 'caixa',
  network: 'rede',
  profile: 'perfil',
  search: 'busca',
  page: 'pagina',
} as const;

/** Limite do contrato para a busca (`commentListQuerySchema.search`). */
export const COMMENT_SEARCH_MAX = 120;

/** As caixas da tela. "Pendentes" = NEW + SUGGESTED + FAILED (o que ainda pede uma decisão). */
export const COMMENT_BOXES = ['pending', 'replied', 'ignored', 'blocked', 'all'] as const;
export type CommentBox = (typeof COMMENT_BOXES)[number];
export const DEFAULT_BOX: CommentBox = 'pending';

export const COMMENT_BOX_LABELS: Record<CommentBox, string> = {
  pending: 'Pendentes',
  replied: 'Respondidos',
  ignored: 'Ignorados',
  blocked: 'Bloqueados',
  all: 'Todos',
};

const BOX_SLUGS: Record<CommentBox, string> = {
  pending: 'pendentes',
  replied: 'respondidos',
  ignored: 'ignorados',
  blocked: 'bloqueados',
  all: 'todos',
};

/** Valor de `status` em GET /comments para cada caixa (ausente = todas as situações). */
export const BOX_STATUS: Record<CommentBox, CommentStatus | 'PENDING' | null> = {
  pending: 'PENDING',
  replied: 'REPLIED',
  ignored: 'IGNORED',
  blocked: 'BLOCKED',
  all: null,
};

const NETWORK_SLUGS: Record<CommentNetwork, string> = {
  INSTAGRAM: 'instagram',
  FACEBOOK: 'facebook',
  YOUTUBE: 'youtube',
};

export interface CommentFilters {
  box: CommentBox;
  network: CommentNetwork | null;
  profileId: string | null;
  /** Texto procurado no comentário e no nome do autor ('' = sem busca). */
  search: string;
}

export interface CommentsView extends CommentFilters {
  page: number;
}

export const EMPTY_COMMENT_FILTERS: CommentFilters = { box: DEFAULT_BOX, network: null, profileId: null, search: '' };

function fromSlug<T extends string>(slugs: Record<T, string>, values: readonly T[], raw: string | null): T | null {
  if (!raw) return null;
  return values.find((value) => slugs[value] === raw.toLowerCase()) ?? null;
}

export function parseCommentsView(params: URLSearchParams): CommentsView {
  const page = Number(params.get(COMMENT_PARAMS.page));
  const profile = params.get(COMMENT_PARAMS.profile);
  return {
    box: fromSlug(BOX_SLUGS, COMMENT_BOXES, params.get(COMMENT_PARAMS.box)) ?? DEFAULT_BOX,
    network: fromSlug(NETWORK_SLUGS, COMMENT_NETWORKS, params.get(COMMENT_PARAMS.network)),
    profileId: profile && idSchema.safeParse(profile).success ? profile : null,
    search: (params.get(COMMENT_PARAMS.search) ?? '').trim().slice(0, COMMENT_SEARCH_MAX),
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

function put(params: URLSearchParams, key: string, value: string | null): void {
  if (value) params.set(key, value);
  else params.delete(key);
}

/** Aplica uma mudança de filtros a partir do endereço atual. Mudar um filtro volta à primeira página. */
export function withCommentFilters(current: URLSearchParams, patch: Partial<CommentFilters>): URLSearchParams {
  const next = new URLSearchParams(current);
  const filters: CommentFilters = { ...parseCommentsView(current), ...patch };
  put(next, COMMENT_PARAMS.box, filters.box === DEFAULT_BOX ? null : BOX_SLUGS[filters.box]);
  put(next, COMMENT_PARAMS.network, filters.network ? NETWORK_SLUGS[filters.network] : null);
  put(next, COMMENT_PARAMS.profile, filters.profileId);
  put(next, COMMENT_PARAMS.search, filters.search.trim().slice(0, COMMENT_SEARCH_MAX) || null);
  next.delete(COMMENT_PARAMS.page);
  return next;
}

export function withCommentPage(current: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(current);
  put(next, COMMENT_PARAMS.page, page > 1 ? String(page) : null);
  return next;
}

/** Filtros além da caixa (rede, perfil e busca): são os que "Limpar filtros" desfaz. */
export function hasNarrowingFilters(filters: CommentFilters): boolean {
  return filters.network !== null || filters.profileId !== null || filters.search.trim() !== '';
}

/** "/comentarios?caixa=respondidos&...": a aba já filtrada. */
export function commentsPath(filters: Partial<CommentFilters> = {}): string {
  const search = withCommentFilters(new URLSearchParams(), filters).toString();
  return search ? `${PATHS.comments}?${search}` : PATHS.comments;
}
