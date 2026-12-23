import { createHash } from 'node:crypto';
import { NETWORK_LABELS, NETWORK_PROFILE_KIND, type Network } from '@octopus/shared';
import { FACEBOOK_OAUTH_SCOPES, FACEBOOK_PUBLISH_TASK } from '../oauth/facebook.oauth.js';
import { INSTAGRAM_OAUTH_SCOPES } from '../oauth/instagram.oauth.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import { TIKTOK_OAUTH_SCOPES } from '../oauth/tiktok.oauth.js';
import { YOUTUBE_OAUTH_SCOPES } from '../oauth/youtube.oauth.js';
import {
  type OAuthProvider,
  type ProviderAccount,
  ProviderError,
  type ProviderProfile,
  type TokenSet,
} from '../provider.types.js';
import {
  parseSimulationToken,
  simulationAccessToken,
  simulationAccountId,
  simulationCode,
  simulationHash,
  simulationPageToken,
  simulationRefreshToken,
  type SimulationToken,
  type SimulationTokenKind,
  throwSimulatedFailure,
} from './simulation.codec.js';

/**
 * PROVEDOR DE SIMULAÇÃO DO LOGIN — imita as quatro redes quando `PROVIDERS_SIMULATION=true` (recusado em produção).
 * É o ÚNICO lugar do Octopus que finge uma rede; tudo que ele devolve termina em " (simulação)".
 *
 *  - `buildAuthorizeUrl` devolve o próprio `redirectUri` com `code` e `state`: o navegador volta direto para o
 *    retorno do OAuth, sem tela de rede. Com `accountHint` o código leva à MESMA conta; sem ele, a uma conta nova
 *    (derivada do `state`, que é único por tentativa de login).
 *  - SEM ESTADO: conta, perfil e Páginas saem de um hash do identificador que viaja dentro do código e dos tokens
 *    (formato em `simulation.codec.ts`). Reiniciar o processo não muda nada.
 *  - Tokens com prefixo `sim-`. O token de acesso dura 1 hora em todas as redes (acesso curto, para exercitar a
 *    renovação) e é recusado com AUTH depois de vencer. `TokenSet` segue a semântica de cada rede:
 *      Instagram e Facebook  sem refresh token: `refresh` renova o próprio token de acesso. Diferente das redes
 *                            reais, aceita token já vencido: com 1 hora de validade, uma pausa do ambiente de
 *                            desenvolvimento derrubaria todas as conexões. Para testar "não deu para renovar",
 *                            use o marcador `falha-refresh-auth`.
 *      TikTok                refresh token ROTATIVO, com `refreshTokenExpiresAt` de 180 dias contados da primeira
 *                            emissão (a rotação não reinicia o prazo).
 *      YouTube               refresh token fixo, sem prazo.
 *    Por não ter estado, a simulação não consegue recusar um refresh token do TikTok já substituído.
 *  - Facebook: a conta é uma pessoa, sem perfis; `listPages` devolve 7 Páginas, uma delas com `canPublish: false`.
 *  - Endereços públicos apontam para `simulacao.octopus.invalid` (domínio reservado que nunca resolve); sem fotos.
 *  - PKCE: se o login informar `codeChallenge`, a troca exige o `codeVerifier` correspondente (S256).
 *  - FALHAS PROVOCADAS: marcador `falha-<operação>-<tipo>` no identificador da conta (ver `simulation.codec.ts`).
 */

export const SIMULATION_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const SIMULATION_TIKTOK_REFRESH_TTL_SECONDS = 180 * 24 * 60 * 60;
export const SIMULATION_SUFFIX = ' (simulação)';
export const SIMULATION_PAGE_COUNT = 7;

const SCOPES: Record<Network, readonly string[]> = {
  FACEBOOK: FACEBOOK_OAUTH_SCOPES,
  INSTAGRAM: INSTAGRAM_OAUTH_SCOPES,
  TIKTOK: TIKTOK_OAUTH_SCOPES,
  YOUTUBE: YOUTUBE_OAUTH_SCOPES,
};

