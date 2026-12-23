import { DESTINATION_LABELS, type Destination } from './enums.js';

/**
 * REGRAS DE CADA DESTINO — limites de texto, de vídeo e de publicação, e métricas que a rede não fornece.
 *
 * Fonte dos números: docs/integracoes.md (conferido na documentação oficial em 02/12/2026). Ao mudar um valor,
 * atualize lá também. Onde a rede informa o limite em tempo de execução (cota do Instagram, rascunhos pendentes
 * no TikTok), o adaptador usa o valor real; os daqui servem para avisar o usuário ANTES de publicar.
 */

export const METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'saves'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export const METRIC_LABELS: Record<MetricKey, string> = {
  views: 'Visualizações',
  likes: 'Curtidas',
  comments: 'Comentários',
  shares: 'Compartilhamentos',
  saves: 'Salvamentos',
};

/** Vídeo vertical ou quadrado de até 3 minutos é classificado pelo YouTube como Short (não há opção de API). */
export const SHORTS_MAX_SECONDS = 180;
/** Envios por dia de TODO o projeto no Google Cloud (cota padrão de videos.insert), somando todos os canais. */
export const YOUTUBE_UPLOADS_PER_DAY_PER_PROJECT = 100;

/** Até aqui o Facebook publica como Reel; acima, o Octopus publica como vídeo comum da Página (decisão P8). */
export const FACEBOOK_REEL_MAX_SECONDS = 90;

const MB = 1000 * 1000;
const GB = 1000 * MB;

export interface DestinationRules {
  /** Tem título separado e obrigatório (YouTube). */
  titleRequired: boolean;
  titleMax: number | null;
  /** Limite da legenda/descrição. */
  bodyMax: number;
  /** Como a rede conta o limite da legenda: caracteres ou bytes UTF-8 (YouTube). */
  bodyUnit: 'chars' | 'bytes';
  hashtagMax: number | null;
  mentionMax: number | null;
  /** Caracteres que a rede recusa em título e texto (YouTube: "<" e ">"). Vazio = sem restrição documentada. */
  forbiddenChars: readonly string[];
  minDurationSeconds: number;
  /** Acima disso a rede recusa. */
  maxDurationSeconds: number;
  /** Acima disso PODE ser recusado, dependendo da conta (aviso, não bloqueio). null = sem faixa de aviso. */
  warnDurationSeconds: number | null;
  /** null = a rede não documenta um teto relevante (vale o limite do próprio Octopus). */
  maxSizeBytes: number | null;
  /** Publicações por perfil em 24 horas móveis pela API. null = sem número fixo por perfil. */
  dailyLimitPerProfile: number | null;
  /** Métricas que a rede NÃO fornece: o Dashboard mostra "não disponível" em vez de zero. */
  missingMetrics: readonly MetricKey[];
  /** Orientação de escrita para a adaptação do texto (RF-09). */
  writingGuide: string;
}

