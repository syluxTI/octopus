import { APP_TIMEZONE, appDay } from '@octopus/shared';

/**
 * Formatação do Octopus: números em pt-BR separados em parte inteira (grande) e fração/unidade (pequena, cor
 * secundária — guia §3) e datas sempre no horário de Brasília (RNF-05).
 */

const LOCALE = 'pt-BR';

/** Número pronto para o cartão de indicador: `integer` em destaque; `prefix` e `fraction` em tamanho menor. */
export interface SplitNumber {
  /** Símbolo antes do número (ex.: "R$"). */
  prefix?: string;
  /** Parte inteira, com separador de milhar ("1.234"). */
  integer: string;
  /** Casas decimais e/ou unidade, já com o separador (",0 mil", "%", " vídeos"). */
  fraction?: string;
}

function joinSplit(parts: Intl.NumberFormatPart[]): SplitNumber {
  let integer = '';
  let fraction = '';
  let seenInteger = false;
  let prefix = '';
  for (const part of parts) {
    if (part.type === 'integer' || part.type === 'group') {
      integer += part.value;
      seenInteger = true;
    } else if (part.type === 'minusSign') {
      integer = `−${integer}`;
    } else if (!seenInteger) {
      prefix += part.value;
    } else {
      fraction += part.value;
    }
  }
  const result: SplitNumber = { integer };
  // "137,0 mil": tira o espaço inseparável duplicado e mantém um espaço fino entre número e unidade.
  const cleanFraction = fraction.replace(/\u00a0/g, ' ');
  if (cleanFraction) result.fraction = cleanFraction;
  if (prefix.trim()) result.prefix = prefix.trim();
  return result;
}

export interface SplitNumberOptions {
  /** Casas decimais fixas (padrão 0). */
  decimals?: number;
  /** Texto depois do número, em tamanho menor (ex.: "vídeos"). */
  unit?: string;
}

/** Número inteiro ou decimal: 1234.5 → { integer: "1.234", fraction: ",5" }. */
export function splitNumber(value: number, options: SplitNumberOptions = {}): SplitNumber {
  const decimals = options.decimals ?? 0;
  const result = joinSplit(
    new Intl.NumberFormat(LOCALE, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).formatToParts(value),
  );
  if (options.unit) result.fraction = `${result.fraction ?? ''} ${options.unit}`;
  return result;
}

/**
 * Número abreviado: 137036 → { integer: "137", fraction: ",0 mil" }; 2400000 → { "2", ",4 mi" }.
 * Abaixo de mil não abrevia: 832 → { integer: "832" }.
 */
export function splitCompact(value: number, options: { unit?: string } = {}): SplitNumber {
  if (Math.abs(value) < 1000) return splitNumber(value, options.unit ? { unit: options.unit } : {});
  const result = joinSplit(
    new Intl.NumberFormat(LOCALE, {
      notation: 'compact',
      compactDisplay: 'short',
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).formatToParts(value),
  );
  if (options.unit) result.fraction = `${result.fraction ?? ''} ${options.unit}`;
  return result;
}

/** Percentual a partir de um valor de 0 a 100: 9 → { integer: "9", fraction: "%" }; 12.5 (1 casa) → "12" + ",5%". */
export function splitPercent(value: number, decimals = 0): SplitNumber {
  const result = splitNumber(value, { decimals });
  result.fraction = `${result.fraction ?? ''}%`;
  return result;
}

/** Texto único de um SplitNumber (para leitores de tela e textos alternativos). */
export function joinNumber(split: SplitNumber): string {
  return `${split.prefix ? `${split.prefix} ` : ''}${split.integer}${split.fraction ?? ''}`;
}

/** "1.234" */
export function formatNumber(value: number, decimals = 0): string {
  return joinNumber(splitNumber(value, { decimals }));
}

/** "137,0 mil" */
export function formatCompact(value: number): string {
  return joinNumber(splitCompact(value));
}

/** "9%" */
export function formatPercent(value: number, decimals = 0): string {
  return joinNumber(splitPercent(value, decimals));
}

/** Plural simples em pt-BR: pluralize(1, 'usuário', 'usuários') → "1 usuário". */
export function pluralize(count: number, singular: string, plural: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
}

// ── Datas (sempre em Brasília) ───────────────────────────────────────────────
type DateInput = Date | string | number;

const dateFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: APP_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const timeFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: APP_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const shortDateFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: APP_TIMEZONE,
  day: 'numeric',
  month: 'short',
});
const longDateFormatter = new Intl.DateTimeFormat(LOCALE, {
  timeZone: APP_TIMEZONE,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** "02/12/2026" */
export function formatDate(value: DateInput): string {
  return dateFormatter.format(new Date(value));
}

/** "17:30" */
export function formatTime(value: DateInput): string {
  return timeFormatter.format(new Date(value));
}

/** "02/12/2026 às 17:30" */
export function formatDateTime(value: DateInput): string {
  return `${formatDate(value)} às ${formatTime(value)}`;
}

/** "2 de dez." */
export function formatShortDate(value: DateInput): string {
  return shortDateFormatter.format(new Date(value));
}

/** "2 de dezembro de 2026" */
export function formatLongDate(value: DateInput): string {
  return longDateFormatter.format(new Date(value));
}

/** "hoje às 17:30", "ontem às 09:12" ou "02/12/2026 às 17:30" — pelo calendário de Brasília. */
export function formatRelativeDateTime(value: DateInput, now: DateInput = new Date()): string {
  const day = appDay(value);
  const today = appDay(now);
  const yesterday = appDay(new Date(now).getTime() - 24 * 60 * 60 * 1000);
  if (day === today) return `hoje às ${formatTime(value)}`;
  if (day === yesterday) return `ontem às ${formatTime(value)}`;
  return formatDateTime(value);
}

/** Contagem regressiva "4:59" (minutos:segundos) a partir de segundos. */
export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Tamanho de arquivo: 2097152 → "2 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const decimals = value >= 10 || Number.isInteger(value) ? 0 : 1;
  return `${formatNumber(value, decimals)} ${units[index] ?? 'KB'}`;
}

/**
 * Iniciais para o avatar: "Maria Clara Souza" → "MS". Só contam as palavras que começam com letra ou número;
 * o que vem entre parênteses é complemento ("Loja Aurora (matriz)" → "LA"), e pontuação solta é ignorada.
 */
export function initialsOf(name: string): string {
  const startsWithLetterOrDigit = /^[\p{L}\p{N}]/u;
  const clean = (text: string) =>
    text
      .trim()
      .split(/\s+/)
      .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ''))
      .filter((word) => startsWithLetterOrDigit.test(word));
  const withoutNotes = clean(name.replace(/\([^)]*\)?/g, ' '));
  const words = withoutNotes.length > 0 ? withoutNotes : clean(name);
  if (words.length === 0) return '?';
  const initial = (word: string | undefined) => (word ? (Array.from(word)[0] ?? '') : '');
  const first = initial(words[0]);
  const last = words.length > 1 ? initial(words[words.length - 1]) : '';
  return `${first}${last}`.toLocaleUpperCase(LOCALE);
}
