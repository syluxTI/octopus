import { DASHBOARD_MAX_DAYS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/app-exception.js';
import { countDays, previousPeriod, resolvePeriod, TREND_POINTS, trendStart } from './dashboard.utils.js';

const TODAY = '2026-12-02';

function rejection(run: () => unknown): AppException {
  try {
    run();
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('esperava uma AppException');
}

describe('countDays', () => {
  it('conta as duas pontas', () => {
    expect(countDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(countDays('2026-12-01', '2026-12-31')).toBe(31);
    expect(countDays('2024-02-01', '2024-03-01')).toBe(30);
  });
});

describe('resolvePeriod', () => {
  it('sem datas: o mês corrente', () => {
    expect(resolvePeriod({}, TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(resolvePeriod({}, '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('só uma das datas: completa com o mês dela', () => {
    expect(resolvePeriod({ from: '2026-11-10' }, TODAY)).toEqual({ from: '2026-11-10', to: '2026-11-30' });
    expect(resolvePeriod({ to: '2026-11-10' }, TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-10' });
  });

  it('as duas datas: exatamente o pedido', () => {
    expect(resolvePeriod({ from: '2026-10-05', to: '2026-11-20' }, TODAY)).toEqual({
      from: '2026-10-05',
      to: '2026-11-20',
    });
  });

  it('recusa período invertido (422, erro de validação no campo `to`)', () => {
    const error = rejection(() => resolvePeriod({ from: '2026-11-20', to: '2026-11-10' }, TODAY));

    expect(error.getStatus()).toBe(422);
    expect(error).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it(`recusa mais de ${DASHBOARD_MAX_DAYS} dias e aceita exatamente o máximo`, () => {
    expect(countDays('2026-01-01', '2027-01-01')).toBe(DASHBOARD_MAX_DAYS);
    expect(resolvePeriod({ from: '2026-01-01', to: '2027-01-01' }, TODAY).to).toBe('2027-01-01');

    const error = rejection(() => resolvePeriod({ from: '2026-01-01', to: '2027-01-02' }, TODAY));
    expect(error.getStatus()).toBe(422);
    expect(error.message).toContain(String(DASHBOARD_MAX_DAYS));
  });
});

describe('previousPeriod', () => {
  it('é o período imediatamente anterior, com o mesmo número de dias', () => {
    expect(previousPeriod({ from: '2026-12-01', to: '2026-12-31' })).toEqual({
      from: '2026-10-31',
      to: '2026-11-30',
    });
    expect(previousPeriod({ from: '2026-12-02', to: '2026-12-02' })).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(previousPeriod({ from: '2026-03-01', to: '2026-03-07' })).toEqual({
      from: '2026-02-22',
      to: '2026-02-28',
    });
  });
});

describe('trendStart', () => {
  it(`são os últimos ${TREND_POINTS} dias do período, ou o período todo se for menor`, () => {
    expect(trendStart({ from: '2026-12-01', to: '2026-12-31' })).toBe('2026-12-18');
    expect(trendStart({ from: '2026-12-25', to: '2026-12-31' })).toBe('2026-12-25');
    expect(trendStart({ from: '2026-12-18', to: '2026-12-31' })).toBe('2026-12-18');
  });
});
