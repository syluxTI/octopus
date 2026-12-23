import { addDays, DASHBOARD_MAX_DAYS, monthRange, type Period } from '@octopus/shared';
import { AppException } from '../../common/app-exception.js';

/** Funções puras do Dashboard: período da consulta, período anterior e janela do micrográfico. */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Pontos do micrográfico de visualizações por destino (`trend`). */
export const TREND_POINTS = 14;

/** Quantos dias de calendário há de `from` a `to`, contando os dois. */
export function countDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

/**
 * Período da consulta, em dias de Brasília (inclusive nas duas pontas):
 *   sem `from` e sem `to`   o mês de `today`
 *   só `from`               de `from` até o fim do mês dele
 *   só `to`                 do começo do mês de `to` até ele
 * Recusa (422) período invertido ou com mais de DASHBOARD_MAX_DAYS dias.
 */
export function resolvePeriod(query: { from?: string; to?: string }, today: string): Period {
  const period: Period =
    query.from && query.to
      ? { from: query.from, to: query.to }
      : query.from
        ? { from: query.from, to: monthRange(query.from).to }
        : query.to
          ? { from: monthRange(query.to).from, to: query.to }
          : monthRange(today);

  if (period.from > period.to) {
    const message = 'O início do período deve ser anterior ao fim';
    throw new AppException('VALIDATION_ERROR', 422, message, { details: [{ path: 'to', message }] });
  }
  if (countDays(period.from, period.to) > DASHBOARD_MAX_DAYS) {
    const message = `O período pode ter no máximo ${DASHBOARD_MAX_DAYS} dias`;
    throw new AppException('VALIDATION_ERROR', 422, message, { details: [{ path: 'to', message }] });
  }
  return period;
}

/** Período imediatamente anterior, com o mesmo número de dias. */
export function previousPeriod(period: Period): Period {
  const days = countDays(period.from, period.to);
  return { from: addDays(period.from, -days), to: addDays(period.from, -1) };
}

/** Primeiro dia do micrográfico: os últimos `TREND_POINTS` dias do período (ou o período todo, se for menor). */
export function trendStart(period: Period): string {
  const start = addDays(period.to, -(TREND_POINTS - 1));
  return start > period.from ? start : period.from;
}
