import {
  asArray,
  asRecord,
  type JsonRecord,
  parseJsonSafe,
  readNumber,
  readRecord,
  readString,
  redactSecrets,
} from '../http/json.js';
import type { ProviderHttpResponse } from '../http/provider-http.js';
import type { ProviderError } from '../provider.types.js';
import {
  buildProviderError,
  type ErrorRule,
  ONE_DAY_SECONDS,
  retryAfterFromHeaders,
  ruleFromHttpStatus,
  unexpectedResponseError,
} from './provider-errors.js';

/**
 * Erros da Meta (Facebook e Instagram) — docs/integracoes.md §1.5 e §2.5.
 *
 * A Graph API responde `{"error":{"message","type","code","error_subcode","fbtrace_id"}}`, quase sempre com HTTP 400:
 * a classificação é por `code` e `error_subcode`, nunca pelo status (só 5xx e 429 valem como último recurso).
 * O login do Instagram (api.instagram.com) usa outro formato: `{"error_type","code":400,"error_message"}`.
 *
 * `ProviderError.code` sai como "<code>" ou "<code>/<subcode>" (ex.: "190/463"); no formato do login do Instagram,
 * o `error_type`.
 *
 * Decisões onde a doc não tem um tipo exato:
 *  - "Recriar contêiner" (2207020, 2207053, 2207006) sai como TRANSIENT: o adaptador de publicação olha o `code`
 *    e cria outro contêiner em vez de repetir a mesma chamada.
 *  - Bloqueio de conta (2207051, 2207050, 368) sai como PERMISSION: é definitivo até o dono resolver na rede.
 *  - Limite diário de publicação (2207042) sai com `retryAfterSeconds` de 24 h (janela móvel da doc).
 *  - Quando a rede informa o prazo (`estimated_time_to_regain_access`, em MINUTOS, no cabeçalho
 *    `X-Business-Use-Case-Usage`), ele vira `retryAfterSeconds`.
 */
export type MetaNetwork = 'FACEBOOK' | 'INSTAGRAM';

export interface MetaErrorInfo {
  code: number | null;
  subcode: number | null;
  type: string | null;
  message: string | null;
  traceId: string | null;
}

const blocked: ErrorRule = {
  kind: 'PERMISSION',
  message: (label) =>
    `O ${label} restringiu esta conta (bloqueio ou suspeita de spam). Resolva a pendência no aplicativo do ${label} e tente de novo.`,
};
const content = (message: (label: string) => string): ErrorRule => ({ kind: 'CONTENT', message });

const VIDEO_FORMAT = content((label) => `O ${label} não aceitou o formato do vídeo.`);
const CAPTION_TOO_LONG = content((label) => `A legenda passa do tamanho aceito pelo ${label}.`);
const VIDEO_URL = content((label) => `O ${label} não conseguiu baixar o vídeo no endereço informado.`);
const INVALID_PARAM = content((label) => `O ${label} recusou a requisição: parâmetro inválido ou ausente.`);

/** Subcódigos têm prioridade: o mesmo `code` muda de classe conforme o subcódigo (ex.: 4 e 4/2207051). */
const BY_SUBCODE: Record<number, ErrorRule> = {
  // Instagram: transitórios (§1.5)
  2207003: { kind: 'TRANSIENT' },
  2207001: { kind: 'TRANSIENT' },
  2207032: { kind: 'TRANSIENT' },
  2207008: { kind: 'TRANSIENT' },
  2207027: { kind: 'TRANSIENT', message: (label) => `O ${label} ainda está processando o vídeo.` },
  // Instagram: recriar o contêiner
  2207020: { kind: 'TRANSIENT' },
  2207053: { kind: 'TRANSIENT' },
  2207006: { kind: 'TRANSIENT' },
  // Instagram: conteúdo
  2207026: VIDEO_FORMAT,
  2207010: CAPTION_TOO_LONG,
  2207040: content((label) => `A legenda tem mais de 20 menções (@), o máximo do ${label}.`),
  2207023: content((label) => `O ${label} não aceitou este tipo de mídia.`),
  2207057: content(() => 'O ponto escolhido para a capa fica fora da duração do vídeo.'),
  2207052: VIDEO_URL,
  // Instagram: limite diário de publicação (janela móvel de 24 h)
  2207042: {
    kind: 'RATE_LIMIT',
    message: (label) =>
      `Esta conta atingiu o limite diário de publicações do ${label}. Tente de novo em 24 horas.`,
    retryAfterSeconds: ONE_DAY_SECONDS,
  },
  // Instagram: bloqueio de conta
  2207051: blocked,
  2207050: blocked,
  // Facebook (§2.5)
  2853006: {
    kind: 'PERMISSION',
    message: () =>
      'A conta conectada não tem permissão para criar conteúdo nesta Página. Peça a tarefa "Criar conteúdo" a um administrador da Página.',
  },
  2069032: {
    kind: 'AUTH',
    message: () =>
      'O Facebook exige o acesso da Página para esta ação. Reconecte a conta e selecione a Página.',
  },
};

