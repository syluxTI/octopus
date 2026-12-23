import {
  addDays,
  appDay,
  DESTINATION_FORMAT_LABELS,
  DESTINATION_LABELS,
  ERROR_KIND_LABELS,
  TARGET_FINAL_STATUSES,
  TARGET_STATUS_GROUP,
  TARGET_STATUS_GROUP_LABELS,
  TARGET_STATUS_LABELS,
  type Destination,
  type ErrorKind,
  type Publication,
  type PublicationDetail,
  type PublicationMode,
  type PublicationTarget,
  type TargetCounts,
  type TargetStatus,
  type TargetStatusGroup,
} from '@octopus/shared';
import { formatDateTime, formatTime, pluralize, TARGET_STATUS_TONE, type StatusTone } from '@/design-system';

/**
 * Regras de apresentação do acompanhamento (RF-14, RF-15, RF-23) que não dependem de componente: os três grupos,
 * o complemento de cada situação, o agrupamento por bloco e a releitura de segurança.
 */

// ── Grupos (RF-14) ───────────────────────────────────────────────────────────
/** Filtro da lista de entregas: tudo ou um dos grupos do contrato. */
export type TargetFilter = 'ALL' | TargetStatusGroup;

/** Os três grupos do RF-14, na ordem em que aparecem; "OTHER" (canceladas e não enviadas) fica à parte. */
export const MAIN_GROUPS = ['QUEUE', 'PUBLISHED', 'ERROR'] as const satisfies readonly TargetStatusGroup[];

const COUNT_FIELD: Record<TargetStatusGroup, keyof TargetCounts> = {
  QUEUE: 'queue',
  PUBLISHED: 'published',
  ERROR: 'failed',
  OTHER: 'other',
};

export function groupOf(target: Pick<PublicationTarget, 'status'>): TargetStatusGroup {
  return TARGET_STATUS_GROUP[target.status];
}

export function countOf(counts: TargetCounts, filter: TargetFilter): number {
  return filter === 'ALL' ? counts.total : counts[COUNT_FIELD[filter]];
}

export const EMPTY_COUNTS: TargetCounts = { total: 0, queue: 0, published: 0, failed: 0, other: 0 };

export function countTargets(targets: readonly Pick<PublicationTarget, 'status'>[]): TargetCounts {
  const counts = { ...EMPTY_COUNTS };
  for (const target of targets) {
    counts.total += 1;
    counts[COUNT_FIELD[groupOf(target)]] += 1;
  }
  return counts;
}

export function sumCounts(list: readonly TargetCounts[]): TargetCounts {
  const total = { ...EMPTY_COUNTS };
  for (const counts of list) {
    total.total += counts.total;
    total.queue += counts.queue;
    total.published += counts.published;
    total.failed += counts.failed;
    total.other += counts.other;
  }
  return total;
}

/** "3 na fila", "1 publicada", "2 com erro", "1 não enviada" — só o que existe, na ordem dos grupos. */
export function countsText(counts: TargetCounts): string {
  const parts = [
    counts.queue > 0 ? `${counts.queue} na fila` : null,
    counts.published > 0 ? pluralize(counts.published, 'publicada', 'publicadas') : null,
    counts.failed > 0 ? `${counts.failed} com erro` : null,
    counts.other > 0 ? pluralize(counts.other, 'não enviada', 'não enviadas') : null,
  ];
  return parts.filter(Boolean).join(' · ');
}

/** O que ainda falta para o conjunto terminar, em uma frase. */
export function remainingText(counts: TargetCounts): string {
  if (counts.total === 0) return 'Nenhuma entrega.';
  if (counts.queue > 0) {
    return counts.queue === 1
      ? `Falta 1 de ${pluralize(counts.total, 'entrega', 'entregas')}.`
      : `Faltam ${counts.queue} de ${pluralize(counts.total, 'entrega', 'entregas')}.`;
  }
  if (counts.failed > 0) {
    return counts.failed === 1
      ? 'Terminou com 1 entrega com erro: veja o motivo e reenvie.'
      : `Terminou com ${counts.failed} entregas com erro: veja os motivos e reenvie.`;
  }
  if (counts.published === 0) return 'Nada foi enviado: as entregas foram canceladas ou não enviadas.';
  return counts.published === counts.total ? 'Tudo publicado.' : 'Tudo o que foi enviado já está publicado.';
}

export function filterLabel(filter: TargetFilter): string {
  return filter === 'ALL' ? 'Todas' : TARGET_STATUS_GROUP_LABELS[filter];
}

// ── Situações ────────────────────────────────────────────────────────────────
const FINAL: ReadonlySet<TargetStatus> = new Set(TARGET_FINAL_STATUSES);
/** O que o usuário ainda pode cancelar (PUBLISHING já está saindo). */
const CANCELABLE: ReadonlySet<TargetStatus> = new Set<TargetStatus>(['SCHEDULED', 'QUEUED', 'WAITING_LIMIT']);

