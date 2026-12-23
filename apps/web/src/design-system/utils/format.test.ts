import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatCompact,
  formatCountdown,
  formatDate,
  formatDateTime,
  formatLongDate,
  formatNumber,
  formatPercent,
  formatRelativeDateTime,
  formatShortDate,
  formatTime,
  initialsOf,
  joinNumber,
  pluralize,
  splitCompact,
  splitNumber,
  splitPercent,
  type SplitNumber,
} from './format';

/** Espaços inseparáveis do Intl viram espaço comum para comparar. */
const plain = (text: string | undefined) => text?.replace(/[\u00a0\u202f]/g, ' ');
const parts = (split: SplitNumber) => [split.integer, plain(split.fraction)];

describe('números em pt-BR separados em inteiro e fração', () => {
  it('abrevia milhares e milhões: o inteiro em destaque, o resto pequeno', () => {
    expect(parts(splitCompact(137_036))).toEqual(['137', ',0 mil']);
    expect(parts(splitCompact(9_400))).toEqual(['9', ',4 mil']);
    expect(parts(splitCompact(2_400_000))).toEqual(['2', ',4 mi']);
    expect(plain(formatCompact(137_036))).toBe('137,0 mil');
  });

  it('abaixo de mil não abrevia', () => {
    expect(splitCompact(832)).toEqual({ integer: '832' });
    expect(splitCompact(0)).toEqual({ integer: '0' });
    expect(parts(splitCompact(48, { unit: 'vídeos' }))).toEqual(['48', ' vídeos']);
  });

  it('usa ponto de milhar e vírgula decimal', () => {
    expect(splitNumber(1286)).toEqual({ integer: '1.286' });
    expect(splitNumber(1234.5, { decimals: 1 })).toEqual({ integer: '1.234', fraction: ',5' });
    expect(formatNumber(1_234_567)).toBe('1.234.567');
    expect(formatNumber(3.14159, 2)).toBe('3,14');
  });

  it('percentual: 9 + "%"', () => {
    expect(splitPercent(9)).toEqual({ integer: '9', fraction: '%' });
    expect(splitPercent(12.5, 1)).toEqual({ integer: '12', fraction: ',5%' });
    expect(formatPercent(100)).toBe('100%');
  });

  it('números negativos mantêm o sinal junto do inteiro', () => {
    expect(splitNumber(-12).integer).toBe('−12');
  });

  it('joinNumber devolve o texto único para leitores de tela', () => {
    expect(joinNumber({ integer: '9', fraction: '%' })).toBe('9%');
    expect(joinNumber({ prefix: 'R$', integer: '1.250', fraction: ',00' })).toBe('R$ 1.250,00');
  });

  it('pluralize escolhe singular ou plural', () => {
    expect(pluralize(1, 'usuário', 'usuários')).toBe('1 usuário');
    expect(pluralize(0, 'usuário', 'usuários')).toBe('0 usuários');
    expect(pluralize(1500, 'perfil', 'perfis')).toBe('1.500 perfis');
  });
});

describe('datas sempre no horário de Brasília', () => {
  // 02/12/2026 20:30 UTC = 17:30 em Brasília
  const instant = '2026-12-02T20:30:00.000Z';

  it('formata data, hora e data com hora', () => {
    expect(formatDate(instant)).toBe('02/12/2026');
    expect(formatTime(instant)).toBe('17:30');
    expect(formatDateTime(instant)).toBe('02/12/2026 às 17:30');
    expect(formatShortDate(instant)).toBe('2 de dez.');
    expect(formatLongDate(instant)).toBe('2 de dezembro de 2026');
  });

  it('a virada do dia segue Brasília, não o UTC', () => {
    // 01:30 UTC do dia 3 ainda é dia 2 (22:30) em Brasília
    expect(formatDate('2026-12-03T01:30:00.000Z')).toBe('02/12/2026');
    expect(formatTime('2026-12-03T01:30:00.000Z')).toBe('22:30');
    // 03:00 UTC já é meia-noite do dia 3
    expect(formatDateTime('2026-12-03T03:00:00.000Z')).toBe('03/12/2026 às 00:00');
  });

  it('aceita Date e número', () => {
    expect(formatDate(new Date(instant))).toBe('02/12/2026');
    expect(formatTime(new Date(instant).getTime())).toBe('17:30');
  });

  it('hoje, ontem ou a data completa', () => {
    const now = '2026-12-03T02:00:00.000Z'; // 02/12 23:00 em Brasília
    expect(formatRelativeDateTime(instant, now)).toBe('hoje às 17:30');
    expect(formatRelativeDateTime('2026-12-01T12:12:00.000Z', now)).toBe('ontem às 09:12');
    expect(formatRelativeDateTime('2026-11-11T22:05:00.000Z', now)).toBe('11/11/2026 às 19:05');
  });
});

describe('outros formatos', () => {
  it('contagem regressiva m:ss', () => {
    expect(formatCountdown(299)).toBe('4:59');
    expect(formatCountdown(60)).toBe('1:00');
    expect(formatCountdown(5)).toBe('0:05');
    expect(formatCountdown(0.2)).toBe('0:01');
    expect(formatCountdown(-3)).toBe('0:00');
  });

  it('tamanho de arquivo', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2 MB');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(1024 ** 3 * 4)).toBe('4 GB');
  });

  it('iniciais do nome', () => {
    expect(initialsOf('Maria Clara Souza')).toBe('MS');
    expect(initialsOf('  octopus ')).toBe('O');
    expect(initialsOf('')).toBe('?');
    expect(initialsOf('émerson silva')).toBe('ÉS');
    // complemento entre parênteses e pontuação não viram inicial
    expect(initialsOf('Gustavo Pereira (simulação)')).toBe('GP');
    expect(initialsOf('Academia Movimento (simulação)')).toBe('AM');
    expect(initialsOf('Loja — Centro')).toBe('LC');
    expect(initialsOf('@docesdaana')).toBe('D');
    expect(initialsOf('(apenas complemento)')).toBe('AC');
    expect(initialsOf('— ( )')).toBe('?');
    expect(initialsOf('3 Irmãos Pizzaria')).toBe('3P');
  });
});