export const DESTINATION_RULES: Record<Destination, DestinationRules> = {
  INSTAGRAM_REELS: {
    titleRequired: false,
    titleMax: null,
    bodyMax: 2200,
    bodyUnit: 'chars',
    hashtagMax: 30,
    mentionMax: 20,
    forbiddenChars: [],
    minDurationSeconds: 3,
    maxDurationSeconds: 15 * 60,
    warnDurationSeconds: null,
    maxSizeBytes: 300 * MB,
    // A documentação da Meta diz 100 em um lugar e 50 em outro: fica o menor; o adaptador lê a cota real.
    dailyLimitPerProfile: 50,
    missingMetrics: [],
    writingGuide:
      'Legenda de Reels: gancho forte na primeira linha (o resto fica atrás de "mais"), tom próximo e direto, ' +
      'quebras de linha curtas, chamada para ação no fim e de 3 a 8 hashtags relevantes ao final.',
  },
  TIKTOK_VIDEO: {
    titleRequired: false,
    titleMax: null,
    bodyMax: 2200,
    bodyUnit: 'chars',
    hashtagMax: null,
    mentionMax: null,
    forbiddenChars: [],
    minDurationSeconds: 3,
    // Teto da API. Todas as contas aceitam até 3 min; só algumas aceitam 5 ou 10 (a conta confere ao concluir o
    // rascunho no aplicativo do TikTok).
    maxDurationSeconds: 10 * 60,
    warnDurationSeconds: 3 * 60,
    maxSizeBytes: 4 * GB,
    // Envio como rascunho (D15): no máximo 5 rascunhos pendentes por conta em 24 horas
    // (`spam_risk_too_many_pending_share`, docs/integracoes.md §8.9).
    dailyLimitPerProfile: 5,
    missingMetrics: ['saves'],
    writingGuide:
      'Legenda de TikTok: curta e coloquial, uma ou duas frases que despertem curiosidade, linguagem do dia a dia, ' +
      'de 3 a 5 hashtags misturando tema e nicho. Sem tom de anúncio.',
  },
  FACEBOOK_REELS: {
    titleRequired: false,
    titleMax: null,
    // A Meta não documenta um limite específico para a descrição do Reel; o Octopus adota o mesmo do Instagram.
    bodyMax: 2200,
    bodyUnit: 'chars',
    hashtagMax: null,
    mentionMax: null,
    forbiddenChars: [],
    minDurationSeconds: 3,
    // Vídeo comum de Página (decisão P8). Teto adotado pelo Octopus: a documentação oficial consultada não informa
    // duração nem tamanho máximos (docs/integracoes.md §8.10, NÃO VERIFICADO); a rede recusa o que passar do dela.
    maxDurationSeconds: 240 * 60,
    warnDurationSeconds: FACEBOOK_REEL_MAX_SECONDS,
    maxSizeBytes: 10 * GB,
    dailyLimitPerProfile: 30,
    missingMetrics: ['saves'],
    writingGuide:
      'Descrição de Reels no Facebook: um pouco mais explicativa e conversada que a do Instagram, frases completas, ' +
      'convite a comentar ou compartilhar, e no máximo 3 hashtags.',
  },
  YOUTUBE_VIDEO: {
    titleRequired: true,
    titleMax: 100,
    bodyMax: 5000,
    bodyUnit: 'bytes',
    hashtagMax: null,
    mentionMax: null,
    forbiddenChars: ['<', '>'],
    minDurationSeconds: 1,
    maxDurationSeconds: 12 * 60 * 60,
    // Canal sem verificação por telefone só envia vídeos de até 15 minutos.
    warnDurationSeconds: 15 * 60,
    maxSizeBytes: 256 * GB,
    dailyLimitPerProfile: null,
    missingMetrics: ['saves'],
    writingGuide:
      'YouTube: título de até 70 caracteres com a palavra-chave principal no começo, claro e sem exagero; ' +
      'descrição com um resumo nas duas primeiras linhas, depois detalhes e chamada para se inscrever, ' +
      'e de 3 a 5 hashtags no fim.',
  },
  YOUTUBE_SHORTS: {
    titleRequired: true,
    titleMax: 100,
    bodyMax: 5000,
    bodyUnit: 'bytes',
    hashtagMax: null,
    mentionMax: null,
    forbiddenChars: ['<', '>'],
    minDurationSeconds: 1,
    maxDurationSeconds: SHORTS_MAX_SECONDS,
    warnDurationSeconds: null,
    maxSizeBytes: 256 * GB,
    dailyLimitPerProfile: null,
    missingMetrics: ['saves'],
    writingGuide:
      'YouTube Shorts: título curto e chamativo, de até 60 caracteres; descrição de uma ou duas linhas com ' +
      'até 3 hashtags.',
  },
};

