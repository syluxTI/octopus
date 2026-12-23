import { createHash } from 'node:crypto';
import { NETWORK_PROFILE_KIND, NETWORKS, type Network } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import type { TokenSet } from '../provider.types.js';
import { providerRejection } from '../testing/fake-fetch.js';
import {
  parseSimulationToken,
  simulationAccountId,
  simulationCode,
  simulationFailureMarker,
  simulationFailureOf,
} from './simulation.codec.js';
import {
  SIMULATION_ACCESS_TOKEN_TTL_SECONDS,
  SIMULATION_PAGE_COUNT,
  SIMULATION_TIKTOK_REFRESH_TTL_SECONDS,
  SimulationOAuthProvider,
} from './simulation.oauth.js';

const START = new Date('2026-12-02T12:00:00.000Z');
const REDIRECT = 'http://127.0.0.1:5273/api/v1/oauth/rede/callback';

/** Provedor com relógio controlável. */
function setup(network: Network) {
  const clock = { now: START };
  const provider = new SimulationOAuthProvider(network, () => clock.now);
  const advance = (seconds: number): void => {
    clock.now = new Date(clock.now.getTime() + seconds * 1000);
  };
  return { provider, advance };
}

function codeFrom(authorizeUrl: string): string {
  const code = new URL(authorizeUrl).searchParams.get('code');
  if (!code) throw new Error('URL sem code');
  return code;
}

async function login(
  provider: SimulationOAuthProvider,
  state: string,
  accountHint?: string,
): Promise<TokenSet> {
  const code = codeFrom(provider.buildAuthorizeUrl({ state, redirectUri: REDIRECT, accountHint }));
  return provider.exchangeCode({ code, redirectUri: REDIRECT });
}

