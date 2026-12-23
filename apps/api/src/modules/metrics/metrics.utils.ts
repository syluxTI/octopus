import { appDay } from '@octopus/shared';

/** Funções puras da coleta de métricas: cadência, dia da medição e ganho do dia. */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Um degrau da cadência: posts com idade abaixo de `untilAgeSeconds` são medidos a cada `everySeconds`. */
export interface MetricsCadenceStep {
  untilAgeSeconds: number;
  everySeconds: number;
}

export interface CadenceOptions {
  /** Em ordem crescente de `untilAgeSeconds`; o último degrau vale para qualquer idade acima. */
  cadence: readonly MetricsCadenceStep[];
  minGapRatio: number;
  /** Dias, contados da publicação, em que a entrega segue sendo medida. */
  collectDays: number;
}

/**
 * Próxima coleta de uma entrega publicada em `publishedAt`, vista de `now`; null = não coletar mais.
 *
 *  - O intervalo depende da idade do post (mais frequente no começo).
 *  - Os horários são múltiplos do intervalo contados A PARTIR DA PUBLICAÇÃO: uma coleta que atrasa alguns
 *    segundos não empurra as seguintes (a medição diária fica sempre na hora em que o post saiu).
 *  - Se o próximo múltiplo estiver perto demais (menos de `minGapRatio` do intervalo), vale o seguinte.
 *  - Passou de `collectDays` depois da publicação: null.
 */
export function nextCollectionAt(publishedAt: Date, now: Date, options: CadenceOptions): Date | null {
  const born = publishedAt.getTime();
  const ageMs = Math.max(0, now.getTime() - born);
  const step = options.cadence.find((item) => ageMs < item.untilAgeSeconds * 1000) ?? options.cadence.at(-1);
  if (!step || !(step.everySeconds > 0)) return null;

  const everyMs = step.everySeconds * 1000;
  let next = born + (Math.floor(ageMs / everyMs) + 1) * everyMs;
  if (next - (born + ageMs) < everyMs * options.minGapRatio) next += everyMs;
  return next <= born + options.collectDays * DAY_MS ? new Date(next) : null;
}

/** A entrega já passou do período de coleta? */
export function pastCollectWindow(publishedAt: Date, at: Date, collectDays: number): boolean {
  return at.getTime() > publishedAt.getTime() + collectDays * DAY_MS;
}

/** Dia de Brasília de `instant` no formato das colunas `@db.Date` (meia-noite UTC daquele dia de calendário). */
export function appDayDate(instant: Date): Date {
  return new Date(`${appDay(instant)}T00:00:00.000Z`);
}

/**
 * Ganho do dia de uma métrica: o acumulado de agora menos o acumulado até o dia anterior (`baseline`).
 * Métrica que a rede não forneceu (`null`): ganho 0.
 *
 * ACUMULADO QUE CAI (a rede corrigiu a contagem, alguém desfez a curtida, um comentário foi apagado): o ganho
 * do dia fica NEGATIVO. É a variação líquida, e é o que mantém a regra "a soma dos ganhos diários de uma entrega
 * é igual ao acumulado dela" — zerar o ganho negativo faria os totais do Dashboard passarem do número que a rede
 * mostra.
 */
export function dailyGain(value: number | null, baseline: number): number {
  return value === null ? 0 : value - baseline;
}