export function isOpen(target: Pick<PublicationTarget, 'status'>): boolean {
  return !FINAL.has(target.status);
}

export function cancelableCount(publication: Pick<PublicationDetail, 'targets'>): number {
  return publication.targets.filter((target) => CANCELABLE.has(target.status)).length;
}

export function failedCount(publication: Pick<PublicationDetail, 'targets'>): number {
  return publication.targets.filter((target) => target.status === 'FAILED').length;
}

// ── Datas (Brasília) ─────────────────────────────────────────────────────────
/** "hoje às 17:30", "amanhã às 09:00", "ontem às 21:10" ou "05/12/2026 às 09:00". `today` = dia de Brasília. */
export function dayTimeText(instant: string, today: string): string {
  const day = appDay(instant);
  if (day === today) return `hoje às ${formatTime(instant)}`;
  if (day === addDays(today, 1)) return `amanhã às ${formatTime(instant)}`;
  if (day === addDays(today, -1)) return `ontem às ${formatTime(instant)}`;
  return formatDateTime(instant);
}

/** Como `dayTimeText`, para completar uma frase: "às 17:30", "amanhã às 09:00", "em 05/12/2026 às 09:00". */
export function atTimeText(instant: string, today: string): string {
  const day = appDay(instant);
  if (day === today) return `às ${formatTime(instant)}`;
  if (day === addDays(today, 1) || day === addDays(today, -1)) return dayTimeText(instant, today);
  return `em ${formatDateTime(instant)}`;
}

// ── Textos de apoio ──────────────────────────────────────────────────────────
/** "Instagram · Reels", "YouTube · Vídeo", "YouTube Shorts" (o formato não se repete quando já está no nome). */
export function destinationText(destination: Destination): string {
  const label = DESTINATION_LABELS[destination];
  const format = DESTINATION_FORMAT_LABELS[destination];
  return label.includes(format) ? label : `${label} · ${format}`;
}

/** "@usuario" (sem repetir o @ quando a rede já o envia) ou null. */
export function handleOf(username: string | null): string | null {
  const clean = username?.trim();
  if (!clean) return null;
  return clean.startsWith('@') ? clean : `@${clean}`;
}

