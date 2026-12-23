import { DASHBOARD_MAX_DAYS, type Block } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { blocksFixture, BLOCK_AURORA, BLOCK_CENTRO, profileId } from '@/features/connections/fixtures';
import {
  clearFilters,
  connectedProfiles,
  countDays,
  dashboardSearch,
  hasActiveFilters,
  isPeriodInProgress,
  monthPeriod,
  parseDashboardView,
  profilesFor,
  rangeError,
  rangeFromPeriod,
  shiftMonth,
  toDashboardQuery,
  writeDashboardView,
  type DashboardView,
} from './filters';

const TODAY = '2026-12-02';
const parse = (search: string) => parseDashboardView(new URLSearchParams(search), TODAY);
const DEFAULT_VIEW: DashboardView = {
  period: { mode: 'month', month: '2026-12', from: '2026-12-01', to: '2026-12-31' },
  destination: null,
  blockId: null,
  profileId: null,
  metric: 'views',
  sort: 'views',
};

describe('filtros do Dashboard no endereço', () => {
  it('sem parâmetros vale o mês atual de Brasília, sem outros filtros', () => {
    expect(parse('')).toEqual(DEFAULT_VIEW);
    expect(toDashboardQuery(parse(''))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    // Os números são pedidos só até hoje: a comparação usa o mesmo número de dias.
    expect(toDashboardQuery(parse(''), TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    expect(toDashboardQuery(parse('?mes=2026-11'), TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('lê mês, rede, bloco, perfil, métrica do gráfico e ordenação', () => {
    const view = parse(
      `?mes=2026-02&rede=youtube-shorts&bloco=${BLOCK_AURORA.id}&perfil=${profileId('YOUTUBE')}&metrica=seguidores&ordem=engajamentos`,
    );
    expect(view).toEqual({
      period: { mode: 'month', month: '2026-02', from: '2026-02-01', to: '2026-02-28' },
      destination: 'YOUTUBE_SHORTS',
      blockId: BLOCK_AURORA.id,
      profileId: profileId('YOUTUBE'),
      metric: 'followersGained',
      sort: 'engagements',
    });
    expect(toDashboardQuery(view)).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
      destination: 'YOUTUBE_SHORTS',
      blockId: BLOCK_AURORA.id,
      profileId: profileId('YOUTUBE'),
    });
  });

  it('o intervalo de datas tem prioridade sobre o mês', () => {
    expect(parse('?mes=2026-10&de=2026-11-10&ate=2026-12-02').period).toEqual({
      mode: 'range',
      from: '2026-11-10',
      to: '2026-12-02',
    });
  });

  it.each([
    ['mês que não existe', '?mes=2026-13'],
    ['mês no futuro', '?mes=2027-01'],
    ['intervalo invertido', '?de=2026-12-02&ate=2026-11-10'],
    ['intervalo com uma data só', '?de=2026-11-10'],
    ['data que não existe', '?de=2026-02-30&ate=2026-03-02'],
    ['intervalo acima do limite', '?de=2025-01-01&ate=2026-12-02'],
    ['intervalo que começa no futuro', '?de=2026-12-10&ate=2026-12-20'],
    ['rede, bloco, perfil, métrica e ordem desconhecidos', '?rede=orkut&bloco=1&perfil=abc&metrica=x&ordem=y'],
  ])('ignora %s e fica no padrão', (_name, search) => {
    expect(parse(search)).toEqual(DEFAULT_VIEW);
  });

  it('escreve só o que foge do padrão e preserva parâmetros de outras origens', () => {
    const current = new URLSearchParams('?origem=email&mes=2026-10');
    expect(dashboardSearch(current, DEFAULT_VIEW, TODAY)).toBe('?origem=email');
    expect(dashboardSearch(new URLSearchParams(), DEFAULT_VIEW, TODAY)).toBe('');
    const view: DashboardView = {
      ...DEFAULT_VIEW,
      period: { mode: 'range', from: '2026-11-10', to: '2026-12-02' },
      destination: 'TIKTOK_VIDEO',
      metric: 'engagements',
    };
    const written = writeDashboardView(current, view, TODAY);
    expect(Object.fromEntries(written)).toEqual({
      origem: 'email',
      de: '2026-11-10',
      ate: '2026-12-02',
      rede: 'tiktok',
      metrica: 'engajamentos',
    });
    // ida e volta
    expect(parseDashboardView(written, TODAY)).toEqual(view);
  });

  it('"limpar filtros" volta ao mês atual e mantém a métrica do gráfico e a ordenação', () => {
    const view = parse(`?mes=2026-10&rede=facebook&bloco=${BLOCK_AURORA.id}&metrica=engajamentos&ordem=engajamentos`);
    expect(hasActiveFilters(view, TODAY)).toBe(true);
    const cleared = clearFilters(view, TODAY);
    expect(cleared).toEqual({ ...DEFAULT_VIEW, metric: 'engagements', sort: 'engagements' });
    expect(hasActiveFilters(cleared, TODAY)).toBe(false);
    expect(hasActiveFilters(parse('?metrica=seguidores&ordem=engajamentos'), TODAY)).toBe(false);
    expect(hasActiveFilters(parse('?de=2026-12-01&ate=2026-12-02'), TODAY)).toBe(true);
  });
});

describe('períodos', () => {
  it('troca de mês atravessa a virada de ano', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthPeriod('2024-02')).toEqual({ mode: 'month', month: '2024-02', from: '2024-02-01', to: '2024-02-29' });
  });

  it('conta os dias com as duas pontas', () => {
    expect(countDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(countDays('2026-12-01', '2026-12-31')).toBe(31);
    expect(countDays('2025-12-02', '2026-12-02')).toBe(DASHBOARD_MAX_DAYS);
  });

  it('explica por que um intervalo não pode ser aplicado', () => {
    expect(rangeError('2026-11-10', '2026-12-02', TODAY)).toBeNull();
    expect(rangeError('2025-12-02', '2026-12-02', TODAY)).toBeNull();
    expect(rangeError('', '2026-12-02', TODAY)).toBe('Informe as duas datas.');
    expect(rangeError('2026-12-02', '2026-12-01', TODAY)).toBe('A data inicial deve ser anterior à final.');
    expect(rangeError('2026-12-03', '2026-12-04', TODAY)).toBe('O período não pode começar no futuro.');
    expect(rangeError('2025-12-01', '2026-12-02', TODAY)).toBe(`O período máximo é de ${DASHBOARD_MAX_DAYS} dias.`);
  });

  it('ao passar de mês para intervalo, corta os dias que ainda não chegaram', () => {
    expect(rangeFromPeriod(monthPeriod('2026-12'), TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    expect(rangeFromPeriod(monthPeriod('2026-11'), TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(isPeriodInProgress(monthPeriod('2026-12'), TODAY)).toBe(true);
    expect(isPeriodInProgress(monthPeriod('2026-11'), TODAY)).toBe(false);
  });
});

describe('perfis do filtro', () => {
  const blocks: Block[] = blocksFixture();

  it('lista os perfis conectados de todos os blocos', () => {
    expect(connectedProfiles(blocks).map((profile) => `${profile.network}:${profile.name}`)).toEqual([
      'FACEBOOK:Clínica Aurora',
      'FACEBOOK:Aurora Estética',
      'INSTAGRAM:Clínica Aurora',
      'YOUTUBE:Canal Aurora',
    ]);
  });

  it('o perfil depende do bloco e da rede escolhidos', () => {
    const names = (filters: Parameters<typeof profilesFor>[1]) => profilesFor(blocks, filters).map((profile) => profile.name);
    expect(names({ blockId: BLOCK_CENTRO.id, destination: null })).toEqual([]);
    expect(names({ blockId: BLOCK_AURORA.id, destination: 'FACEBOOK_REELS' })).toEqual(['Clínica Aurora', 'Aurora Estética']);
    // o canal do YouTube atende os dois destinos
    expect(names({ blockId: null, destination: 'YOUTUBE_SHORTS' })).toEqual(['Canal Aurora']);
    expect(names({ blockId: null, destination: 'YOUTUBE_VIDEO' })).toEqual(['Canal Aurora']);
    expect(names({ blockId: null, destination: 'TIKTOK_VIDEO' })).toEqual([]);
  });
});
