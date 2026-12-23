import {
  DASHBOARD_MAX_DAYS,
  dateOnlySchema,
  idSchema,
  monthRange,
  type Block,
  type DashboardQuery,
  type Destination,
  type Profile,
} from '@octopus/shared';

/**
 * Filtros do Dashboard (RF-02, RF-04) e a tradução deles para o endereço e para a consulta da API.
 *
 * No endereço (tudo opcional; sem nada = mês atual de Brasília, todas as redes, blocos e perfis):
 *   ?mes=2026-11                      um mês inteiro
 *   ?de=2026-11-10&ate=2026-12-02     intervalo livre (até DASHBOARD_MAX_DAYS dias)
 *   &rede=instagram|tiktok|facebook|youtube|youtube-shorts
 *   &bloco=<id>  &perfil=<id>
 *   &metrica=engajamentos|seguidores  métrica do gráfico diário (padrão: visualizações)
 *   &ordem=engajamentos               ordem dos melhores vídeos (padrão: visualizações)
 * Valor inválido ou fora do limite é ignorado (vale o padrão): um endereço antigo ou digitado à mão nunca
 * derruba a tela.
 */

export const DASHBOARD_PARAMS = {
  month: 'mes',
  from: 'de',
  to: 'ate',
  destination: 'rede',
  block: 'bloco',
  profile: 'perfil',
  metric: 'metrica',
  sort: 'ordem',
} as const;

export const DESTINATION_SLUGS: Record<Destination, string> = {
  INSTAGRAM_REELS: 'instagram',
  TIKTOK_VIDEO: 'tiktok',
  FACEBOOK_REELS: 'facebook',
  YOUTUBE_VIDEO: 'youtube',
  YOUTUBE_SHORTS: 'youtube-shorts',
};

/** Métrica do gráfico diário (campos de `TimeseriesDay`). */
export const CHART_METRICS = ['views', 'engagements', 'followersGained'] as const;
export type ChartMetric = (typeof CHART_METRICS)[number];
const CHART_METRIC_SLUGS: Record<ChartMetric, string> = {
  views: 'visualizacoes',
  engagements: 'engajamentos',
  followersGained: 'seguidores',
};

/** Ordenações que o contrato oferece para os melhores vídeos. */
export const TOP_VIDEO_SORTS = ['views', 'engagements'] as const;
export type TopVideosSort = (typeof TOP_VIDEO_SORTS)[number];
const SORT_SLUGS: Record<TopVideosSort, string> = { views: 'visualizacoes', engagements: 'engajamentos' };

export type DashboardPeriod =
  /** Um mês inteiro ("2026-12"), do dia 1 ao último. */
  | { mode: 'month'; month: string; from: string; to: string }
  /** Intervalo livre, inclusive nas duas pontas. */
  | { mode: 'range'; from: string; to: string };

export interface DashboardView {
  period: DashboardPeriod;
  destination: Destination | null;
  blockId: string | null;
  profileId: string | null;
  metric: ChartMetric;
  sort: TopVideosSort;
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Mês ("2026-12") de um dia de calendário. */
export const monthOf = (day: string): string => day.slice(0, 7);

export function monthPeriod(month: string): DashboardPeriod {
  return { mode: 'month', month, ...monthRange(`${month}-01`) };
}

/** Soma meses a um mês: shiftMonth("2026-12", 1) = "2027-01". */
export function shiftMonth(month: string, amount: number): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (index ?? 1) - 1 + amount, 1)).toISOString().slice(0, 7);
}

/** Quantos dias tem o intervalo, contando as duas pontas. */
export function countDays(from: string, to: string): number {
  const toUtc = (day: string) => {
    const [year, month, date] = day.split('-').map(Number);
    return Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
  };
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000) + 1;
}

const isDay = (value: string | null): value is string => value !== null && dateOnlySchema.safeParse(value).success;

/** Por que um intervalo não pode ser aplicado (mensagem para o campo), ou null se pode. */
export function rangeError(from: string, to: string, today: string): string | null {
  if (!isDay(from) || !isDay(to)) return 'Informe as duas datas.';
  if (from > to) return 'A data inicial deve ser anterior à final.';
  if (from > today) return 'O período não pode começar no futuro.';
  if (countDays(from, to) > DASHBOARD_MAX_DAYS) return `O período máximo é de ${DASHBOARD_MAX_DAYS} dias.`;
  return null;
}

/** Intervalo inicial ao trocar de "mês" para "intervalo": o período em uso, sem os dias que ainda não chegaram. */
export function rangeFromPeriod(period: DashboardPeriod, today: string): { from: string; to: string } {
  const to = period.to > today ? today : period.to;
  return { from: period.from > to ? to : period.from, to };
}

function findBySlug<T extends string>(slugs: Record<T, string>, value: string | null): T | null {
  if (value === null) return null;
  const entry = (Object.entries(slugs) as [T, string][]).find(([, slug]) => slug === value);
  return entry ? entry[0] : null;
}

const readId = (value: string | null): string | null => (value && idSchema.safeParse(value).success ? value : null);