const BY_CODE: Record<number, ErrorRule> = {
  // Token inválido, expirado ou revogado
  190: { kind: 'AUTH' },
  102: { kind: 'AUTH' },
  // Limites
  4: { kind: 'RATE_LIMIT' },
  17: { kind: 'RATE_LIMIT' },
  32: { kind: 'RATE_LIMIT' },
  613: { kind: 'RATE_LIMIT' },
  341: { kind: 'RATE_LIMIT' },
  80001: { kind: 'RATE_LIMIT' },
  80002: { kind: 'RATE_LIMIT' },
  9: { kind: 'RATE_LIMIT' },
  // Permissão (200 a 299 é tratado como faixa)
  3: { kind: 'PERMISSION' },
  10: { kind: 'PERMISSION' },
  25: blocked,
  368: blocked,
  // Transitórios
  1: { kind: 'TRANSIENT' },
  2: { kind: 'TRANSIENT' },
  [-1]: { kind: 'TRANSIENT' },
  [-2]: { kind: 'TRANSIENT' },
  24: { kind: 'TRANSIENT' },
  9007: { kind: 'TRANSIENT', message: (label) => `O ${label} ainda está processando o vídeo.` },
  // Vídeo comum de Página (referência de `/{page-id}/videos`, docs/integracoes.md §8.10)
  6001: { kind: 'TRANSIENT' },
  6000: VIDEO_FORMAT,
  382: content((label) => `O ${label} recusou o vídeo: o arquivo é pequeno demais.`),
  389: VIDEO_URL,
  // Conteúdo
  100: INVALID_PARAM,
  352: VIDEO_FORMAT,
  36004: CAPTION_TOO_LONG,
  9004: VIDEO_URL,
  506: content((label) => `O ${label} recusou a publicação por ser igual a uma publicação recente.`),
  1363040: content((label) => `O ${label} recusou o vídeo: a proporção não é aceita para Reels.`),
  1363127: content((label) => `O ${label} recusou o vídeo: a resolução não é aceita para Reels.`),
  1363128: content((label) => `O ${label} recusou o vídeo: a duração precisa ficar entre 3 e 90 segundos.`),
  1363129: content(
    (label) => `O ${label} recusou o vídeo: a taxa de quadros precisa ficar entre 24 e 60 fps.`,
  ),
};

/** Nomes de erro do envio de Reels do Facebook (§2.5): repetir ou retomar o envio. */
const TRANSIENT_TYPES = new Set(['ProcessingFailedError', 'OffsetInvalidError', 'PartialRequestError']);

/** Lê o erro de uma resposta da Meta; null quando o corpo não traz erro. */
export function readMetaError(body: unknown): MetaErrorInfo | null {
  const graph = readRecord(body, 'error');
  if (graph) {
    return {
      code: readNumber(graph, 'code'),
      subcode: readNumber(graph, 'error_subcode'),
      type: readString(graph, 'type'),
      message: readString(graph, 'message'),
      traceId: readString(graph, 'fbtrace_id'),
    };
  }
  // Formato do login do Instagram: o `code` ali é o status HTTP, não um código da Graph API.
  const loginType = readString(body, 'error_type');
  if (loginType) {
    return {
      code: null,
      subcode: null,
      type: loginType,
      message: readString(body, 'error_message'),
      traceId: null,
    };
  }
  return null;
}

