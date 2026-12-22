import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ASSINATURA DOS WEBHOOKS DO TIKTOK — docs/integracoes.md §8.11
 * (https://developers.tiktok.com/doc/webhooks-verification).
 *
 *   Cabeçalho  `TikTok-Signature: t=<timestamp>,s=<assinatura>`
 *   Conferência  HMAC-SHA256 de `<t>.<corpo bruto>` com o `client_secret` do aplicativo como chave, comparado com
 *                `s`; depois, a diferença entre o `t` e a hora atual precisa ser aceitável.
 *
 * A página não diz como a assinatura é codificada (o exemplo é hexadecimal: aqui só hexadecimal é aceito) nem
 * recomenda uma tolerância para o `t`. DECISÃO: como o TikTok reenvia um aviso por até 72 horas e a doc não diz se
 * o reenvio é assinado de novo, o `t` vale por 73 horas para trás e 5 minutos para a frente. A repetição de um
 * aviso antigo é inofensiva: todo o tratamento é idempotente e condicional à situação da entrega.
 */
export const TIKTOK_SIGNATURE_HEADER = 'tiktok-signature';
export const TIKTOK_SIGNATURE_MAX_AGE_SECONDS = 73 * 60 * 60;
export const TIKTOK_SIGNATURE_MAX_AHEAD_SECONDS = 5 * 60;

export type TikTokSignatureVerdict = 'ok' | 'missing' | 'malformed' | 'mismatch' | 'stale';

/** Assinatura (hex) de um corpo: usada na conferência e pelos testes para montar avisos válidos. */
export function signTikTokPayload(secret: string, timestamp: string | number, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

export function verifyTikTokSignature(input: {
  header: string | undefined;
  rawBody: Buffer;
  secret: string;
  now: Date;
}): TikTokSignatureVerdict {
  if (!input.header) return 'missing';
  let timestamp: string | null = null;
  let signature: string | null = null;
  for (const piece of input.header.split(',')) {
    const at = piece.indexOf('=');
    if (at <= 0) continue;
    const key = piece.slice(0, at).trim();
    const value = piece.slice(at + 1).trim();
    if (key === 't' && timestamp === null) timestamp = value;
    else if (key === 's' && signature === null) signature = value;
  }
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/i.test(signature)) {
    return 'malformed';
  }
  const expected = Buffer.from(signTikTokPayload(input.secret, timestamp, input.rawBody), 'hex');
  const received = Buffer.from(signature, 'hex');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return 'mismatch';

  const ageSeconds = input.now.getTime() / 1000 - Number(timestamp);
  if (ageSeconds > TIKTOK_SIGNATURE_MAX_AGE_SECONDS || ageSeconds < -TIKTOK_SIGNATURE_MAX_AHEAD_SECONDS) {
    return 'stale';
  }
  return 'ok';
}
