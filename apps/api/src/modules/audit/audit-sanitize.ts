/**
 * Saneamento do `meta` da auditoria: NUNCA grava senha, token, segredo, código OAuth, cookie ou hash.
 * Chaves sensíveis são descartadas; textos longos são truncados; a profundidade é limitada.
 */
const SENSITIVE_KEY = /pass(word|wd)|senha|secret|token|authorization|cookie|otp|hash|csrf|credential|api_?key/i;
const SENSITIVE_EXACT = new Set(['code', 'state', 'code_verifier', 'codeverifier']);

const MAX_DEPTH = 4;
const MAX_STRING = 500;
const MAX_KEYS = 50;

export function sanitizeMeta(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return null;
  if (typeof input === 'string') return input.length > MAX_STRING ? `${input.slice(0, MAX_STRING)}…` : input;
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input === 'boolean') return input;
  if (typeof input === 'bigint') return input.toString();
  if (input instanceof Date) return input.toISOString();
  if (depth >= MAX_DEPTH) return '[omitido]';
  if (Array.isArray(input)) return input.slice(0, MAX_KEYS).map((item) => sanitizeMeta(item, depth + 1));
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>).slice(0, MAX_KEYS)) {
      if (value === undefined) continue;
      if (SENSITIVE_KEY.test(key) || SENSITIVE_EXACT.has(key.toLowerCase())) continue;
      out[key] = sanitizeMeta(value, depth + 1);
    }
    return out;
  }
  return '[omitido]';
}

/** Objeto pronto para a coluna JSON, ou null quando não sobra nada. */
export function sanitizeMetaObject(
  input: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
  if (!input) return null;
  const result = sanitizeMeta(input);
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  return Object.keys(result).length > 0 ? (result as Record<string, unknown>) : null;
}