/** Redes cujo acesso é renovado por refresh token (as demais renovam o próprio token de acesso). */
const USES_REFRESH_TOKEN: Record<Network, boolean> = {
  FACEBOOK: false,
  INSTAGRAM: false,
  TIKTOK: true,
  YOUTUBE: true,
};

const BUSINESSES: ReadonlyArray<readonly [name: string, category: string]> = [
  ['Padaria Pão Quente', 'Padaria'],
  ['Estúdio Aurora', 'Estúdio de fotografia'],
  ['Clínica Vida Leve', 'Clínica médica'],
  ['Ateliê Flor de Lis', 'Loja de roupas'],
  ['Academia Movimento', 'Academia'],
  ['Café da Praça', 'Cafeteria'],
  ['Mercado Bom Preço', 'Supermercado'],
  ['Pet Shop Amigo Fiel', 'Pet shop'],
  ['Barbearia do Zé', 'Barbearia'],
  ['Doceria Sabor de Minas', 'Confeitaria'],
  ['Auto Peças Paulista', 'Autopeças'],
  ['Floricultura Jardim Secreto', 'Floricultura'],
  ['Pizzaria Forno a Lenha', 'Pizzaria'],
  ['Livraria Ponto e Vírgula', 'Livraria'],
  ['Ótica Boa Vista', 'Ótica'],
  ['Sorveteria Polo Norte', 'Sorveteria'],
  ['Imobiliária Casa Nova', 'Imobiliária'],
  ['Escola de Dança Ritmo', 'Escola de dança'],
  ['Papelaria Criativa', 'Papelaria'],
  ['Restaurante Tempero da Vó', 'Restaurante'],
];

const PEOPLE: readonly string[] = [
  'Ana Souza',
  'Bruno Lima',
  'Carla Mendes',
  'Diego Rocha',
  'Fernanda Alves',
  'Gustavo Pereira',
  'Helena Castro',
  'Igor Martins',
  'Juliana Ribeiro',
  'Lucas Almeida',
  'Mariana Costa',
  'Rafael Teixeira',
];

/** "Padaria Pão Quente" → "padariapaoquente". */
function slug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
}

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error('lista de simulação vazia');
  return item;
}

function simulatedUrl(network: Network, path: string): string {
  return `https://simulacao.octopus.invalid/${network.toLowerCase()}/${encodeURIComponent(path)}`;
}

export class SimulationOAuthProvider implements OAuthProvider {
  readonly usesPkce = false;
  readonly scopes: readonly string[];
  /** Só Facebook (definidos no construtor: nas outras redes os métodos não existem, como nos provedores reais). */
  listPages?: (accessToken: string) => Promise<ProviderProfile[]>;
  checkProfileToken?: (input: { token: string; profileExternalId: string }) => Promise<void>;

  private readonly label: string;

  constructor(
    readonly network: Network,
    private readonly now: Clock = systemClock,
  ) {
    this.scopes = SCOPES[network];
    this.label = NETWORK_LABELS[network];
    if (network === 'FACEBOOK') {
      this.listPages = (accessToken) => this.run(() => this.pagesOf(accessToken));
      this.checkProfileToken = (input) => this.run(() => this.checkPageToken(input));
    }
  }

