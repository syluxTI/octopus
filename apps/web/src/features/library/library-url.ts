import {
  dateOnlySchema,
  DESTINATIONS,
  idSchema,
  PUBLICATION_STATUSES,
  type Destination,
  type PublicationStatus,
} from '@octopus/shared';
import { PATHS } from '@/app/paths';

/**
 * A visão da Biblioteca mora no endereço (RF-24): busca, filtros, página e o item aberto são parâmetros de
 * consulta de /biblioteca. Recarregar, voltar no navegador e compartilhar o link mantêm o que a pessoa via.
 *
 *   /biblioteca?busca=promo&status=com-erro&de=2026-11-01&ate=2026-11-30&rede=tiktok&perfil=<id>&pagina=2
 *   /biblioteca?publicacao=<id>          abre o detalhe daquela publicação
 *
 * Valor desconhecido ou malformado é ignorado (vale como "sem filtro"), nunca vira erro de tela.
 */
export const LIBRARY_PARAMS = {
  search: 'busca',
  status: 'status',
  from: 'de',
  to: 'ate',
  destination: 'rede',
  profile: 'perfil',
  page: 'pagina',
  item: 'publicacao',
} as const;

/** Limite do contrato para a busca (`publicationListQuerySchema.search`). */
export const SEARCH_MAX = 120;

const STATUS_SLUGS: Record<PublicationStatus, string> = {
  SCHEDULED: 'agendada',
  PROCESSING: 'publicando',
  PUBLISHED: 'publicada',
  PARTIAL: 'com-falhas',
  FAILED: 'com-erro',
  CANCELED: 'cancelada',
};

const DESTINATION_SLUGS: Record<Destination, string> = {
  INSTAGRAM_REELS: 'instagram',
  TIKTOK_VIDEO: 'tiktok',
  FACEBOOK_REELS: 'facebook',
  YOUTUBE_VIDEO: 'youtube',
  YOUTUBE_SHORTS: 'youtube-shorts',
};

export interface LibraryFilters {
  /** Texto procurado no texto-base e no nome do arquivo ('' = sem busca). */
  search: string;
  status: PublicationStatus | null;
  /** Dias de Brasília ("2026-12-02"), inclusive, pela data de criação. */
  from: string | null;
  to: string | null;
  destination: Destination | null;
  profileId: string | null;
}

export interface LibraryView extends LibraryFilters {
  page: number;
  /** Publicação com o detalhe aberto. Pode não ser um id válido: o detalhe mostra "não encontrada". */
  itemId: string | null;
}

export const EMPTY_FILTERS: LibraryFilters = {
  search: '',
  status: null,
  from: null,
  to: null,
  destination: null,
  profileId: null,
};

function fromSlug<T extends string>(
  slugs: Record<T, string>,
  values: readonly T[],
  raw: string | null,
): T | null {
  if (!raw) return null;
  return values.find((value) => slugs[value] === raw.toLowerCase()) ?? null;
}

const dayOrNull = (raw: string | null): string | null =>
  raw && dateOnlySchema.safeParse(raw).success ? raw : null;

export function parseLibraryView(params: URLSearchParams): LibraryView {
  const page = Number(params.get(LIBRARY_PARAMS.page));
  const profile = params.get(LIBRARY_PARAMS.profile);
  const item = params.get(LIBRARY_PARAMS.item)?.trim();
  return {
    search: (params.get(LIBRARY_PARAMS.search) ?? '').trim().slice(0, SEARCH_MAX),
    status: fromSlug(STATUS_SLUGS, PUBLICATION_STATUSES, params.get(LIBRARY_PARAMS.status)),
    from: dayOrNull(params.get(LIBRARY_PARAMS.from)),
    to: dayOrNull(params.get(LIBRARY_PARAMS.to)),
    destination: fromSlug(DESTINATION_SLUGS, DESTINATIONS, params.get(LIBRARY_PARAMS.destination)),
    profileId: profile && idSchema.safeParse(profile).success ? profile : null,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    itemId: item ? item : null,
  };
}

function put(params: URLSearchParams, key: string, value: string | null): void {
  if (value) params.set(key, value);
  else params.delete(key);
}

/**
 * Aplica uma mudança de filtros a partir do endereço atual. Mudar um filtro volta à primeira página (o total
 * muda); parâmetros que não são da Biblioteca são preservados.
 */
export function withFilters(current: URLSearchParams, patch: Partial<LibraryFilters>): URLSearchParams {
  const next = new URLSearchParams(current);
  const filters: LibraryFilters = { ...parseLibraryView(current), ...patch };
  put(next, LIBRARY_PARAMS.search, filters.search.trim().slice(0, SEARCH_MAX) || null);
  put(next, LIBRARY_PARAMS.status, filters.status ? STATUS_SLUGS[filters.status] : null);
  put(next, LIBRARY_PARAMS.from, filters.from);
  put(next, LIBRARY_PARAMS.to, filters.to);
  put(next, LIBRARY_PARAMS.destination, filters.destination ? DESTINATION_SLUGS[filters.destination] : null);
  put(next, LIBRARY_PARAMS.profile, filters.profileId);
  next.delete(LIBRARY_PARAMS.page);
  return next;
}

export function withPage(current: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(current);
  put(next, LIBRARY_PARAMS.page, page > 1 ? String(page) : null);
  return next;
}

/** Abre (id) ou fecha (null) o detalhe, mantendo filtros e página. */
export function withItem(current: URLSearchParams, itemId: string | null): URLSearchParams {
  const next = new URLSearchParams(current);
  put(next, LIBRARY_PARAMS.item, itemId);
  return next;
}

/** Quantos filtros estão ligados (a busca conta como um). */
export function activeFilterCount(filters: LibraryFilters): number {
  return [
    filters.search.trim() !== '',
    filters.status !== null,
    filters.from !== null || filters.to !== null,
    filters.destination !== null,
    filters.profileId !== null,
  ].filter(Boolean).length;
}

/** "/biblioteca?publicacao=<id>": a Biblioteca com o detalhe daquela publicação aberto (RF-23). */
export function libraryItemPath(publicationId: string): string {
  return `${PATHS.library}?${LIBRARY_PARAMS.item}=${encodeURIComponent(publicationId)}`;
}

/** "/biblioteca?status=com-erro&...": a Biblioteca já filtrada. */
export function libraryPath(filters: Partial<LibraryFilters> = {}): string {
  const search = withFilters(new URLSearchParams(), filters).toString();
  return search ? `${PATHS.library}?${search}` : PATHS.library;
}
