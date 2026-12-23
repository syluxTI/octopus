import { APP_TIMEZONE } from '@octopus/shared';
import { ProviderError } from '../../providers/provider.types.js';

/** Funções puras do envio: mensagem de erro segura, espera crescente, janelas de limite e horários. */

/** Tamanho máximo do motivo gravado em `errorMessage` (RF-14). */
export const ERROR_MESSAGE_MAX = 300;
export const GENERIC_NETWORK_ERROR = 'A rede devolveu um erro que não foi possível interpretar.';

const HIDDEN = '[omitido]';
const URL_WITH_QUERY = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;
const BEARER = /\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PARAM =
  /\b(access_token|refresh_token|id_token|client_secret|upload_token|token|signature|sig|code|key|password|senha)\b(\s*[=:]\s*)("?)[^\s"',;&]+\3/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g;
/** Sequências longas sem espaço (tokens opacos, assinaturas, identificadores de sessão). */
const OPAQUE = /[A-Za-z0-9_\-+/=]{40,}/g;
/** Início de um corpo cru (JSON ou HTML) colado na mensagem. */
const RAW_BODY = /(\{\s*"|\[\s*\{|<\s*(?:!doctype|html|\?xml|head|body)\b)/i;

/**
 * Motivo do erro pronto para `errorMessage`, auditoria e tela: sem tokens (os conhecidos e o que tiver cara de
 * um), sem a parte assinada de URLs, sem corpo cru da rede e com tamanho limitado. Os adaptadores já deveriam
 * entregar a mensagem limpa; esta é a segunda barreira.
 */
export function safeErrorMessage(
  text: unknown,
  secrets: readonly (string | null | undefined)[] = [],
  fallback: string = GENERIC_NETWORK_ERROR,
): string {
  if (typeof text !== 'string') return fallback;
  let clean = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) clean = clean.split(secret).join(HIDDEN);
  }
  const raw = RAW_BODY.exec(clean);
  if (raw) clean = clean.slice(0, raw.index);
  clean = clean
    .replace(URL_WITH_QUERY, '$1')
    .replace(BEARER, `$1 ${HIDDEN}`)
    .replace(SECRET_PARAM, `$1$2${HIDDEN}`)
    .replace(JWT, HIDDEN)
    .replace(OPAQUE, HIDDEN)
    .replace(/\s+/g, ' ')
    .replace(/[-\s:;,(]+$/, '')
    .trim();
  if (clean.length < 3) return fallback;
  return clean.length > ERROR_MESSAGE_MAX ? `${clean.slice(0, ERROR_MESSAGE_MAX - 1).trimEnd()}…` : clean;
}

/** Descrição de uma falha para o LOG (tipo, código e mensagem), também sem segredos. */
export function describeError(error: unknown, secrets: readonly (string | null | undefined)[] = []): string {
  if (error instanceof ProviderError) {
    const code = error.code ? ` [${error.code}]` : '';
    return `${error.kind}${code}: ${safeErrorMessage(error.message, secrets, '(sem mensagem)')}`;
  }
  if (error instanceof Error) {
    return `${error.name}: ${safeErrorMessage(error.message, secrets, '(sem mensagem)')}`;
  }
  return safeErrorMessage(String(error), secrets, '(erro desconhecido)');
}

/** Código do erro para a coluna `errorCode`: curto e sem nada que pareça segredo. */
export function safeErrorCode(code: string | undefined | null): string | null {
  if (typeof code !== 'string') return null;
  const clean = code.replace(/[^A-Za-z0-9_.:/-]/g, '').slice(0, 64);
  return clean.length > 0 ? clean : null;
}

export interface RetryTuning {
  retryBaseSeconds: number;
  retryFactor: number;
  retryMaxSeconds: number;
  retryJitterRatio: number;
}

/**
 * Espera antes da próxima tentativa depois da `attempt`-ésima falha passageira (1 = primeira falha):
 * base × fator^(attempt − 1), limitada ao teto, mais uma folga aleatória.
 */
export function retryDelaySeconds(
  attempt: number,
  tuning: RetryTuning,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  const raw = tuning.retryBaseSeconds * Math.max(1, tuning.retryFactor) ** exponent;
  const capped = Math.min(Number.isFinite(raw) ? raw : tuning.retryMaxSeconds, tuning.retryMaxSeconds);
  const jitter = tuning.retryJitterRatio > 0 ? 1 + tuning.retryJitterRatio * random() : 1;
  return Math.max(0, capped * jitter);
}

/** Mantém `value` entre `min` e `max`; valor ausente ou inválido vira `fallback`. */
export function clampSeconds(
  value: number | undefined | null,
  min: number,
  max: number,
  fallback: number,
): number {
  const base = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  return Math.min(Math.max(base, min), Math.max(min, max));
}

export function addSeconds(instant: Date, seconds: number): Date {
  return new Date(instant.getTime() + Math.round(seconds * 1000));
}

/** `platformState` como objeto simples; qualquer outra coisa (null, lista, texto) vira null. */
export function readState(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Sem estado, ou `{}` (o adaptador concluiu que o recurso guardado morreu): o envio começa do zero. */
export function isEmptyState(state: Record<string, unknown> | null): boolean {
  return state === null || Object.keys(state).length === 0;
}

/** O estado do adaptador precisa caber em uma coluna JSON: objeto simples, serializável. */
export function assertJsonObject(state: unknown): Record<string, unknown> {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) {
    throw new TypeError('O estado do adaptador precisa ser um objeto');
  }
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// ── Horários ────────────────────────────────────────────────────────────────

/** Fuso em que a cota diária do YouTube vira (meia-noite do Pacífico — docs/integracoes.md §4.4). */
export const YOUTUBE_QUOTA_TIMEZONE = 'America/Los_Angeles';

function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

function zonedMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  // O deslocamento é o do próprio instante procurado; duas passadas cobrem a virada do horário de verão.
  let result = guess - zoneOffsetMs(guess, timeZone);
  result = guess - zoneOffsetMs(result, timeZone);
  return new Date(result);
}

/** Início (inclusive) e fim (exclusive), em UTC, do dia de calendário de `instant` no fuso informado. */
export function zonedDayBounds(instant: Date, timeZone: string): { start: Date; end: Date } {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
  const [year, month, date] = day.split('-').map(Number);
  const y = year ?? 1970;
  const m = month ?? 1;
  const d = date ?? 1;
  // Date.UTC normaliza o dia seguinte (31 + 1 vira o dia 1 do mês seguinte).
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return {
    start: zonedMidnight(y, m, d, timeZone),
    end: zonedMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone),
  };
}

const appDateTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: APP_TIMEZONE,
  hourCycle: 'h23',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** "03/12 às 14:30 (horário de Brasília)" — como a hora de liberação aparece no motivo (RNF-05). */
export function formatAppDateTime(instant: Date): string {
  const parts = appDateTimeFormatter.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('day')}/${get('month')} às ${get('hour')}:${get('minute')} (horário de Brasília)`;
}

/** "2 horas", "45 minutos", "30 segundos" — para os motivos de teto estourado. */
export function formatDuration(seconds: number): string {
  const plural = (value: number, one: string, many: string): string => `${value} ${value === 1 ? one : many}`;
  if (seconds >= 3600) return plural(Math.round(seconds / 3600), 'hora', 'horas');
  if (seconds >= 60) return plural(Math.round(seconds / 60), 'minuto', 'minutos');
  return plural(Math.max(1, Math.round(seconds)), 'segundo', 'segundos');
}

// ── Janela móvel ────────────────────────────────────────────────────────────

/**
 * Quando uma janela móvel volta a ter vaga, olhando só o que JÁ foi publicado nela: o instante em que a
 * publicação mais antiga que ainda precisa sair da conta completa `windowMs`.
 * `publishedAt` em ordem crescente. Devolve null se a janela não está cheia.
 */
export function rollingWindowRelease(
  publishedAt: readonly Date[],
  limit: number,
  windowMs: number,
): Date | null {
  if (limit < 1 || publishedAt.length < limit) return null;
  const blocking = publishedAt[publishedAt.length - limit];
  return blocking ? new Date(blocking.getTime() + windowMs) : null;
}
