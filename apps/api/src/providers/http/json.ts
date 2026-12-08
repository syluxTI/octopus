/**
 * Leitura segura de JSON vindo das redes: nada aqui confia no formato da resposta.
 * Reutilizável pelos adaptadores de publicação (Onda 3) e de métricas (Onda 4).
 */

export type JsonRecord = Record<string, unknown>;

/** O valor como objeto JSON, ou null (listas e primitivos não contam). */
export function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : null;
}

/** O valor como lista, ou lista vazia. */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/** Texto não vazio em `source[key]` (número vira texto), ou null. */
export function readString(source: unknown, key: string): string | null {
  const value = asRecord(source)?.[key];
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' ? null : text;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Número finito em `source[key]` (aceita texto numérico: várias redes mandam contadores como texto), ou null. */
export function readNumber(source: unknown, key: string): number | null {
  const value = asRecord(source)?.[key];
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function readBoolean(source: unknown, key: string): boolean | null {
  const value = asRecord(source)?.[key];
  return typeof value === 'boolean' ? value : null;
}

export function readRecord(source: unknown, key: string): JsonRecord | null {
  return asRecord(asRecord(source)?.[key]);
}

export function readArray(source: unknown, key: string): unknown[] {
  return asArray(asRecord(source)?.[key]);
}

/** `JSON.parse` que não lança: texto vazio ou inválido vira null. */
export function parseJsonSafe(text: string): unknown {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Sequências com cara de token, código de autorização ou URL assinada. */
const TOKEN_LIKE = /[A-Za-z0-9_\-.|~+/=%:?&@#]{24,}/g;
const REDACTED = '[oculto]';

/**
 * Mascara segredos em um texto vindo da rede antes de ele ir para diagnóstico: os valores informados em
 * `secrets` e qualquer sequência longa com cara de token. O resultado é cortado em 500 caracteres.
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let output = text;
  for (const secret of secrets) {
    if (secret.length >= 4) output = output.split(secret).join(REDACTED);
  }
  return output.replace(TOKEN_LIKE, REDACTED).slice(0, 500);
}
