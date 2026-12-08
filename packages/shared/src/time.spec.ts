import { describe, expect, it } from 'vitest';
import { addDays, appDateTimeToUtc, appDay, appDayRange, appOffsetMinutes, daysBetween, monthRange } from './time.js';

describe('tempo em horário de Brasília', () => {
  it('converte data e hora de Brasília para UTC (UTC−3)', () => {
    expect(appDateTimeToUtc('2026-12-02', '17:30').toISOString()).toBe('2026-12-02T20:30:00.000Z');
    expect(appDateTimeToUtc('2026-12-31', '23:00').toISOString()).toBe('2027-01-01T02:00:00.000Z');
  });

  it('informa o dia de Brasília de um instante em UTC', () => {
    // 01:30 UTC ainda é o dia anterior em Brasília.
    expect(appDay('2026-12-03T01:30:00.000Z')).toBe('2026-12-02');
    expect(appDay('2026-12-03T03:00:00.000Z')).toBe('2026-12-03');
  });

  it('devolve o deslocamento do fuso em minutos', () => {
    expect(appOffsetMinutes('2026-12-02T12:00:00.000Z')).toBe(-180);
  });

  it('delimita um dia de Brasília em UTC', () => {
    const { start, end } = appDayRange('2026-12-02');
    expect(start.toISOString()).toBe('2026-12-02T03:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-03T03:00:00.000Z');
  });

  it('soma dias atravessando mês e ano', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('calcula o intervalo do mês e a lista de dias', () => {
    expect(monthRange('2026-12-02')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthRange('2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(daysBetween('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });
});
