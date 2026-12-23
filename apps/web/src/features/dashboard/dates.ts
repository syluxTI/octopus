import { addDays, APP_TIMEZONE, appDateTimeToUtc, appDay } from '@octopus/shared';
import { formatDate, formatShortDate, formatTime } from '@/design-system';

/** Datas do Dashboard: os filtros trafegam como dias de calendário de Brasília ("2026-12-02"). */

/** Instante (meio-dia em Brasília) de um dia de calendário, para os formatadores de data. */
export const dayToDate = (day: string): Date => appDateTimeToUtc(day, '12:00');

const monthFormatter = new Intl.DateTimeFormat('pt-BR', { timeZone: APP_TIMEZONE, month: 'long', year: 'numeric' });
const partsFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: APP_TIMEZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** "dezembro de 2026" a partir de "2026-12". */
export function formatMonth(month: string): string {
  return monthFormatter.format(dayToDate(`${month}-01`));
}

/** "2 de dez." */
export function formatDay(day: string): string {
  return formatShortDate(dayToDate(day));
}

function dayParts(day: string): { day: string; month: string; year: string } {
  const parts = partsFormatter.formatToParts(dayToDate(day));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return { day: get('day'), month: get('month'), year: get('year') };
}

/**
 * Período por extenso, sem repetir o que as duas pontas têm em comum:
 * "1 a 31 de dez. de 2026" · "31 de out. a 30 de nov. de 2026" · "15 de dez. de 2025 a 14 de jan. de 2026".
 */
export function formatPeriod(from: string, to: string): string {
  const start = dayParts(from);
  const end = dayParts(to);
  const endText = `${end.day} de ${end.month} de ${end.year}`;
  if (from === to) return endText;
  if (start.year !== end.year) return `${start.day} de ${start.month} de ${start.year} a ${endText}`;
  if (start.month !== end.month) return `${start.day} de ${start.month} a ${endText}`;
  return `${start.day} a ${endText}`;
}

/** Rótulo curto do eixo do gráfico: "02/12"; com o ano ("02/12/26") quando o período cruza a virada de ano. */
export function formatAxisDay(day: string, withYear: boolean): string {
  const short = `${day.slice(8, 10)}/${day.slice(5, 7)}`;
  return withYear ? `${short}/${day.slice(2, 4)}` : short;
}

/** "Atualizado às 11:42" (hoje), "Atualizado ontem às 11:42" ou "Atualizado em 30/11/2026 às 11:42". */
export function formatUpdatedAt(updatedAt: string, now: Date | number = Date.now()): string {
  const day = appDay(updatedAt);
  const today = appDay(now);
  if (day === today) return `Atualizado às ${formatTime(updatedAt)}`;
  if (day === addDays(today, -1)) return `Atualizado ontem às ${formatTime(updatedAt)}`;
  return `Atualizado em ${formatDate(updatedAt)} às ${formatTime(updatedAt)}`;
}
