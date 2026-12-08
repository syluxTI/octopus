import { describe, expect, it } from 'vitest';
import { MetricsTuning } from './metrics.tuning.js';
import {
  appDayDate,
  type CadenceOptions,
  dailyGain,
  nextCollectionAt,
  pastCollectWindow,
} from './metrics.utils.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PUBLISHED = new Date('2026-11-10T15:00:00.000Z');
const at = (ms: number): Date => new Date(PUBLISHED.getTime() + ms);

/** A cadência de produção: 1 h no primeiro dia, 6 h até o 7º dia, depois diária. */
const options: CadenceOptions = {
  cadence: new MetricsTuning().cadence,
  minGapRatio: new MetricsTuning().minGapRatio,
  collectDays: 30,
};
const next = (ageMs: number, overrides: Partial<CadenceOptions> = {}): number | null => {
  const result = nextCollectionAt(PUBLISHED, at(ageMs), { ...options, ...overrides });
  return result ? result.getTime() - PUBLISHED.getTime() : null;
};

describe('nextCollectionAt', () => {
  it('primeiro dia: de hora em hora, em múltiplos contados da publicação', () => {
    expect(next(0)).toBe(HOUR);
    expect(next(10 * 60_000)).toBe(HOUR);
    expect(next(HOUR + 5_000)).toBe(2 * HOUR);
    expect(next(5 * HOUR + 20 * 60_000)).toBe(6 * HOUR);
  });

  it('coleta atrasada não empurra as seguintes; se o próximo horário está perto demais, vale o seguinte', () => {
    // 1h29 depois: o horário das 2h ainda está a mais de meia hora → vale.
    expect(next(HOUR + 29 * 60_000)).toBe(2 * HOUR);
    // 1h40 depois: faltam 20 min (< metade do intervalo) → pula para as 3h.
    expect(next(HOUR + 40 * 60_000)).toBe(3 * HOUR);
  });

  it('do 2º ao 7º dia: a cada 6 horas; depois, uma vez por dia na hora da publicação', () => {
    expect(next(DAY)).toBe(DAY + 6 * HOUR);
    expect(next(3 * DAY + HOUR)).toBe(3 * DAY + 6 * HOUR);
    expect(next(7 * DAY)).toBe(8 * DAY);
    expect(next(10 * DAY + 2 * HOUR)).toBe(11 * DAY);
  });

  it('termina depois de `collectDays`: a última coleta é a do último dia, e depois dela null', () => {
    expect(next(28 * DAY + HOUR)).toBe(29 * DAY);
    expect(next(29 * DAY + HOUR)).toBe(30 * DAY);
    expect(next(30 * DAY)).toBeNull();
    expect(next(45 * DAY)).toBeNull();
    expect(next(2 * DAY, { collectDays: 2 })).toBeNull();
    expect(next(DAY + HOUR, { collectDays: 2 })).toBe(DAY + 6 * HOUR);
  });

  it('relógio antes da publicação conta como idade zero; cadência vazia ou inválida não agenda', () => {
    expect(next(-5 * HOUR)).toBe(HOUR);
    expect(next(0, { cadence: [] })).toBeNull();
    expect(next(0, { cadence: [{ untilAgeSeconds: Infinity, everySeconds: 0 }] })).toBeNull();
  });
});

describe('pastCollectWindow', () => {
  it('só depois de `collectDays` completos', () => {
    expect(pastCollectWindow(PUBLISHED, at(30 * DAY), 30)).toBe(false);
    expect(pastCollectWindow(PUBLISHED, at(30 * DAY + 1), 30)).toBe(true);
  });
});

describe('appDayDate', () => {
  it('é o dia de Brasília, não o dia UTC', () => {
    // 02h UTC do dia 11 ainda é dia 10 em Brasília (UTC−3).
    expect(appDayDate(new Date('2026-11-11T02:00:00.000Z')).toISOString()).toBe('2026-11-10T00:00:00.000Z');
    expect(appDayDate(new Date('2026-11-11T03:00:00.000Z')).toISOString()).toBe('2026-11-11T00:00:00.000Z');
  });
});

describe('dailyGain', () => {
  it('é o acumulado menos o que já foi contado nos dias anteriores', () => {
    expect(dailyGain(150, 100)).toBe(50);
    expect(dailyGain(100, 0)).toBe(100);
    expect(dailyGain(100, 100)).toBe(0);
  });

  it('métrica que a rede não forneceu: ganho zero; acumulado que cai: ganho negativo', () => {
    expect(dailyGain(null, 80)).toBe(0);
    expect(dailyGain(90, 100)).toBe(-10);
  });
});
