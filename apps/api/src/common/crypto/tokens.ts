import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Primitivas pequenas usadas pela base de acesso (sessão, CSRF, contagem de tentativas de login).
 * A cifra dos tokens das redes NÃO é aqui: fica em infra/crypto.
 */

/** Token opaco aleatório (base64url). 32 bytes = 256 bits. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Chave derivada do APP_SECRET para um propósito ("csrf", "login-email"...): um propósito nunca reaproveita a chave do outro. */
export function deriveKey(secret: string, purpose: string): Buffer {
  // O sal 'polvo' é do nome antigo do sistema e NÃO muda: trocá-lo mudaria todas as chaves derivadas.
  return Buffer.from(hkdfSync('sha256', secret, 'polvo', purpose, 32));
}

export function hmacBase64Url(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

export function hmacHex(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

/** Comparação em tempo constante (tamanhos diferentes = false, sem vazar onde difere). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}
