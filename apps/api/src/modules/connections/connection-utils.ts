import { NETWORK_LABELS, type Network } from '@octopus/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { ProviderError } from '../../providers/provider.types.js';

/**
 * Chave reservada em `SocialAccount.meta` (só Facebook): momento em que se descobriu que o acesso da CONTA venceu
 * ou foi recusado. A conexão continua ACTIVE (quem publica é o token de cada Página); as rotas de fanpages
 * respondem CONNECTION_EXPIRED enquanto a chave existir. Reconectar apaga a chave.
 */
export const ACCOUNT_ACCESS_EXPIRED_KEY = 'accountAccessExpiredAt';

const MAX_REASON_LENGTH = 300;
const SECRET_KEY = /token|secret|password|senha|authorization|cookie|credential/i;
const MAX_META_DEPTH = 6;

/** `meta` (JSON do banco) como objeto simples; qualquer outra coisa vira `{}`. */
export function readMeta(meta: unknown): Record<string, unknown> {
  return meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    ? { ...(meta as Record<string, unknown>) }
    : {};
}

/** Valor para uma coluna JSON opcional: objeto vazio vira NULL no banco. */
export function toJsonColumn(meta: Record<string, unknown>): Prisma.InputJsonObject | typeof Prisma.DbNull {
  return Object.keys(meta).length > 0 ? (meta as Prisma.InputJsonObject) : Prisma.DbNull;
}

/**
 * Dados extras vindos do provedor, prontos para gravar em `meta`: descarta, em qualquer profundidade, chaves com
 * cara de segredo. O provedor já não deveria mandar tokens ali; isto é a segunda barreira.
 */
export function sanitizeProviderMeta(input: unknown, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (value === undefined || SECRET_KEY.test(key) || key === ACCOUNT_ACCESS_EXPIRED_KEY) continue;
    const clean = sanitizeMetaValue(value, depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function sanitizeMetaValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_META_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetaValue(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (typeof value === 'object') return sanitizeProviderMeta(value, depth);
  return undefined;
}

/** Tira do texto qualquer segredo conhecido (token, código de autorização...) antes de gravar ou registrar. */
export function scrubSecrets(text: string, secrets: readonly (string | null | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) result = result.split(secret).join('[omitido]');
  }
  return result;
}

/** Motivo curto e legível para `statusReason`, auditoria e log (sem segredos conhecidos). */
export function safeReason(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  const clean = scrubSecrets(text, secrets).replace(/\s+/g, ' ').trim();
  return clean.length > MAX_REASON_LENGTH ? `${clean.slice(0, MAX_REASON_LENGTH - 1)}…` : clean;
}

/** Descrição de uma falha para log e auditoria: tipo e mensagem da rede, sem segredos. */
export function describeFailure(
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  if (error instanceof ProviderError) {
    const code = error.code ? ` [${error.code}]` : '';
    return safeReason(`${error.kind}${code}: ${error.message}`, secrets);
  }
  return safeReason(error instanceof Error ? `${error.name}: ${error.message}` : String(error), secrets);
}

export function expiredReason(network: Network): string {
  return `O acesso ao ${NETWORK_LABELS[network]} expirou ou foi revogado. Reconecte a conta.`;
}

export function reconnectDeadlineReason(network: Network): string {
  return `O prazo de acesso ao ${NETWORK_LABELS[network]} chegou ao fim. Reconecte a conta.`;
}

export function unreadableTokenReason(): string {
  return 'Não foi possível ler o acesso guardado desta conta. Reconecte a conta.';
}

/** Motivo de EXPIRED/ERROR a partir do erro da rede; cai no texto padrão quando a rede não disse nada útil. */
export function reasonFromProviderError(
  error: ProviderError,
  network: Network,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  const message = safeReason(error.message, secrets);
  return message.length >= 8 ? message : expiredReason(network);
}