/** Link do post, só quando é http(s): nunca vira link um endereço de outro esquema. */
export function safePermalink(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Trecho do texto-base para o cartão: uma linha só, sem espaços repetidos. */
export function excerptOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// ── Uma entrega na tela ──────────────────────────────────────────────────────
export interface TargetView {
  group: TargetStatusGroup;
  tone: StatusTone;
  /** Texto da pílula. */
  label: string;
  /** Complemento que explica o momento ("hoje às 18:00", "nova tentativa às 12:07", "volta às 13:00"). */
  detail: string | null;
  /** Observação secundária (motivo de não ter sido enviada, erro da tentativa anterior). */
  note: string | null;
  /** Aviso, não erro: por que a entrega espera (limite diário da rede, teto do YouTube). Só em WAITING_LIMIT. */
  notice: string | null;
  /** Motivo do erro (só em FAILED), sempre visível. */
  error: string | null;
  /**
   * Texto do atalho para a aba Conexões quando reenviar sozinho não resolve: conexão expirada ou perfil
   * desconectado (AUTH) e perfil desligado ou sem permissão (PERMISSION). `null` nos demais erros.
   */
  connectionsLink: string | null;
  /** Link do post (só publicada, e só http/https). */
  permalink: string | null;
  canRetry: boolean;
  /**
   * Rascunho na caixa de entrada do TikTok (DRAFT_SENT, decisão D15): a tela mostra a instrução para concluir o
   * post no app e o botão de copiar a legenda sugerida. Sem link enquanto for rascunho.
   */
  tiktokDraft: boolean;
}

/** Instrução de uma entrega que ficou como rascunho no TikTok. */
export const TIKTOK_DRAFT_INSTRUCTION = 'Abra a notificação no app do TikTok para concluir o post.';

const NO_REASON = 'A rede não informou o motivo.';

/** O motivo da API já explica o erro (RF-14); sem ele, vale o tipo do erro. */
function failureReason(target: PublicationTarget): string {
  const message = target.errorMessage?.trim();
  if (message) return message;
  return target.errorKind ? `${ERROR_KIND_LABELS[target.errorKind]}.` : NO_REASON;
}

/** Erros que se resolvem na aba Conexões (o contrato só traz o tipo do erro, não o código). */
const CONNECTIONS_LINK: Partial<Record<ErrorKind, string>> = {
  AUTH: 'Reconectar em Conexões',
  PERMISSION: 'Abrir Conexões',
};

/**
 * Pílula e complemento de uma entrega (RF-14). `mode` é o da publicação: em "publicar agora" (e depois de um
 * reenvio) a entrega nasce SCHEDULED já vencida, e para quem olha ela está na fila, não agendada.
 * `staggerMinutes` é o intervalo entre perfis da publicação (decisão P2): com ele, a entrega de "publicar agora"
 * que ainda não saiu tem hora própria (`dueAt`), e a tela mostra a previsão. Nas agendadas, `dueAt` já é a hora
 * de cada perfil.
 */
export function describeTarget(
  target: PublicationTarget,
  mode: PublicationMode,
  today: string,
  staggerMinutes = 0,
): TargetView {
  const base: TargetView = {
    group: groupOf(target),
    tone: TARGET_STATUS_TONE[target.status],
    label: TARGET_STATUS_LABELS[target.status],
    detail: null,
    note: null,
    notice: null,
    error: null,
    connectionsLink: null,
    permalink: null,
    canRetry: false,
    tiktokDraft: false,
  };
  switch (target.status) {
    case 'SCHEDULED': {
      if (target.attempts > 0) {
        const previous = target.errorMessage?.trim();
        return {
          ...base,
          detail: `nova tentativa ${atTimeText(target.dueAt, today)}`,
          note: previous ? `Tentativa anterior: ${previous}` : null,
        };
      }
      if (mode === 'NOW') {
        return {
          ...base,
          tone: TARGET_STATUS_TONE.QUEUED,
          label: TARGET_STATUS_LABELS.QUEUED,
          detail: staggerMinutes > 0 ? `previsto ${atTimeText(target.dueAt, today)}` : null,
        };
      }
      return { ...base, detail: dayTimeText(target.dueAt, today) };
    }
    case 'WAITING_LIMIT':
      return {
        ...base,
        detail: `volta ${atTimeText(target.dueAt, today)}`,
        notice: target.errorMessage?.trim() || null,
      };
    case 'PUBLISHED':
      return {
        ...base,
        detail: target.publishedAt ? dayTimeText(target.publishedAt, today) : null,
        permalink: safePermalink(target.permalink),
      };
    case 'DRAFT_SENT': {
      const sentAt = target.finishedAt ?? null;
      return {
        ...base,
        detail: sentAt ? `enviado ${dayTimeText(sentAt, today)}` : null,
        // Com motivo, o TikTok avisou que o rascunho não virou post (a API para de acompanhar): mostra o motivo.
        notice: target.errorMessage?.trim() || TIKTOK_DRAFT_INSTRUCTION,
        tiktokDraft: true,
      };
    }
    case 'FAILED':
      return {
        ...base,
        error: failureReason(target),
        connectionsLink: (target.errorKind && CONNECTIONS_LINK[target.errorKind]) ?? null,
        canRetry: true,
      };
    case 'SKIPPED':
      return { ...base, note: target.skippedReason?.trim() || 'Não foi enviada de propósito.' };
    case 'CANCELED':
      return { ...base, note: 'Cancelada antes de sair.' };
    case 'QUEUED':
    case 'PUBLISHING':
      return base;
  }
}

/** Quando a publicação foi ou será publicada, em uma frase (Brasília). */
export function publicationWhenText(
  publication: Pick<Publication, 'mode' | 'status' | 'scheduledAt' | 'firstPublishedAt' | 'createdAt'>,
  today: string,
): string {
  if (publication.firstPublishedAt) {
    const when = dayTimeText(publication.firstPublishedAt, today);
    // Ainda há entregas saindo: o horário é o do primeiro post, não o de "terminou".
    return publication.status === 'PROCESSING' || publication.status === 'SCHEDULED'
      ? `Primeiro post ${when}`
      : `Publicada ${when}`;
  }
  if (publication.mode === 'SCHEDULED' && publication.scheduledAt) {
    const when = dayTimeText(publication.scheduledAt, today);
    return publication.status === 'CANCELED' ? `Estava agendada para ${when}` : `Agendada para ${when}`;
  }
  return `Enviada ${dayTimeText(publication.createdAt, today)}`;
}

// ── Opções do envio (decisão P2) ─────────────────────────────────────────────
/** "5 minutos", "1 hora", "1 hora e 30 minutos". */
function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    hours > 0 ? pluralize(hours, 'hora', 'horas') : null,
    rest > 0 ? pluralize(rest, 'minuto', 'minutos') : null,
  ]
    .filter(Boolean)
    .join(' e ');
}

/**
 * As opções ligadas em uma publicação, em frases curtas: texto diferente em cada perfil e intervalo entre perfis
 * da mesma rede. Lista vazia = nenhuma (o padrão).
 */