  buildAuthorizeUrl(input: {
    state: string;
    redirectUri: string;
    codeChallenge?: string;
    accountHint?: string;
  }): string {
    const accountId = input.accountHint?.trim() || simulationAccountId(this.network, input.state);
    const url = new URL(input.redirectUri);
    url.searchParams.set('code', simulationCode(this.network, accountId, input.codeChallenge));
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  exchangeCode(input: { code: string; redirectUri: string; codeVerifier?: string }): Promise<TokenSet> {
    return this.run(() => {
      const code = this.parse(input.code, 'code', 'O código de autorização da simulação é inválido.');
      throwSimulatedFailure(this.network, code.accountId, 'troca');
      if (code.codeChallenge !== null) {
        const expected = createHash('sha256')
          .update(input.codeVerifier ?? '')
          .digest('base64url');
        if (expected !== code.codeChallenge) {
          throw this.authError('A verificação PKCE do login simulado falhou.', 'simulated_pkce_mismatch');
        }
      }
      const now = this.now();
      const refreshExpiresAt =
        this.network === 'TIKTOK'
          ? new Date(now.getTime() + SIMULATION_TIKTOK_REFRESH_TTL_SECONDS * 1000)
          : null;
      return this.tokenSet(code.accountId, now, 1, refreshExpiresAt, 1);
    });
  }

  refresh(current: { accessToken: string; refreshToken: string | null }): Promise<TokenSet> {
    return this.run(() => {
      const now = this.now();
      const access = parseSimulationToken(current.accessToken);
      const nextGeneration = (access?.kind === 'at' ? access.serial : 0) + 1;

      if (!USES_REFRESH_TOKEN[this.network]) {
        // Instagram e Facebook: renova-se o próprio token (na simulação, mesmo depois de vencido).
        const token = this.parse(current.accessToken, 'at', `O acesso simulado ao ${this.label} é inválido.`);
        throwSimulatedFailure(this.network, token.accountId, 'refresh');
        return this.tokenSet(token.accountId, now, nextGeneration, null, 0);
      }

      if (!current.refreshToken) {
        throw this.authError(`Não é possível renovar o acesso simulado ao ${this.label}.`, 'missing_token');
      }
      const token = this.parse(
        current.refreshToken,
        'rt',
        `O refresh token simulado do ${this.label} é inválido.`,
      );
      throwSimulatedFailure(this.network, token.accountId, 'refresh');
      this.assertNotExpired(token, now);
      // TikTok rotaciona (geração nova, mesmo prazo de 180 dias); YouTube mantém o mesmo refresh token.
      const refreshGeneration = this.network === 'TIKTOK' ? token.serial + 1 : token.serial;
      return this.tokenSet(token.accountId, now, nextGeneration, token.expiresAt, refreshGeneration);
    });
  }

  fetchAccount(accessToken: string): Promise<ProviderAccount> {
    return this.run(() => {
      const token = this.validAccessToken(accessToken);
      throwSimulatedFailure(this.network, token.accountId, 'conta');
      return this.accountOf(token.accountId);
    });
  }

  revoke(tokens: { accessToken: string; refreshToken: string | null }): Promise<void> {
    return this.run(() => {
      const token = parseSimulationToken(tokens.refreshToken ?? tokens.accessToken);
      if (token) throwSimulatedFailure(this.network, token.accountId, 'revogar');
    });
  }

  // ── Dados derivados ───────────────────────────────────────────────────────

  private accountOf(accountId: string): ProviderAccount {
    const hash = simulationHash(`${this.network}:${accountId}`);
    const suffix = hash.toString('hex').slice(0, 4);

    if (this.network === 'FACEBOOK') {
      return {
        externalId: accountId,
        displayName: `${pick(PEOPLE, hash.readUInt16BE(0))}${SIMULATION_SUFFIX}`,
        username: null,
        avatarUrl: null,
        profiles: [],
        meta: { simulated: true },
      };
    }

    const [business] = pick(BUSINESSES, hash.readUInt16BE(0));
    const name = `${business}${SIMULATION_SUFFIX}`;
    const username = `${slug(business)}_${suffix}`;
    return {
      externalId: accountId,
      displayName: name,
      username,
      avatarUrl: null,
      profiles: [
        {
          kind: NETWORK_PROFILE_KIND[this.network],
          externalId: accountId,
          name,
          username,
          avatarUrl: null,
          url: simulatedUrl(this.network, username),
          followerCount: 150 + (hash.readUInt32BE(4) % 250_000),
          meta: { simulated: true },
        },
      ],
      meta: { simulated: true },
    };
  }

  private pagesOf(accessToken: string): ProviderProfile[] {
    const token = this.validAccessToken(accessToken);
    throwSimulatedFailure(this.network, token.accountId, 'paginas');
    const hash = simulationHash(`FACEBOOK:pages:${token.accountId}`);
    const offset = hash.readUInt16BE(0);
    const readOnlyPage = hash.readUInt8(2) % SIMULATION_PAGE_COUNT;

    return Array.from({ length: SIMULATION_PAGE_COUNT }, (_, index): ProviderProfile => {
      const pageNumber = index + 1;
      const [business, category] = pick(BUSINESSES, offset + index);
      const canPublish = index !== readOnlyPage;
      const username = `${slug(business)}_${hash.toString('hex').slice(4, 8)}`;
      return {
        kind: 'FACEBOOK_PAGE',
        externalId: this.pageId(token.accountId, pageNumber),
        name: `${business}${SIMULATION_SUFFIX}`,
        username,
        avatarUrl: null,
        url: simulatedUrl('FACEBOOK', username),
        followerCount: 80 + (hash.readUInt16BE(4 + index * 2) % 90_000),
        token: { value: simulationPageToken(token.accountId, pageNumber), expiresAt: null },
        canPublish,
        category,
        meta: {
          simulated: true,
          tasks: canPublish
            ? ['ANALYZE', 'MODERATE', FACEBOOK_PUBLISH_TASK, 'MANAGE']
            : ['ANALYZE', 'MODERATE'],
        },
      };
    });
  }

  private checkPageToken(input: { token: string; profileExternalId: string }): void {
    const token = this.parse(input.token, 'pt', 'O acesso simulado a esta Página do Facebook é inválido.');
    throwSimulatedFailure(this.network, token.accountId, 'pagina');
    if (
      token.serial > SIMULATION_PAGE_COUNT ||
      this.pageId(token.accountId, token.serial) !== input.profileExternalId
    ) {
      throw this.authError(
        'O acesso simulado não pertence a esta Página do Facebook.',
        'simulated_page_mismatch',
      );
    }
  }

  private pageId(accountId: string, pageNumber: number): string {
    return `${accountId}-pagina-${pageNumber}`;
  }

  // ── Tokens ────────────────────────────────────────────────────────────────

  private tokenSet(
    accountId: string,
    now: Date,
    accessGeneration: number,
    refreshExpiresAt: Date | null,
    refreshGeneration: number,
  ): TokenSet {
    const accessExpiresAt = new Date(now.getTime() + SIMULATION_ACCESS_TOKEN_TTL_SECONDS * 1000);
    const usesRefreshToken = USES_REFRESH_TOKEN[this.network];
    return {
      accessToken: simulationAccessToken(this.network, accountId, accessExpiresAt, accessGeneration),
      refreshToken: usesRefreshToken
        ? simulationRefreshToken(this.network, accountId, refreshExpiresAt, refreshGeneration)
        : null,
      accessTokenExpiresAt: accessExpiresAt,
      refreshTokenExpiresAt: usesRefreshToken ? refreshExpiresAt : null,
      scopes: [...this.scopes],
    };
  }

  private validAccessToken(value: string): SimulationToken {
    const token = this.parse(value, 'at', `O acesso simulado ao ${this.label} é inválido.`);
    this.assertNotExpired(token, this.now());
    return token;
  }

  private parse(value: string, kind: SimulationTokenKind, message: string): SimulationToken {
    const token = parseSimulationToken(value);
    if (!token || token.kind !== kind || token.network !== this.network) {
      throw this.authError(message, 'simulated_invalid_token');
    }
    return token;
  }

  private assertNotExpired(token: SimulationToken, now: Date): void {
    if (token.expiresAt !== null && token.expiresAt.getTime() <= now.getTime()) {
      throw this.authError(
        `O acesso simulado ao ${this.label} expirou. Conecte a conta novamente.`,
        'simulated_token_expired',
      );
    }
  }

  private authError(message: string, code: string): ProviderError {
    return new ProviderError('AUTH', message, { code });
  }

  /** Executa de forma assíncrona: os erros saem como promessa rejeitada, igual aos provedores reais. */
  private run<T>(action: () => T): Promise<T> {
    return new Promise((resolve) => {
      resolve(action());
    });
  }
}
