import { COMMENT_REPLY_MAX } from '@octopus/shared';

/** Minúsculas e sem acentos: base da comparação com a lista de bloqueio. */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Primeiro termo da lista de bloqueio que aparece no texto, sem diferenciar maiúsculas nem acentos; null se
 * nenhum. O termo precisa aparecer INTEIRO (entre limites de palavra): "sal" não bloqueia "salada". Espaços no
 * termo casam com qualquer sequência de espaços. Devolve o termo como está na lista.
 */
export function findBlockedTerm(text: string, blocklist: readonly string[]): string | null {
  const folded = foldText(text);
  for (const term of blocklist) {
    const words = foldText(term).trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
    if (words.length === 0) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.join('\\s+')}(?![\\p{L}\\p{N}])`, 'u');
    if (pattern.test(folded)) return term;
  }
  return null;
}

/** Lista de bloqueio sem repetidos (comparação sem maiúsculas/acentos) e sem vazios, na ordem informada. */
export function cleanBlocklist(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of terms) {
    const term = raw.trim().replace(/\s+/g, ' ');
    const key = foldText(term);
    if (term === '' || seen.has(key)) continue;
    seen.add(key);
    clean.push(term);
  }
  return clean;
}

export const BASE_TEXT_EXCERPT_MAX = 120;

/** Início do texto-base em uma linha, para a pessoa reconhecer o vídeo. */
export function excerpt(text: string, max: number = BASE_TEXT_EXCERPT_MAX): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Encaixa a resposta no limite das redes: corta no fim da última frase que cabe ou, não havendo, na última
 * palavra inteira.
 */
export function fitReply(text: string, max: number = COMMENT_REPLY_MAX): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max);
  const sentenceEnd = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('! '),
    head.lastIndexOf('? '),
    head.lastIndexOf('\n'),
  );
  if (sentenceEnd >= max * 0.5) return head.slice(0, sentenceEnd + 1).trimEnd();
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trimEnd();
}

/** Espera antes da próxima tentativa de envio de uma resposta, pelas tentativas já feitas. */
export function replyRetryDelaySeconds(
  attempts: number,
  tuning: { replyRetryBaseSeconds: number; replyRetryFactor: number; replyRetryMaxSeconds: number },
): number {
  const exponent = Math.max(0, Math.floor(attempts) - 1);
  const raw = tuning.replyRetryBaseSeconds * Math.max(1, tuning.replyRetryFactor) ** exponent;
  return Math.min(raw, tuning.replyRetryMaxSeconds);
}
