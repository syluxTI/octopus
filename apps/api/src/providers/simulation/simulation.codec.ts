import { createHash } from 'node:crypto';
import { type ErrorKind, NETWORK_LABELS, type Network } from '@octopus/shared';
import { ProviderError } from '../provider.types.js';

/**
 * FORMATO DOS CÓDIGOS E TOKENS DA SIMULAÇÃO — tudo que a simulação "sabe" está escrito no próprio valor.
 *
 * Não há estado em memória nem em disco: a conta é identificada por um texto (`accountId`) embutido no código de
 * autorização e em todo token derivado dele; nomes, perfis e Páginas saem de um hash desse identificador. Depois de
 * reiniciar o processo, o mesmo token continua levando à mesma conta.
 *
 *   código de autorização   sim-code.<rede>.<conta>[.<desafio PKCE>]
 *   token de acesso         sim-at.<rede>.<conta>.<vence em (epoch s)>.<geração>
 *   refresh token           sim-rt.<rede>.<conta>.<vence em (epoch s) | 0 = sem prazo>.<geração>
 *   token de Página         sim-pt.facebook.<conta>.<nº da Página>
 *
 * `<rede>` em minúsculas; `<conta>` em base64url. A "geração" cresce a cada renovação (o token novo é sempre
 * diferente do anterior).
 *
 * PROVOCAR FALHAS (sem estado global): a falha vai escrita no identificador da conta, como o marcador
 * `falha-<operação>-<tipo>`. Toda chamada daquela operação com um código/token dessa conta lança o `ProviderError`
 * do tipo pedido. Monte o marcador com `simulationFailureMarker` e o código com `simulationCode`:
 *
 *   const conta = `sim-tt-${simulationFailureMarker('refresh', 'AUTH')}`;   // "sim-tt-falha-refresh-auth"
 *   const code = simulationCode('TIKTOK', conta);        // entregue este `code` no retorno do OAuth
 *   // ...ou reconecte com `accountHint: conta`. A partir daí `refresh` dessa conta lança AUTH.
 *
 * Operações do login: `troca` (exchangeCode), `refresh`, `conta` (fetchAccount), `paginas` (listPages),
 * `pagina` (checkProfileToken) e `revogar` (revoke). As simulações de publicação (Onda 3) e de métricas (Onda 4)
 * podem usar outras palavras com as mesmas funções (`simulationFailureOf` / `throwSimulatedFailure`).
 * Tipos: auth, transitoria, limite, permissao, conteudo, desconhecida.
 */

export const SIMULATION_PREFIX = 'sim-';

export type SimulationTokenKind = 'code' | 'at' | 'rt' | 'pt';

const NETWORK_SLUG: Record<Network, string> = {
  FACEBOOK: 'facebook',
  INSTAGRAM: 'instagram',
  TIKTOK: 'tiktok',
  YOUTUBE: 'youtube',
};

/** Abreviação usada nos identificadores de conta criados pela simulação ("sim-ig-..."). */
export const SIMULATION_ACCOUNT_PREFIX: Record<Network, string> = {
  FACEBOOK: 'sim-fb-',
  INSTAGRAM: 'sim-ig-',
  TIKTOK: 'sim-tt-',
  YOUTUBE: 'sim-yt-',
};

const FAILURE_KINDS: Record<string, ErrorKind> = {
  auth: 'AUTH',
  transitoria: 'TRANSIENT',
  limite: 'RATE_LIMIT',
  permissao: 'PERMISSION',
  conteudo: 'CONTENT',
  desconhecida: 'UNKNOWN',
};

const FAILURE_MESSAGES: Record<ErrorKind, (label: string) => string> = {
  AUTH: (label) =>
    `A conexão com o ${label} expirou ou foi revogada (falha simulada). Conecte a conta novamente.`,
  TRANSIENT: (label) => `O ${label} está instável no momento (falha simulada). Tente de novo em instantes.`,
  RATE_LIMIT: (label) => `O ${label} limitou as requisições por enquanto (falha simulada).`,
  PERMISSION: (label) => `Falta permissão para esta ação no ${label} (falha simulada).`,
  CONTENT: (label) => `O ${label} recusou o conteúdo enviado (falha simulada).`,
  UNKNOWN: (label) => `O ${label} devolveu um erro inesperado (falha simulada).`,
};

const encode = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');
const decode = (value: string): string => Buffer.from(value, 'base64url').toString('utf8');

/** Hash estável de um texto: base de todos os dados derivados da simulação. */
export function simulationHash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Marcador que, dentro do identificador de uma conta, faz `operation` falhar com `kind`. */
export function simulationFailureMarker(operation: string, kind: ErrorKind): string {
  const slug = Object.entries(FAILURE_KINDS).find(([, value]) => value === kind)?.[0] ?? 'desconhecida';
  return `falha-${operation}-${slug}`;
}