/**
 * Prazo informado pela Meta para voltar a chamar, em segundos: o maior `estimated_time_to_regain_access`
 * (minutos) do cabeçalho `X-Business-Use-Case-Usage`; sem ele, o cabeçalho padrão `Retry-After`.
 */
export function metaRetryAfterSeconds(headers: Headers, now: Date = new Date()): number | undefined {
  const raw = headers.get('x-business-use-case-usage');
  if (raw) {
    let minutes = 0;
    for (const entries of Object.values(asRecord(parseJsonSafe(raw)) ?? {})) {
      for (const entry of asArray(entries)) {
        const value = readNumber(entry, 'estimated_time_to_regain_access');
        if (value !== null && value > minutes) minutes = value;
      }
    }
    if (minutes > 0) return Math.ceil(minutes * 60);
  }
  return retryAfterFromHeaders(headers, now);
}

function ruleFor(info: MetaErrorInfo, httpStatus: number): ErrorRule {
  const { code, subcode, type } = info;
  if (subcode !== null && BY_SUBCODE[subcode]) return BY_SUBCODE[subcode];
  // Os códigos de vídeo do Facebook (1363xxx) podem vir em `code` ou em `error_subcode`.
  if (subcode !== null && subcode >= 1363000 && BY_CODE[subcode]) return BY_CODE[subcode];
  if (code !== null) {
    if (BY_CODE[code]) return BY_CODE[code];
    if (code >= 200 && code <= 299) return { kind: 'PERMISSION' };
  }
  if (type !== null && TRANSIENT_TYPES.has(type)) return { kind: 'TRANSIENT' };
  return ruleFromHttpStatus(httpStatus, false);
}

/** A resposta é um erro da Meta? (status de falha ou corpo com `error`). */
export function isMetaError(response: ProviderHttpResponse): boolean {
  return !response.ok || readMetaError(response.body) !== null;
}

/** Converte uma resposta de erro da Meta em `ProviderError` já classificado. */
export function classifyMetaError(
  network: MetaNetwork,
  response: ProviderHttpResponse,
  now: Date = new Date(),
): ProviderError {
  const info = readMetaError(response.body) ?? {
    code: null,
    subcode: null,
    type: null,
    message: null,
    traceId: null,
  };
  const rule = ruleFor(info, response.status);
  const code =
    info.code !== null
      ? info.subcode !== null
        ? `${info.code}/${info.subcode}`
        : String(info.code)
      : (info.type ?? null);
  return buildProviderError(
    rule,
    {
      network,
      httpStatus: response.status,
      code,
      networkMessage: info.message ? redactSecrets(info.message) : null,
      traceId: info.traceId,
    },
    rule.kind === 'RATE_LIMIT' ? metaRetryAfterSeconds(response.headers, now) : undefined,
  );
}

/** Devolve o corpo JSON (objeto) de uma resposta de sucesso; lança o `ProviderError` classificado se for erro. */
export function ensureMetaOk(
  network: MetaNetwork,
  response: ProviderHttpResponse,
  now: Date = new Date(),
): JsonRecord {
  if (isMetaError(response)) throw classifyMetaError(network, response, now);
  const body = asRecord(response.body);
  if (!body) throw unexpectedResponseError(network, response.status);
  return body;
}

// ── Publicação (Onda 3) ─────────────────────────────────────────────────────
/** Subcódigos do Instagram que pedem um contêiner novo em vez de repetir a chamada (§1.5, "Recriar contêiner"). */
export const INSTAGRAM_RECREATE_CONTAINER_SUBCODES: ReadonlySet<number> = new Set([
  2207020, 2207053, 2207006,
]);
/** Contêiner inexistente ou expirado: a doc manda tentar 1 ou 2 vezes antes de criar outro (§1.5). */
export const INSTAGRAM_CONTAINER_NOT_FOUND_SUBCODE = 2207008;
/** Mídia ainda não está pronta para publicar: continuar consultando `status_code` (§1.5). */
export const INSTAGRAM_MEDIA_NOT_READY_SUBCODE = 2207027;