export function publicationOptionNotes(
  publication: Pick<Publication, 'varyTextPerProfile' | 'staggerMinutes'>,
): string[] {
  const stagger = publication.staggerMinutes ?? 0;
  return [
    ...(publication.varyTextPerProfile ? ['Texto diferente em cada perfil'] : []),
    ...(stagger > 0 ? [`Intervalo de ${minutesText(stagger)} entre perfis da mesma rede`] : []),
  ];
}

/** Texto próprio de uma entrega (variação por perfil), pronto para copiar: título e corpo, quando há título. */
export function ownTextOf(target: Pick<PublicationTarget, 'text'>): string | null {
  const text = target.text;
  if (!text) return null;
  const title = text.title?.trim() ?? '';
  const body = text.body.trim();
  return [title, body].filter((part) => part !== '').join('\n\n') || null;
}

/** O arquivo do vídeo foi removido para liberar espaço (decisão P6); histórico, miniatura e números continuam. */
export function isMediaPurged(media: { purgedAt?: string | null | undefined }): boolean {
  return media.purgedAt != null;
}

export const MEDIA_PURGED_MESSAGE =
  'O arquivo deste vídeo foi removido para liberar espaço; o histórico e os números continuam.';
export const MEDIA_PURGED_REUSE_REASON =
  'Não dá para reutilizar: o arquivo deste vídeo foi removido para liberar espaço.';

// ── Agrupamento por bloco ────────────────────────────────────────────────────
export interface TargetGroup {
  /** Estável entre releituras (id do bloco ou "sem-bloco"). */
  key: string;
  name: string;
  targets: PublicationTarget[];
  counts: TargetCounts;
}

export const NO_BLOCK_KEY = 'sem-bloco';
const NO_BLOCK_NAME = 'Sem bloco';
const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/**
 * Entregas por bloco de conexão, em ordem alfabética (perfis que saíram do bloco ficam por último). A entrega
 * nunca muda de grupo quando a situação muda: a lista não "pula" a cada evento. Dentro do bloco vale a ordem
 * da API (destino, depois nome do perfil).
 */
export function groupByBlock(targets: readonly PublicationTarget[]): TargetGroup[] {
  const groups = new Map<string, { name: string; targets: PublicationTarget[] }>();
  for (const target of targets) {
    const key = target.profile.blockId ?? NO_BLOCK_KEY;
    let group = groups.get(key);
    if (!group) {
      group = {
        name: target.profile.blockId ? (target.profile.blockName ?? NO_BLOCK_NAME) : NO_BLOCK_NAME,
        targets: [],
      };
      groups.set(key, group);
    }
    group.targets.push(target);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      name: group.name,
      targets: group.targets,
      counts: countTargets(group.targets),
    }))
    .sort(
      (a, b) =>
        Number(a.key === NO_BLOCK_KEY) - Number(b.key === NO_BLOCK_KEY) ||
        NAME_ORDER.compare(a.name, b.name) ||
        a.key.localeCompare(b.key),
    );
}

export function matchesFilter(target: Pick<PublicationTarget, 'status'>, filter: TargetFilter): boolean {
  return filter === 'ALL' || groupOf(target) === filter;
}

/** Acima disto os blocos começam recolhidos (só as entregas com erro ficam à vista). */
export const COLLAPSE_ABOVE = 12;

// ── Releitura de segurança ───────────────────────────────────────────────────
/**
 * Os eventos do tempo real são "melhor esforço": enquanto houver entrega em aberto a tela também relê sozinha.
 * `liveMs` vale com o tempo real conectado; `offlineMs`, sem ele; `maxMs` é o teto quando tudo o que falta está
 * agendado para mais tarde.
 */
export const SAFETY_REFETCH = { liveMs: 15_000, offlineMs: 5_000, maxMs: 5 * 60_000 };

/**
 * Em quanto tempo reler (ms), ou `false` para parar: nada em aberto = nada mais muda sozinho.
 * Com algo na fila ou saindo, relê no ritmo curto; se tudo o que falta tem hora marcada (agendada, nova
 * tentativa, limite da rede), espera até a mais próxima.
 */
export function nextSafetyRefetch(
  publications: readonly Pick<PublicationDetail, 'targets'>[] | undefined,
  now: number,
  live: boolean,
): number | false {
  if (!publications) return false;
  const base = live ? SAFETY_REFETCH.liveMs : SAFETY_REFETCH.offlineMs;
  let earliest = Number.POSITIVE_INFINITY;
  for (const publication of publications) {
    for (const target of publication.targets) {
      if (!isOpen(target)) continue;
      if (target.status === 'QUEUED' || target.status === 'PUBLISHING') return base;
      const due = Date.parse(target.dueAt);
      if (Number.isNaN(due)) return base;
      earliest = Math.min(earliest, due);
    }
  }
  if (earliest === Number.POSITIVE_INFINITY) return false;
  return Math.min(Math.max(earliest - now, base), Math.max(base, SAFETY_REFETCH.maxMs));
}