/** Tipo de falha marcado para `operation` no identificador da conta; null quando não há. */
export function simulationFailureOf(accountId: string, operation: string): ErrorKind | null {
  for (const [slug, kind] of Object.entries(FAILURE_KINDS)) {
    if (accountId.includes(`falha-${operation}-${slug}`)) return kind;
  }
  return null;
}

/** Lança a falha marcada para `operation` na conta, se houver. */
export function throwSimulatedFailure(network: Network, accountId: string, operation: string): void {
  const kind = simulationFailureOf(accountId, operation);
  if (!kind) return;
  throw new ProviderError(kind, FAILURE_MESSAGES[kind](NETWORK_LABELS[network]), {
    code: `simulated_${operation}_${kind.toLowerCase()}`,
    retryAfterSeconds: kind === 'RATE_LIMIT' ? 60 : undefined,
  });
}

/** Identificador de uma conta nova a partir de uma semente (o `state` do login). */
export function simulationAccountId(network: Network, seed: string): string {
  return `${SIMULATION_ACCOUNT_PREFIX[network]}${simulationHash(`${network}:${seed}`).toString('hex').slice(0, 12)}`;
}

/** Código de autorização que leva à conta `accountId` (use nos testes para escolher a conta ou provocar falhas). */
export function simulationCode(network: Network, accountId: string, codeChallenge?: string): string {
  const parts = [`${SIMULATION_PREFIX}code`, NETWORK_SLUG[network], encode(accountId)];
  if (codeChallenge) parts.push(encode(codeChallenge));
  return parts.join('.');
}

export function simulationAccessToken(
  network: Network,
  accountId: string,
  expiresAt: Date,
  generation: number,
): string {
  return [
    `${SIMULATION_PREFIX}at`,
    NETWORK_SLUG[network],
    encode(accountId),
    Math.floor(expiresAt.getTime() / 1000),
    generation,
  ].join('.');
}

/** `expiresAt` null = refresh token sem prazo. */
export function simulationRefreshToken(
  network: Network,
  accountId: string,
  expiresAt: Date | null,
  generation: number,
): string {
  return [
    `${SIMULATION_PREFIX}rt`,
    NETWORK_SLUG[network],
    encode(accountId),
    expiresAt ? Math.floor(expiresAt.getTime() / 1000) : 0,
    generation,
  ].join('.');
}

/** Token da Página de número `pageNumber` (1 a 7) da conta. */
export function simulationPageToken(accountId: string, pageNumber: number): string {
  return [`${SIMULATION_PREFIX}pt`, NETWORK_SLUG.FACEBOOK, encode(accountId), pageNumber].join('.');
}

export interface SimulationToken {
  kind: SimulationTokenKind;
  network: Network;
  accountId: string;
  /** `at`/`rt`: vencimento (null = sem prazo). */
  expiresAt: Date | null;
  /** `at`/`rt`: geração. `pt`: número da Página. */
  serial: number;
  /** `code`: desafio PKCE informado no login, se houve. */
  codeChallenge: string | null;
}

/** Lê um código ou token da simulação; null quando o valor não é da simulação ou está malformado. */
export function parseSimulationToken(value: string): SimulationToken | null {
  const [head, slug, account, third, fourth, ...rest] = value.split('.');
  if (!head?.startsWith(SIMULATION_PREFIX) || !slug || !account || rest.length > 0) return null;
  const kind = head.slice(SIMULATION_PREFIX.length);
  const network = (Object.keys(NETWORK_SLUG) as Network[]).find(
    (candidate) => NETWORK_SLUG[candidate] === slug,
  );
  const accountId = decode(account);
  if (!network || accountId === '') return null;

  if (kind === 'code') {
    if (fourth !== undefined) return null;
    return {
      kind,
      network,
      accountId,
      expiresAt: null,
      serial: 0,
      codeChallenge: third ? decode(third) : null,
    };
  }
  if (kind === 'pt') {
    const pageNumber = Number(third);
    if (fourth !== undefined || !Number.isInteger(pageNumber) || pageNumber < 1) return null;
    return { kind, network, accountId, expiresAt: null, serial: pageNumber, codeChallenge: null };
  }
  if (kind === 'at' || kind === 'rt') {
    const expiry = Number(third);
    const generation = Number(fourth);
    if (!Number.isInteger(expiry) || expiry < 0 || !Number.isInteger(generation) || generation < 0)
      return null;
    return {
      kind,
      network,
      accountId,
      expiresAt: expiry === 0 ? null : new Date(expiry * 1000),
      serial: generation,
      codeChallenge: null,
    };
  }
  return null;
}
