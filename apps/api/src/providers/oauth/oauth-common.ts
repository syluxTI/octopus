import { NETWORK_LABELS, type Network } from '@octopus/shared';
import { type OAuthProvider, ProviderError } from '../provider.types.js';

/** Entradas do contrato (`accountHint`, `codeChallenge` e `codeVerifier` são ignorados por quem não os usa). */
export type AuthorizeInput = Parameters<OAuthProvider['buildAuthorizeUrl']>[0];
export type ExchangeInput = Parameters<OAuthProvider['exchangeCode']>[0];

/** Códigos de `ProviderError` de `fetchAccount` que o retorno do login traduz para a tela. */
export const ACCOUNT_MISMATCH_CODE = 'expected_account_missing';
export const SINGLE_ACCOUNT_REQUIRED_CODE = 'single_account_required';

/** Relógio injetável (os testes fixam a hora para conferir as validades). */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** `now + seconds`, ou null quando a rede não informou a validade. */
export function expiresAt(now: Date, seconds: number | null): Date | null {
  return seconds !== null && seconds > 0 ? new Date(now.getTime() + seconds * 1000) : null;
}

/** Lista de permissões a partir do texto da rede (separado por vírgula e/ou espaço) ou de uma lista. */
export function parseScopes(value: unknown): string[] {
  const items = Array.isArray(value)
    ? (value as unknown[])
    : typeof value === 'string'
      ? value.split(/[,\s]+/)
      : [];
  const scopes = items.filter((item): item is string => typeof item === 'string').map((item) => item.trim());
  return [...new Set(scopes.filter((scope) => scope !== ''))];
}

/**
 * Erro na TROCA DO CÓDIGO por tokens: para quem está conectando, a saída é sempre refazer o login. Recusas
 * definitivas da rede (código expirado, já usado ou de outro endereço de retorno) viram AUTH com essa orientação;
 * falhas passageiras, limites, permissões e erros de configuração do aplicativo seguem como vieram.
 *
 * `convertUnknown`: nas redes da Meta a recusa do código chega sem um código próprio (UNKNOWN); nas demais, o
 * UNKNOWN da troca é problema de credencial do aplicativo e não deve virar "conecte de novo".
 */
export function rethrowExchangeFailure(error: unknown, network: Network, convertUnknown: boolean): never {
  if (
    error instanceof ProviderError &&
    (error.kind === 'AUTH' ||
      error.kind === 'CONTENT' ||
      (convertUnknown && error.kind === 'UNKNOWN' && error.code !== 'unexpected_response'))
  ) {
    throw new ProviderError(
      'AUTH',
      `O ${NETWORK_LABELS[network]} não aceitou o código de autorização (expirado ou já usado). Tente conectar de novo.`,
      { code: error.code, httpStatus: error.httpStatus, cause: error.cause },
    );
  }
  throw error;
}

/** Erro AUTH para "não há como renovar": falta o refresh token ou o token atual. */
export function cannotRefreshError(network: Network): ProviderError {
  return new ProviderError(
    'AUTH',
    `Não é possível renovar o acesso ao ${NETWORK_LABELS[network]}. Conecte a conta novamente.`,
    { code: 'missing_token' },
  );
}
