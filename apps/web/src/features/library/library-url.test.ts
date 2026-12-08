import { describe, expect, it } from 'vitest';
import {
  activeFilterCount,
  EMPTY_FILTERS,
  libraryItemPath,
  libraryPath,
  parseLibraryView,
  withFilters,
  withItem,
  withPage,
} from './library-url';
import { checkSchedule, scheduleFieldsOf } from './schedule';

const PROFILE = 'a0000000-0000-4000-8000-000000000001';
const ITEM = 'd0000000-0000-4000-8000-000000000001';
const params = (search: string): URLSearchParams => new URLSearchParams(search);

describe('endereço da Biblioteca', () => {
  it('lê busca, filtros, página e item do endereço', () => {
    const view = parseLibraryView(
      params(
        `busca=%20promo%20&status=com-erro&de=2026-11-01&ate=2026-11-30&rede=youtube-shorts&perfil=${PROFILE}&pagina=3&publicacao=${ITEM}`,
      ),
    );
    expect(view).toEqual({
      search: 'promo',
      status: 'FAILED',
      from: '2026-11-01',
      to: '2026-11-30',
      destination: 'YOUTUBE_SHORTS',
      profileId: PROFILE,
      page: 3,
      itemId: ITEM,
    });
  });

  it('valor desconhecido ou malformado vale como "sem filtro"', () => {
    const view = parseLibraryView(
      params('status=inventado&de=01/11/2026&ate=2026-13-45&rede=orkut&perfil=abc&pagina=-2&publicacao='),
    );
    expect(view).toEqual({ ...EMPTY_FILTERS, page: 1, itemId: null });
    expect(parseLibraryView(params('pagina=2.5')).page).toBe(1);
    expect(parseLibraryView(params('status=AGENDADA')).status).toBe('SCHEDULED');
  });

  it('o item do endereço é mantido mesmo sem ser um id (o detalhe explica que não existe)', () => {
    expect(parseLibraryView(params('publicacao=qualquer-coisa')).itemId).toBe('qualquer-coisa');
  });

  it('mudar um filtro volta à primeira página e preserva o resto', () => {
    const next = withFilters(params(`busca=promo&pagina=4&publicacao=${ITEM}&outro=1`), { status: 'SCHEDULED' });
    expect(next.toString()).toBe(`busca=promo&publicacao=${ITEM}&outro=1&status=agendada`);
    expect(withFilters(next, { status: null, search: '  ' }).toString()).toBe(`publicacao=${ITEM}&outro=1`);
  });

  it('limpar todos os filtros tira só os parâmetros de filtro', () => {
    const next = withFilters(
      params(`busca=a&status=publicada&de=2026-11-01&ate=2026-11-02&rede=tiktok&perfil=${PROFILE}&pagina=2`),
      EMPTY_FILTERS,
    );
    expect(next.toString()).toBe('');
  });

  it('página 1 não aparece no endereço; abrir e fechar o item mantém filtros e página', () => {
    expect(withPage(params('status=publicada'), 2).toString()).toBe('status=publicada&pagina=2');
    expect(withPage(params('status=publicada&pagina=2'), 1).toString()).toBe('status=publicada');
    const open = withItem(params('status=publicada&pagina=2'), ITEM);
    expect(open.toString()).toBe(`status=publicada&pagina=2&publicacao=${ITEM}`);
    expect(withItem(open, null).toString()).toBe('status=publicada&pagina=2');
  });

  it('conta os filtros ligados (o intervalo de datas conta como um)', () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(
      activeFilterCount({ ...EMPTY_FILTERS, search: 'a', from: '2026-11-01', to: '2026-11-30', status: 'FAILED' }),
    ).toBe(3);
  });

  it('monta os caminhos que as outras telas usam', () => {
    expect(libraryItemPath(ITEM)).toBe(`/biblioteca?publicacao=${ITEM}`);
    expect(libraryPath()).toBe('/biblioteca');
    expect(libraryPath({ status: 'FAILED', destination: 'TIKTOK_VIDEO' })).toBe(
      '/biblioteca?status=com-erro&rede=tiktok',
    );
  });
});

describe('data e hora do agendamento (Brasília)', () => {
  /** 02/12/2026 às 12:00 em Brasília. */
  const NOW = Date.parse('2026-12-02T15:00:00.000Z');

  it('preenche os campos com o dia e a hora de Brasília do instante', () => {
    expect(scheduleFieldsOf('2026-12-03T12:00:00.000Z')).toEqual({ day: '2026-12-03', time: '09:00' });
    // 01:30 UTC ainda é o dia anterior em Brasília.
    expect(scheduleFieldsOf('2026-12-04T01:30:00.000Z')).toEqual({ day: '2026-12-03', time: '22:30' });
  });

  it('converte dia e hora de Brasília para o instante enviado', () => {
    const check = checkSchedule({ day: '2026-12-05', time: '18:30' }, NOW);
    expect(check).toEqual({
      instant: new Date('2026-12-05T21:30:00.000Z'),
      dayError: undefined,
      timeError: undefined,
    });
  });

  it('aponta o campo que falta ou está errado', () => {
    expect(checkSchedule({ day: '', time: '' }, NOW)).toEqual({
      instant: null,
      dayError: 'Informe a data.',
      timeError: 'Informe a hora.',
    });
    expect(checkSchedule({ day: '05/12/2026', time: '9h' }, NOW)).toMatchObject({
      instant: null,
      dayError: 'Data inválida.',
      timeError: 'Hora inválida.',
    });
  });

  it('recusa dia que já passou e horário que já passou hoje', () => {
    expect(checkSchedule({ day: '2026-12-01', time: '09:00' }, NOW)).toMatchObject({
      instant: null,
      dayError: 'Escolha hoje ou uma data futura.',
    });
    expect(checkSchedule({ day: '2026-12-02', time: '11:59' }, NOW)).toEqual({
      instant: null,
      dayError: undefined,
      timeError: 'Esse horário já passou: agora são 12:00 em Brasília.',
    });
    // Exatamente agora também não serve: precisa estar no futuro.
    expect(checkSchedule({ day: '2026-12-02', time: '12:00' }, NOW).instant).toBeNull();
    expect(checkSchedule({ day: '2026-12-02', time: '12:01' }, NOW).instant).toEqual(
      new Date('2026-12-02T15:01:00.000Z'),
    );
  });
});