// ── Texto ───────────────────────────────────────────────────────────────────
const HASHTAG_PATTERN = /(^|[^\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
const MENTION_PATTERN = /(^|[^\p{L}\p{N}_.])@[\p{L}\p{N}_.]+/gu;

export function countHashtags(text: string): number {
  return text.match(HASHTAG_PATTERN)?.length ?? 0;
}

export function countMentions(text: string): number {
  return text.match(MENTION_PATTERN)?.length ?? 0;
}

// A hashtag leva junto as que vierem coladas nela ("#a#b" conta como uma só): removê-la sem as coladas faria a
// seguinte passar a contar.
const HASHTAG_RUN_PATTERN = /(^|[^\p{L}\p{N}_&])(?:#[\p{L}\p{N}_]+)+/gu;
const MENTION_NAME_PATTERN = /(^|[^\p{L}\p{N}_.])@([\p{L}\p{N}_.]+)/gu;

/** Arruma os espaços que sobram depois de remover trechos do texto. */
function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Mantém as primeiras `max` hashtags e remove as demais. */
export function limitHashtags(body: string, max: number): string {
  if (countHashtags(body) <= max) return body;
  let seen = 0;
  return tidy(
    body.replace(HASHTAG_RUN_PATTERN, (match, before: string) => {
      seen += 1;
      return seen <= max ? match : before;
    }),
  );
}

/** Mantém as primeiras `max` menções; as demais continuam no texto como nome, sem o "@". */
export function limitMentions(body: string, max: number): string {
  if (countMentions(body) <= max) return body;
  let seen = 0;
  return body.replace(MENTION_NAME_PATTERN, (match, before: string, name: string) => {
    seen += 1;
    return seen <= max ? match : `${before}${name}`;
  });
}

/** Caracteres de `text` que o destino recusa, sem repetição e na ordem da regra. */
export function findForbiddenChars(destination: Destination, text: string): string[] {
  return DESTINATION_RULES[destination].forbiddenChars.filter((char) => text.includes(char));
}

/** Tira de `text` os caracteres que o destino recusa (o YouTube não aceita "<" nem ">"). */
export function removeForbiddenChars(destination: Destination, text: string): string {
  const { forbiddenChars } = DESTINATION_RULES[destination];
  if (forbiddenChars.length === 0) return text;
  let result = text;
  for (const char of forbiddenChars) result = result.replaceAll(char, '');
  return result === text ? text : result.replace(/[ \t]{2,}/g, ' ');
}

/** Bytes de um texto em UTF-8 (sem depender de Node nem de navegador). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Tamanho da legenda do jeito que a rede conta (caracteres ou bytes UTF-8). */
export function bodyLength(destination: Destination, body: string): number {
  return DESTINATION_RULES[destination].bodyUnit === 'bytes' ? utf8Length(body) : body.length;
}

export interface TextIssue {
  field: 'title' | 'body';
  code:
    | 'TITLE_REQUIRED'
    | 'TITLE_TOO_LONG'
    | 'TITLE_NOT_USED'
    | 'BODY_TOO_LONG'
    | 'TOO_MANY_HASHTAGS'
    | 'TOO_MANY_MENTIONS'
    | 'INVALID_CHARACTERS';
  message: string;
}

/** Confere o texto final de um destino contra as regras da rede. Lista vazia = pode publicar. */
export function validateDestinationText(
  destination: Destination,
  text: { title: string | null; body: string },
): TextIssue[] {
  const rules = DESTINATION_RULES[destination];
  const label = DESTINATION_LABELS[destination];
  const issues: TextIssue[] = [];
  const title = text.title?.trim() ?? '';

  if (rules.titleRequired && title === '') {
    issues.push({ field: 'title', code: 'TITLE_REQUIRED', message: `Informe o título para ${label}` });
  }
  if (rules.titleMax !== null && title.length > rules.titleMax) {
    issues.push({
      field: 'title',
      code: 'TITLE_TOO_LONG',
      message: `O título para ${label} pode ter até ${rules.titleMax} caracteres (tem ${title.length})`,
    });
  }
  // Caracteres que a rede recusa (o YouTube não aceita "<" nem ">" em título e descrição).
  const quote = (chars: string[]): string => chars.map((char) => `"${char}"`).join(' e ');
  const badInTitle = rules.titleMax !== null ? findForbiddenChars(destination, title) : [];
  if (badInTitle.length > 0) {
    issues.push({
      field: 'title',
      code: 'INVALID_CHARACTERS',
      message: `O título para ${label} não pode ter ${quote(badInTitle)}`,
    });
  }
  const badInBody = findForbiddenChars(destination, text.body);
  if (badInBody.length > 0) {
    issues.push({
      field: 'body',
      code: 'INVALID_CHARACTERS',
      message: `O texto para ${label} não pode ter ${quote(badInBody)}`,
    });
  }
  const size = bodyLength(destination, text.body);
  if (size > rules.bodyMax) {
    const unit = rules.bodyUnit === 'bytes' ? 'bytes' : 'caracteres';
    issues.push({
      field: 'body',
      code: 'BODY_TOO_LONG',
      message: `O texto para ${label} pode ter até ${rules.bodyMax} ${unit} (tem ${size})`,
    });
  }
  if (rules.hashtagMax !== null && countHashtags(text.body) > rules.hashtagMax) {
    issues.push({
      field: 'body',
      code: 'TOO_MANY_HASHTAGS',
      message: `${label} aceita até ${rules.hashtagMax} hashtags`,
    });
  }
  if (rules.mentionMax !== null && countMentions(text.body) > rules.mentionMax) {
    issues.push({
      field: 'body',
      code: 'TOO_MANY_MENTIONS',
      message: `${label} aceita até ${rules.mentionMax} menções`,
    });
  }
  return issues;
}

/** Corta um texto no limite sem partir uma palavra ao meio (quando há espaço por perto). */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** Corta respeitando a unidade do destino (para bytes, reduz até caber). */
function clipBody(destination: Destination, body: string): string {
  const { bodyMax } = DESTINATION_RULES[destination];
  let result = body;
  while (bodyLength(destination, result) > bodyMax) result = clip(result, Math.max(1, result.length - 16));
  return result;
}

/**
 * Texto de um destino quando NÃO há adaptação por IA: o texto-base copiado e encaixado nas regras do destino
 * (caracteres recusados removidos, hashtags e menções dentro do máximo, cortado no limite). Para YouTube e
 * Shorts, o título é a primeira linha do texto-base. O resultado sempre passa em `validateDestinationText`.
 */
export function fallbackDestinationText(
  destination: Destination,
  baseText: string,
): { title: string | null; body: string } {
  const rules = DESTINATION_RULES[destination];
  let body = removeForbiddenChars(destination, baseText.trim()).trim();
  if (rules.hashtagMax !== null) body = limitHashtags(body, rules.hashtagMax);
  if (rules.mentionMax !== null) body = limitMentions(body, rules.mentionMax);
  const firstLine = (body.split('\n').find((line) => line.trim() !== '') ?? '')
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const title = rules.titleMax !== null ? clip(firstLine || body.replace(/\s+/g, ' '), rules.titleMax) : null;
  return { title, body: clipBody(destination, body) };
}

export interface MediaCompatibility {
  destination: Destination;
  /** false = a rede recusa este arquivo. */
  ok: boolean;
  /** Por que não pode (quando `ok = false`). */
  reasons: string[];
  /** Pode publicar, mas o resultado depende da conta ou muda de formato. */
  warnings: string[];
}

function minutes(seconds: number): string {
  if (seconds < 60) return `${seconds} segundos`;
  const value = seconds / 60;
  return Number.isInteger(value) ? `${value} ${value === 1 ? 'minuto' : 'minutos'}` : `${seconds} segundos`;
}

/** Confere duração e tamanho de um vídeo contra as regras de um destino. */
export function checkMediaCompatibility(
  destination: Destination,
  media: { durationMs: number; sizeBytes: number },
): MediaCompatibility {
  const rules = DESTINATION_RULES[destination];
  const label = DESTINATION_LABELS[destination];
  const seconds = media.durationMs / 1000;
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (seconds < rules.minDurationSeconds) {
    reasons.push(`${label} exige vídeos de pelo menos ${minutes(rules.minDurationSeconds)}`);
  }
  if (seconds > rules.maxDurationSeconds) {
    reasons.push(`${label} aceita vídeos de até ${minutes(rules.maxDurationSeconds)}`);
  } else if (rules.warnDurationSeconds !== null && seconds > rules.warnDurationSeconds) {
    warnings.push(
      destination === 'TIKTOK_VIDEO'
        ? `Vídeos acima de ${minutes(rules.warnDurationSeconds)} só são aceitos em algumas contas do TikTok`
        : destination === 'FACEBOOK_REELS'
          ? `Vídeos acima de ${minutes(rules.warnDurationSeconds)} saem como vídeo comum da Página, não como Reel`
          : `Vídeos acima de ${minutes(rules.warnDurationSeconds)} exigem canal verificado no YouTube`,
    );
  }
  if (rules.maxSizeBytes !== null && media.sizeBytes > rules.maxSizeBytes) {
    reasons.push(`${label} aceita arquivos de até ${Math.round(rules.maxSizeBytes / MB)} MB`);
  }
  if (destination === 'YOUTUBE_VIDEO' && seconds <= SHORTS_MAX_SECONDS) {
    warnings.push('Vídeo vertical de até 3 minutos é publicado pelo YouTube como Short');
  }
  return { destination, ok: reasons.length === 0, reasons, warnings };
}

/** O YouTube vai classificar este vídeo (vertical) como Short? */
export function isShortDuration(durationMs: number): boolean {
  return durationMs / 1000 <= SHORTS_MAX_SECONDS;
}
