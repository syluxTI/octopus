import { isMetaError } from '../errors/meta.errors.js';
import { readString } from '../http/json.js';
import type { ProviderHttpClient } from '../http/provider-http.js';

/**
 * LINK DO POST DO FACEBOOK (Reel ou vídeo comum de Página) — docs/integracoes.md §8.10.
 *
 *  1. Pela API: `GET /<video-id>?fields=permalink_url`. O exemplo oficial devolve um CAMINHO
 *     (`/<página>/videos/<id>/`), que é completado com `https://www.facebook.com`; endereço completo só é aceito se
 *     for https em facebook.com.
 *  2. Se a API não devolver (campo ausente, erro, rede fora): o endereço canônico montado com os ids —
 *     `https://www.facebook.com/<page-id>/videos/<video-id>/` (o mesmo formato do exemplo oficial, com o id da
 *     Página no lugar do nome) para vídeo comum e `https://www.facebook.com/reel/<video-id>` para Reel.
 * Nunca lança e nunca devolve vazio: uma entrega publicada do Facebook com id de vídeo sempre tem link.
 */
export type FacebookVideoFormat = 'reel' | 'video';

const SITE = 'https://www.facebook.com';
const NETWORK = 'FACEBOOK' as const;
const PERMALINK_TIMEOUT_MS = 10_000;

/** Formato gravado no estado do adaptador (`platformState.format`); sem ele, Reel (o único formato antes da P8). */
export function facebookFormatOf(state: unknown): FacebookVideoFormat {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)['format'] === 'video'
    ? 'video'
    : 'reel';
}

export function canonicalFacebookPermalink(input: {
  pageId: string;
  videoId: string;
  format: FacebookVideoFormat;
}): string {
  const videoId = encodeURIComponent(input.videoId);
  return input.format === 'video'
    ? `${SITE}/${encodeURIComponent(input.pageId)}/videos/${videoId}/`
    : `${SITE}/reel/${videoId}`;
}

/** Normaliza o `permalink_url` devolvido pela rede; null quando não serve como link público. */
export function normalizeFacebookPermalink(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return `${SITE}${trimmed}`;
  try {
    const url = new URL(trimmed);
    const onFacebook = url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com');
    return url.protocol === 'https:' && onFacebook ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function fetchFacebookPermalink(input: {
  http: ProviderHttpClient;
  /** `https://<host>/<versão>`. */
  base: string;
  accessToken: string;
  pageId: string;
  videoId: string;
  format: FacebookVideoFormat;
  signal?: AbortSignal;
}): Promise<string> {
  const canonical = canonicalFacebookPermalink(input);
  try {
    const response = await input.http.request({
      network: NETWORK,
      url: `${input.base}/${encodeURIComponent(input.videoId)}`,
      query: { fields: 'permalink_url', access_token: input.accessToken },
      timeoutMs: PERMALINK_TIMEOUT_MS,
      signal: input.signal,
    });
    if (isMetaError(response)) return canonical;
    return normalizeFacebookPermalink(readString(response.body, 'permalink_url')) ?? canonical;
  } catch {
    // O post já existe: a falta do link da API não é erro (vale o endereço canônico).
    return canonical;
  }
}
