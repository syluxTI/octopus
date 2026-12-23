import {
  bodyLength,
  DESTINATION_RULES,
  type Destination,
  fallbackDestinationText,
  limitHashtags,
  limitMentions,
  removeForbiddenChars,
} from '@octopus/shared';

// Os limitadores de hashtag e menção moraram aqui; hoje são do contrato (a cópia do texto-base usa os mesmos).
export { limitHashtags, limitMentions };

/**
 * AJUSTE DETERMINÍSTICO — última barreira antes de devolver um texto da IA: se, mesmo depois da correção pedida
 * ao modelo, um texto ainda passa do que a rede aceita, ele é encaixado aqui sem nova chamada. O resultado
 * sempre passa em `validateDestinationText`.
 */

export interface DraftText {
  title: string | null;
  body: string;
}

export interface FittedText extends DraftText {
  /** O texto precisou ser alterado para caber nas regras do destino. */
  adjusted: boolean;
}

const TRAILING_HASHTAGS = /(?:\s+#[\p{L}\p{N}_]+)+\s*$/u;
const SENTENCE_END = /[.!?…]+["')\]»”’]*(?=\s)|\n/gu;
const ELLIPSIS = '…';

/** Só aceita um ponto de corte que preserve ao menos esta fração do espaço disponível. */
const MIN_KEPT = 0.6;
/** O bloco de hashtags do fim é preservado no corte quando ocupa até esta fração do limite. */
const MAX_HASHTAG_SHARE = 0.25;

type Measure = (text: string) => number;

/** Posição logo depois do último fim de frase (ou na última quebra de linha) dentro de `text`; -1 se não há. */
function lastSentenceEnd(text: string): number {
  let end = -1;
  for (const match of text.matchAll(SENTENCE_END)) {
    end = match[0] === '\n' ? match.index : match.index + match[0].length;
  }
  return end;
}

/**
 * Corta `text` para caber em `max` (na unidade de `measure`): de preferência em fim de frase; senão em fim de
 * palavra, com reticências; em último caso no maior trecho que couber. Nunca parte um caractere ao meio.
 */
export function cutToLimit(text: string, max: number, measure: Measure): string {
  if (measure(text) <= max) return text;
  const budget = max - measure(ELLIPSIS);
  let end = 0;
  let used = 0;
  for (const char of text) {
    const size = measure(char);
    if (used + size > budget) break;
    used += size;
    end += char.length;
  }
  const prefix = text.slice(0, end);
  const floor = prefix.length * MIN_KEPT;

  // O caractere seguinte entra na busca para reconhecer uma frase que termina exatamente no ponto de corte.
  const sentenceEnd = Math.min(lastSentenceEnd(text.slice(0, end + 1)), end);
  if (sentenceEnd >= floor && sentenceEnd > 0) return prefix.slice(0, sentenceEnd).trimEnd();

  // Se o corte caiu exatamente entre duas palavras, o trecho fica inteiro; senão, volta ao último espaço.
  const lastSpace = /\s/u.test(text.charAt(end)) ? end : prefix.search(/\s\S*$/u);
  const kept = lastSpace >= floor && lastSpace > 0 ? prefix.slice(0, lastSpace) : prefix;
  return `${kept.trimEnd().replace(/[\s,;:–—-]+$/u, '')}${ELLIPSIS}`;
}

function fitBody(destination: Destination, original: string): string {
  const rules = DESTINATION_RULES[destination];
  const measure: Measure = (text) => bodyLength(destination, text);
  let body = removeForbiddenChars(destination, original.trim()).trim();
  if (rules.hashtagMax !== null) body = limitHashtags(body, rules.hashtagMax);
  if (rules.mentionMax !== null) body = limitMentions(body, rules.mentionMax);
  if (measure(body) <= rules.bodyMax) return body;

  // As hashtags ficam no fim: um corte simples as levaria primeiro. Corta-se o texto e elas voltam ao final.
  const trailing = TRAILING_HASHTAGS.exec(body);
  if (trailing && trailing.index > 0) {
    const hashtags = trailing[0].trimEnd();
    if (measure(hashtags) <= rules.bodyMax * MAX_HASHTAG_SHARE) {
      const text = body.slice(0, trailing.index).trimEnd();
      return `${cutToLimit(text, rules.bodyMax - measure(hashtags), measure)}${hashtags}`;
    }
  }
  return cutToLimit(body, rules.bodyMax, measure);
}

function fitTitle(
  destination: Destination,
  original: string | null,
  body: string,
  baseText: string,
): string | null {
  const rules = DESTINATION_RULES[destination];
  if (!rules.titleRequired) return null;
  // Título é uma linha só. Sem título, vale a primeira linha do texto, sem as hashtags; por fim, o do texto-base.
  let title = removeForbiddenChars(destination, original ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (title === '') {
    const firstLine = body.split('\n').find((line) => line.trim() !== '') ?? '';
    title = firstLine
      .replace(/#[\p{L}\p{N}_]+/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (title === '') title = fallbackDestinationText(destination, baseText).title ?? '';
  return rules.titleMax === null ? title : cutToLimit(title, rules.titleMax, (text) => text.length);
}

/**
 * Encaixa um texto nas regras do destino: título só onde existe (e nunca vazio nem acima do limite), sem os
 * caracteres que a rede recusa, hashtags e menções dentro do máximo, tamanho dentro do limite na unidade da rede
 * (caracteres ou bytes).
 */
export function fitDestinationText(destination: Destination, draft: DraftText, baseText: string): FittedText {
  const body = fitBody(destination, draft.body);
  const title = fitTitle(destination, draft.title, body, baseText);
  const titleBefore = DESTINATION_RULES[destination].titleRequired
    ? (draft.title ?? '').trim()
    : (title ?? '');
  return { title, body, adjusted: body !== draft.body.trim() || (title ?? '') !== titleBefore };
}
