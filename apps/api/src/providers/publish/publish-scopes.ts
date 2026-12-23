import type { Network } from '@octopus/shared';
import { ProviderError } from '../provider.types.js';

/**
 * PERMISSÕES EXIGIDAS PARA PUBLICAR, conferidas contra as que a conta concedeu no login (`SocialAccount.scopes`).
 *
 * TikTok (decisão D15): o envio como rascunho usa `video.upload` (docs/integracoes.md §8.9). Contas conectadas
 * antes da mudança só concederam `video.publish` e precisam reconectar. A falta da permissão sai como AUTH com o
 * código `SCOPE_MISSING_CODE`: quem recebe marca a conexão como EXPIRED (pede reconexão) SEM tentar renovar o
 * token — a renovação devolve as mesmas permissões e não resolve.
 */
export const SCOPE_MISSING_CODE = 'scope_missing';

export const TIKTOK_UPLOAD_SCOPE = 'video.upload';
export const TIKTOK_RECONNECT_FOR_DRAFTS_MESSAGE =
  'Reconecte a conta do TikTok para autorizar o envio de rascunhos.';

const REQUIRED_PUBLISH_SCOPES: Partial<Record<Network, { scope: string; message: string }>> = {
  TIKTOK: { scope: TIKTOK_UPLOAD_SCOPE, message: TIKTOK_RECONNECT_FOR_DRAFTS_MESSAGE },
};

/** Erro AUTH de permissão que falta (a conta precisa reconectar). */
export function scopeMissingError(message: string, httpStatus?: number): ProviderError {
  return new ProviderError('AUTH', message, { code: SCOPE_MISSING_CODE, httpStatus });
}

/** O erro é "falta permissão concedida pela conta" (reconectar, sem renovar o token)? */
export function isScopeMissing(error: unknown): boolean {
  return error instanceof ProviderError && error.kind === 'AUTH' && error.code === SCOPE_MISSING_CODE;
}

/**
 * Confere as permissões gravadas da conta. Lista vazia = desconhecidas (a rede não informou): não recusa, e a
 * própria rede responde se faltar. Devolve o erro a lançar, ou null.
 */
export function missingPublishScopeError(network: Network, granted: readonly string[]): ProviderError | null {
  const required = REQUIRED_PUBLISH_SCOPES[network];
  if (!required || granted.length === 0) return null;
  return granted.includes(required.scope) ? null : scopeMissingError(required.message);
}