/** Lê os filtros do endereço. `today` = hoje no calendário de Brasília (`appDay`). */
export function parseDashboardView(params: URLSearchParams, today: string): DashboardView {
  const currentMonth = monthOf(today);
  const from = params.get(DASHBOARD_PARAMS.from);
  const to = params.get(DASHBOARD_PARAMS.to);
  const month = params.get(DASHBOARD_PARAMS.month);

  let period: DashboardPeriod;
  if (from !== null && to !== null && rangeError(from, to, today) === null) {
    period = { mode: 'range', from, to };
  } else if (month !== null && MONTH_PATTERN.test(month) && month <= currentMonth) {
    period = monthPeriod(month);
  } else {
    period = monthPeriod(currentMonth);
  }

  return {
    period,
    destination: findBySlug(DESTINATION_SLUGS, params.get(DASHBOARD_PARAMS.destination)),
    blockId: readId(params.get(DASHBOARD_PARAMS.block)),
    profileId: readId(params.get(DASHBOARD_PARAMS.profile)),
    metric: findBySlug(CHART_METRIC_SLUGS, params.get(DASHBOARD_PARAMS.metric)) ?? 'views',
    sort: findBySlug(SORT_SLUGS, params.get(DASHBOARD_PARAMS.sort)) ?? 'views',
  };
}

/**
 * Escreve os filtros no endereço, sem os que estão no padrão e sempre na mesma ordem (o mesmo recorte gera o
 * mesmo endereço). Parâmetros de outras origens são preservados.
 */
export function writeDashboardView(current: URLSearchParams, view: DashboardView, today: string): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const key of Object.values(DASHBOARD_PARAMS)) next.delete(key);
  const put = (key: string, value: string | null) => {
    if (value !== null) next.set(key, value);
  };
  const { period } = view;
  put(DASHBOARD_PARAMS.month, period.mode === 'month' && period.month !== monthOf(today) ? period.month : null);
  put(DASHBOARD_PARAMS.from, period.mode === 'range' ? period.from : null);
  put(DASHBOARD_PARAMS.to, period.mode === 'range' ? period.to : null);
  put(DASHBOARD_PARAMS.destination, view.destination ? DESTINATION_SLUGS[view.destination] : null);
  put(DASHBOARD_PARAMS.block, view.blockId);
  put(DASHBOARD_PARAMS.profile, view.profileId);
  put(DASHBOARD_PARAMS.metric, view.metric === 'views' ? null : CHART_METRIC_SLUGS[view.metric]);
  put(DASHBOARD_PARAMS.sort, view.sort === 'views' ? null : SORT_SLUGS[view.sort]);
  return next;
}

/** Endereço do Dashboard com os filtros dados (para links). */
export function dashboardSearch(current: URLSearchParams, view: DashboardView, today: string): string {
  const search = writeDashboardView(current, view, today).toString();
  return search ? `?${search}` : '';
}

/** Há filtro além do padrão? (Decide se "Limpar filtros" aparece; métrica do gráfico e ordenação não contam.) */
export function hasActiveFilters(view: DashboardView, today: string): boolean {
  return (
    view.period.mode === 'range' ||
    view.period.month !== monthOf(today) ||
    view.destination !== null ||
    view.blockId !== null ||
    view.profileId !== null
  );
}

/** A mesma visão sem filtros: mês atual, todas as redes, blocos e perfis. */
export function clearFilters(view: DashboardView, today: string): DashboardView {
  return { ...view, period: monthPeriod(monthOf(today)), destination: null, blockId: null, profileId: null };
}

/**
 * Consulta das rotas (`dashboardQuerySchema`): o período vai sempre explícito. Com `until` (hoje), o período termina
 * no máximo nesse dia: é como os NÚMEROS são pedidos, porque a API compara com o período imediatamente anterior DE
 * MESMO TAMANHO — o mês atual inteiro compararia dois dias de dezembro com trinta e um de novembro e mostraria uma
 * queda que não existe. O gráfico e os melhores vídeos pedem o período como escolhido (o gráfico mostra o mês todo).
 */
export function toDashboardQuery(view: DashboardView, until?: string): DashboardQuery {
  const { from, to } = until === undefined ? view.period : rangeFromPeriod(view.period, until);
  return {
    from,
    to,
    ...(view.destination ? { destination: view.destination } : {}),
    ...(view.blockId ? { blockId: view.blockId } : {}),
    ...(view.profileId ? { profileId: view.profileId } : {}),
  };
}

/** O período ainda tem dias por vir? (Os números vão só até hoje, e a comparação usa o mesmo número de dias.) */
export const isPeriodInProgress = (period: DashboardPeriod, today: string): boolean => period.to > today;

// ── Perfis (filtro de perfil) ────────────────────────────────────────────────
/** Perfis conectados de todos os blocos (GET /blocks já traz os perfis de cada conexão). */
export function connectedProfiles(blocks: readonly Block[]): Profile[] {
  return blocks.flatMap((block) => block.connections.flatMap((connection) => connection.profiles));
}

/** Perfis que cabem nos filtros de bloco e de rede escolhidos. */
export function profilesFor(
  blocks: readonly Block[],
  filters: Pick<DashboardView, 'blockId' | 'destination'>,
): Profile[] {
  return connectedProfiles(blocks).filter(
    (profile) =>
      (filters.blockId === null || profile.blockId === filters.blockId) &&
      (filters.destination === null || profile.destinations.includes(filters.destination)),
  );
}
