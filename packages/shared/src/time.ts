/**
 * Tempo no Octopus (RNF-05): datas gravadas e trafegadas em UTC; tudo que o usuário vê, agenda e agrupa por
 * "dia" é no horário de Brasília. Funções puras, sem dependência de Node ou de navegador (usam Intl).
 */

export const APP_TIMEZONE = 'America/Sao_Paulo';

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia no calendário de Brasília ("2026-12-02") de um instante. */
export function appDay(instant: Date | string | number): string {
  return dayFormatter.format(new Date(instant));
}

/** Deslocamento do fuso de Brasília em relação ao UTC, em minutos, naquele instante (hoje −180). */
export function appOffsetMinutes(instant: Date | string | number): number {
  const date = new Date(instant);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/**
 * Instante (UTC) correspondente a uma data e hora "de parede" em Brasília.
 * `day` = "2026-12-02", `time` = "17:30" (ou "17:30:00").
 */
export function appDateTimeToUtc(day: string, time = '00:00'): Date {
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute, second] = time.split(':').map(Number);
  const guess = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1, hour ?? 0, minute ?? 0, second ?? 0);
  // O deslocamento é o do próprio instante procurado; duas passadas cobrem a virada de regra de fuso.
  let result = guess - appOffsetMinutes(guess) * 60_000;
  result = guess - appOffsetMinutes(result) * 60_000;
  return new Date(result);
}

/** Início (inclusive) e fim (exclusive) de um dia de Brasília, em UTC. */
export function appDayRange(day: string): { start: Date; end: Date } {
  return { start: appDateTimeToUtc(day), end: appDateTimeToUtc(addDays(day, 1)) };
}

/** Soma dias a um dia de calendário ("2026-12-31" + 1 = "2027-01-01"). */
export function addDays(day: string, amount: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + amount));
  return shifted.toISOString().slice(0, 10);
}

/** Primeiro e último dia do mês de um dia de calendário (padrão do Dashboard: mês atual). */
export function monthRange(day: string): { from: string; to: string } {
  const [year, month] = day.split('-').map(Number);
  const last = new Date(Date.UTC(year ?? 0, month ?? 1, 0)).getUTCDate();
  const prefix = day.slice(0, 7);
  return { from: `${prefix}-01`, to: `${prefix}-${String(last).padStart(2, '0')}` };
}

/** Lista de dias de calendário de `from` a `to`, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}