/** Subcódigo de um `ProviderError` da Meta (`code` "24/2207008" → 2207008); null quando não há. */
export function metaSubcodeOf(error: ProviderError): number | null {
  const subcode = Number(error.code?.split('/')[1]);
  return Number.isInteger(subcode) && subcode > 0 ? subcode : null;
}

/**
 * Contêiner do Instagram com `status_code=ERROR`. O campo `status` traz o subcódigo do erro (referência
 * ig-container), classificado pela mesma tabela das respostas de erro; sem subcódigo conhecido sai como CONTENT.
 * `ProviderError.code` sai como "container_error" ou "container_error/<subcódigo>".
 */
export function classifyInstagramContainerFailure(status: string | null): ProviderError {
  const subcode = Number(/\b(\d{7})\b/.exec(status ?? '')?.[1]);
  const known = Number.isInteger(subcode) ? BY_SUBCODE[subcode] : undefined;
  return buildProviderError(
    known ??
      content(
        (label) =>
          `O ${label} não conseguiu processar o vídeo. Confira o formato (MP4 ou MOV, H.264 ou HEVC, áudio AAC) e a duração (de 3 segundos a 15 minutos).`,
      ),
    {
      network: 'INSTAGRAM',
      httpStatus: 200,
      code: Number.isInteger(subcode) ? `container_error/${subcode}` : 'container_error',
      networkMessage: status ? redactSecrets(status) : null,
      traceId: null,
    },
  );
}

/**
 * Erro do envio de bytes para `rupload.facebook.com`. Além do formato da Graph API, a resposta pode trazer
 * `debug_info` com `retriable`, `type` e `message` (§1.2). Os tipos `ProcessingFailedError`, `OffsetInvalidError`
 * e `PartialRequestError` (§2.5) e tudo que vier marcado como `retriable` saem como TRANSIENT: o adaptador
 * consulta o status e retoma do ponto informado pela rede.
 */
export function classifyMetaUploadError(
  network: MetaNetwork,
  response: ProviderHttpResponse,
  now: Date = new Date(),
): ProviderError {
  if (readMetaError(response.body)) return classifyMetaError(network, response, now);
  const debug = readRecord(response.body, 'debug_info');
  const type = readString(debug, 'type');
  const retriable = asRecord(debug)?.['retriable'] === true;
  const message = readString(debug, 'message');
  const rule: ErrorRule =
    retriable || (type !== null && TRANSIENT_TYPES.has(type))
      ? { kind: 'TRANSIENT' }
      : ruleFromHttpStatus(response.status, false);
  return buildProviderError(rule, {
    network,
    httpStatus: response.status,
    code: type ?? 'upload_failed',
    networkMessage: message ? redactSecrets(message) : null,
    traceId: null,
  });
}

/**
 * Reel do Facebook que a rede não conseguiu enviar ou processar (`video_status` `error`/`upload_failed` ou erro em
 * uma das fases de `status`, §2.2). Com um código de vídeo conhecido (1363xxx) vale a mensagem da tabela; sem ele,
 * CONTENT com as exigências do formato. O texto original da rede fica só no diagnóstico (`cause`).
 */
export function classifyFacebookVideoFailure(
  phaseError: unknown,
  videoStatus: string | null,
  /** `video` = vídeo comum da Página (decisão P8): a mensagem não cita as exigências de Reels. */
  format: 'reel' | 'video' = 'reel',
): ProviderError {
  const code = readNumber(phaseError, 'code');
  const message = readString(phaseError, 'message');
  const known = code !== null ? BY_CODE[code] : undefined;
  return buildProviderError(
    known?.kind === 'CONTENT'
      ? known
      : content(
          (label) =>
            format === 'video'
              ? `O ${label} não conseguiu processar o vídeo. Confira se o arquivo é um MP4 válido (H.264 e áudio AAC).`
              : `O ${label} não conseguiu processar o vídeo. Reels exigem MP4 vertical (9:16), pelo menos 540x960, de 24 a 60 fps e de 3 a 90 segundos.`,
        ),
    {
      network: 'FACEBOOK',
      httpStatus: 200,
      code: code !== null ? String(code) : (videoStatus ?? 'video_error'),
      networkMessage: message ? redactSecrets(message) : null,
      traceId: null,
    },
  );
}