describe('SimulationOAuthProvider', () => {
  it('a URL de autorização é o próprio retorno, com code e state', () => {
    const { provider } = setup('INSTAGRAM');
    const url = new URL(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: `${REDIRECT}?origem=teste` }),
    );

    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect(url.searchParams.get('origem')).toBe('teste');
    expect(url.searchParams.get('state')).toBe('estado-1');
    expect(url.searchParams.get('code')).toMatch(/^sim-code\.instagram\./);
  });

  it.each(NETWORKS)(
    '%s: conta e perfil são determinísticos e sobrevivem a um reinício do processo',
    async (network) => {
      const first = setup(network);
      const tokens = await login(first.provider, 'estado-1');
      const account = await first.provider.fetchAccount(tokens.accessToken);

      // "Reinício": outra instância, sem nada em memória, recebe o mesmo token.
      const second = setup(network);
      expect(await second.provider.fetchAccount(tokens.accessToken)).toEqual(account);

      expect(account.externalId).toBe(simulationAccountId(network, 'estado-1'));
      expect(account.displayName).toMatch(/ \(simulação\)$/);
      if (network === 'FACEBOOK') {
        expect(account.profiles).toEqual([]);
      } else {
        expect(account.profiles).toHaveLength(1);
        expect(account.profiles[0]).toMatchObject({
          kind: NETWORK_PROFILE_KIND[network],
          externalId: account.externalId,
          username: account.username,
        });
        expect(account.profiles[0]!.name).toMatch(/ \(simulação\)$/);
        expect(account.profiles[0]!.url).toContain('simulacao.octopus.invalid');
        expect(account.profiles[0]!.followerCount).toBeGreaterThan(0);
      }
    },
  );

  it('sem accountHint cada login leva a uma conta nova; com ele, à MESMA conta', async () => {
    const { provider } = setup('TIKTOK');
    const first = await provider.fetchAccount((await login(provider, 'estado-1')).accessToken);
    const second = await provider.fetchAccount((await login(provider, 'estado-2')).accessToken);
    expect(second.externalId).not.toBe(first.externalId);

    const reconnected = await provider.fetchAccount(
      (await login(provider, 'estado-3', first.externalId)).accessToken,
    );
    expect(reconnected).toEqual(first);

    // A dica vale para qualquer identificador, mesmo um que a simulação não criou.
    const foreign = await provider.fetchAccount(
      (await login(provider, 'estado-4', 'open-id-de-verdade')).accessToken,
    );
    expect(foreign.externalId).toBe('open-id-de-verdade');
  });

  it('tokens têm prefixo sim- e validade curta; a semântica do TokenSet segue cada rede', async () => {
    const accessExpiry = new Date(START.getTime() + SIMULATION_ACCESS_TOKEN_TTL_SECONDS * 1000);
    for (const network of NETWORKS) {
      const tokens = await login(setup(network).provider, 'estado-1');
      expect(tokens.accessToken).toMatch(/^sim-at\./);
      expect(tokens.accessTokenExpiresAt).toEqual(accessExpiry);
      expect(tokens.scopes.length).toBeGreaterThan(0);

      if (network === 'INSTAGRAM' || network === 'FACEBOOK') {
        expect(tokens).toMatchObject({ refreshToken: null, refreshTokenExpiresAt: null });
      } else if (network === 'TIKTOK') {
        expect(tokens.refreshToken).toMatch(/^sim-rt\./);
        expect(tokens.refreshTokenExpiresAt).toEqual(
          new Date(START.getTime() + SIMULATION_TIKTOK_REFRESH_TTL_SECONDS * 1000),
        );
      } else {
        expect(tokens.refreshToken).toMatch(/^sim-rt\./);
        expect(tokens.refreshTokenExpiresAt).toBeNull();
      }
    }
  });

  it('token de acesso vencido é recusado com AUTH e o refresh devolve um novo, da mesma conta', async () => {
    for (const network of NETWORKS) {
      const { provider, advance } = setup(network);
      const tokens = await login(provider, 'estado-1');
      const account = await provider.fetchAccount(tokens.accessToken);

      advance(SIMULATION_ACCESS_TOKEN_TTL_SECONDS + 1);
      expect(await providerRejection(provider.fetchAccount(tokens.accessToken))).toMatchObject({
        kind: 'AUTH',
        code: 'simulated_token_expired',
      });

      const renewed = await provider.refresh({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      });
      expect(renewed.accessToken).toMatch(/^sim-at\./);
      expect(renewed.accessToken).not.toBe(tokens.accessToken);
      expect(renewed.accessTokenExpiresAt!.getTime()).toBeGreaterThan(tokens.accessTokenExpiresAt!.getTime());
      expect(await provider.fetchAccount(renewed.accessToken)).toEqual(account);
    }
  });

  it('TikTok rotaciona o refresh token sem reiniciar os 180 dias; YouTube mantém o mesmo', async () => {
    const tiktok = setup('TIKTOK');
    const first = await login(tiktok.provider, 'estado-1');
    tiktok.advance(600);
    const second = await tiktok.provider.refresh({
      accessToken: first.accessToken,
      refreshToken: first.refreshToken,
    });
    const third = await tiktok.provider.refresh({
      accessToken: second.accessToken,
      refreshToken: second.refreshToken,
    });
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(third.refreshToken).not.toBe(second.refreshToken);
    expect(second.refreshTokenExpiresAt).toEqual(first.refreshTokenExpiresAt);
    expect(third.refreshTokenExpiresAt).toEqual(first.refreshTokenExpiresAt);

    tiktok.advance(SIMULATION_TIKTOK_REFRESH_TTL_SECONDS);
    expect(
      (
        await providerRejection(
          tiktok.provider.refresh({ accessToken: third.accessToken, refreshToken: third.refreshToken }),
        )
      ).kind,
    ).toBe('AUTH');

    const youtube = setup('YOUTUBE');
    const original = await login(youtube.provider, 'estado-1');
    const renewed = await youtube.provider.refresh({
      accessToken: original.accessToken,
      refreshToken: original.refreshToken,
    });
    expect(renewed.refreshToken).toBe(original.refreshToken);
    expect(renewed.refreshTokenExpiresAt).toBeNull();
    expect(
      (
        await providerRejection(
          youtube.provider.refresh({ accessToken: original.accessToken, refreshToken: null }),
        )
      ).kind,
    ).toBe('AUTH');
  });

  it('Facebook: 7 Páginas determinísticas, uma sem poder publicar, cada uma com o próprio token', async () => {
    const { provider } = setup('FACEBOOK');
    const tokens = await login(provider, 'estado-1');
    const pages = await provider.listPages!(tokens.accessToken);

    expect(pages).toHaveLength(SIMULATION_PAGE_COUNT);
    expect(pages).toHaveLength(7);
    expect(await setup('FACEBOOK').provider.listPages!(tokens.accessToken)).toEqual(pages);
    expect(pages.filter((page) => page.canPublish === false)).toHaveLength(1);
    expect(pages.filter((page) => page.canPublish === true)).toHaveLength(6);
    expect(new Set(pages.map((page) => page.externalId)).size).toBe(7);
    expect(new Set(pages.map((page) => page.name)).size).toBe(7);
    for (const page of pages) {
      expect(page.kind).toBe('FACEBOOK_PAGE');
      expect(page.name).toMatch(/ \(simulação\)$/);
      expect(page.category).toEqual(expect.any(String));
      expect(page.followerCount).toBeGreaterThan(0);
      expect(page.token).toEqual({
        value: expect.stringMatching(/^sim-pt\.facebook\./) as string,
        expiresAt: null,
      });
      await expect(
        provider.checkProfileToken!({ token: page.token!.value, profileExternalId: page.externalId }),
      ).resolves.toBeUndefined();
    }

    // O token de uma Página não vale para outra.
    expect(
      await providerRejection(
        provider.checkProfileToken!({
          token: pages[0]!.token!.value,
          profileExternalId: pages[1]!.externalId,
        }),
      ),
    ).toMatchObject({ kind: 'AUTH', code: 'simulated_page_mismatch' });
  });

  it('só o Facebook tem listPages e checkProfileToken', () => {
    expect(setup('FACEBOOK').provider.listPages).toBeTypeOf('function');
    for (const network of ['INSTAGRAM', 'TIKTOK', 'YOUTUBE'] as const) {
      const { provider } = setup(network);
      expect(provider.listPages).toBeUndefined();
      expect(provider.checkProfileToken).toBeUndefined();
    }
  });

  it('recusa códigos e tokens inválidos ou de outra rede', async () => {
    const { provider } = setup('INSTAGRAM');
    expect(
      (await providerRejection(provider.exchangeCode({ code: 'qualquer-coisa', redirectUri: REDIRECT })))
        .kind,
    ).toBe('AUTH');
    expect(
      (
        await providerRejection(
          provider.exchangeCode({ code: simulationCode('TIKTOK', 'conta'), redirectUri: REDIRECT }),
        )
      ).kind,
    ).toBe('AUTH');

    const tiktokTokens = await login(setup('TIKTOK').provider, 'estado-1');
    expect((await providerRejection(provider.fetchAccount(tiktokTokens.accessToken))).kind).toBe('AUTH');
    expect((await providerRejection(provider.fetchAccount('token-real-de-alguma-rede'))).kind).toBe('AUTH');
    expect(parseSimulationToken('token-real-de-alguma-rede')).toBeNull();
  });

  it('confere o PKCE quando o login informa o desafio', async () => {
    const { provider } = setup('YOUTUBE');
    const verifier = 'verificador-pkce-com-tamanho-suficiente-1234567890';
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const code = codeFrom(
      provider.buildAuthorizeUrl({ state: 'estado-1', redirectUri: REDIRECT, codeChallenge }),
    );

    await expect(
      provider.exchangeCode({ code, redirectUri: REDIRECT, codeVerifier: verifier }),
    ).resolves.toMatchObject({
      refreshTokenExpiresAt: null,
    });
    expect(
      await providerRejection(
        provider.exchangeCode({ code, redirectUri: REDIRECT, codeVerifier: 'outro-verificador' }),
      ),
    ).toMatchObject({ kind: 'AUTH', code: 'simulated_pkce_mismatch' });
  });

  describe('falhas provocadas pelo identificador da conta', () => {
    it('falha-refresh-auth: o login funciona e o refresh lança AUTH', async () => {
      const { provider } = setup('TIKTOK');
      const accountId = `sim-tt-${simulationFailureMarker('refresh', 'AUTH')}`;
      expect(accountId).toBe('sim-tt-falha-refresh-auth');

      // Pelo código (retorno do OAuth com um `code` escolhido pelo teste)...
      const tokens = await provider.exchangeCode({
        code: simulationCode('TIKTOK', accountId),
        redirectUri: REDIRECT,
      });
      expect((await provider.fetchAccount(tokens.accessToken)).externalId).toBe(accountId);
      expect(
        await providerRejection(
          provider.refresh({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }),
        ),
      ).toMatchObject({ kind: 'AUTH', code: 'simulated_refresh_auth' });

      // ...ou pelo accountHint da reconexão.
      const viaHint = await login(provider, 'estado-9', accountId);
      expect((await providerRejection(provider.refresh(viaHint))).kind).toBe('AUTH');
    });

    it('cada operação e cada tipo de erro têm seu marcador', async () => {
      const instagram = setup('INSTAGRAM').provider;
      const limited = await login(
        instagram,
        's',
        `sim-ig-${simulationFailureMarker('refresh', 'RATE_LIMIT')}`,
      );
      expect(await providerRejection(instagram.refresh(limited))).toMatchObject({
        kind: 'RATE_LIMIT',
        retryAfterSeconds: 60,
      });

      const youtube = setup('YOUTUBE').provider;
      const broken = await login(youtube, 's', `sim-yt-${simulationFailureMarker('conta', 'PERMISSION')}`);
      expect((await providerRejection(youtube.fetchAccount(broken.accessToken))).kind).toBe('PERMISSION');
      // As outras operações da mesma conta seguem funcionando.
      await expect(youtube.refresh(broken)).resolves.toMatchObject({ refreshToken: broken.refreshToken });

      expect(
        (
          await providerRejection(
            youtube.exchangeCode({
              code: simulationCode('YOUTUBE', `sim-yt-${simulationFailureMarker('troca', 'TRANSIENT')}`),
              redirectUri: REDIRECT,
            }),
          )
        ).kind,
      ).toBe('TRANSIENT');

      const facebook = setup('FACEBOOK').provider;
      const noPages = await login(facebook, 's', `sim-fb-${simulationFailureMarker('paginas', 'AUTH')}`);
      expect((await providerRejection(facebook.listPages!(noPages.accessToken))).kind).toBe('AUTH');

      const deadPages = await login(facebook, 's', `sim-fb-${simulationFailureMarker('pagina', 'AUTH')}`);
      const [page] = await facebook.listPages!(deadPages.accessToken);
      expect(
        (
          await providerRejection(
            facebook.checkProfileToken!({ token: page!.token!.value, profileExternalId: page!.externalId }),
          )
        ).kind,
      ).toBe('AUTH');

      const tiktok = setup('TIKTOK').provider;
      const stuck = await login(tiktok, 's', `sim-tt-${simulationFailureMarker('revogar', 'TRANSIENT')}`);
      expect((await providerRejection(tiktok.revoke(stuck))).kind).toBe('TRANSIENT');
      await expect(tiktok.revoke(await login(tiktok, 'estado-normal'))).resolves.toBeUndefined();
    });

    it('simulationFailureOf lê o marcador sem confundir operações parecidas', () => {
      expect(simulationFailureOf('sim-fb-falha-paginas-auth', 'paginas')).toBe('AUTH');
      expect(simulationFailureOf('sim-fb-falha-paginas-auth', 'pagina')).toBeNull();
      expect(simulationFailureOf('sim-fb-conta-normal', 'refresh')).toBeNull();
      expect(simulationFailureOf('x-falha-publicar-conteudo', 'publicar')).toBe('CONTENT');
    });
  });
});
