import { appDateTimeToUtc, appDay } from '@octopus/shared';
import { formatTime } from '@/design-system';

/**
 * Data e hora de um agendamento, SEMPRE no horário de Brasília (RNF-05), qualquer que seja o fuso do aparelho.
 * A regra do contrato é a mesma de quando se cria a publicação: o horário precisa estar no futuro
 * (SCHEDULE_IN_PAST). A conversão para o instante enviado usa as funções de tempo do contrato.
 */

export interface ScheduleFields {
  /** "2026-12-03" (valor de <input type="date">). */
  day: string;
  /** "09:00" (valor de <input type="time">). */
  time: string;
}

/** Dia e hora de Brasília de um instante, prontos para os campos. */
export function scheduleFieldsOf(instant: string | number | Date): ScheduleFields {
  return { day: appDay(instant), time: formatTime(instant) };
}

export interface ScheduleCheck {
  /** Instante escolhido (UTC), só quando os dois campos estão completos e o horário está no futuro. */
  instant: Date | null;
  dayError: string | undefined;
  timeError: string | undefined;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

/** Confere os campos contra "agora" (ms). Um problema por campo, no campo em que a pessoa corrige. */
export function checkSchedule({ day, time }: ScheduleFields, now: number): ScheduleCheck {
  const today = appDay(now);
  let dayError: string | undefined;
  let timeError: string | undefined;

  if (day === '') dayError = 'Informe a data.';
  else if (!DAY.test(day)) dayError = 'Data inválida.';
  else if (day < today) dayError = 'Escolha hoje ou uma data futura.';

  if (time === '') timeError = 'Informe a hora.';
  else if (!TIME.test(time)) timeError = 'Hora inválida.';

  if (dayError || timeError) return { instant: null, dayError, timeError };

  const instant = appDateTimeToUtc(day, time);
  if (Number.isNaN(instant.getTime())) return { instant: null, dayError: 'Data inválida.', timeError };
  if (instant.getTime() <= now) {
    return {
      instant: null,
      dayError,
      timeError: `Esse horário já passou: agora são ${formatTime(now)} em Brasília.`,
    };
  }
  return { instant, dayError, timeError };
}
