import { Injectable, Logger } from '@nestjs/common';
import { NETWORK_LABELS } from '@octopus/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { TokenCipher, TokenCipherError } from '../../infra/crypto/token-cipher.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { type ProfileCredentials, ProviderError } from '../../providers/provider.types.js';
import { ConnectionStateService } from './connection-state.service.js';
import { expiredReason, safeReason, unreadableTokenReason } from './connection-utils.js';
import { ON_DEMAND_MIN_VALIDITY_MS, TokenRefreshService } from './token-refresh.service.js';

const credentialsSelect = {
  id: true,
  kind: true,
  network: true,
  externalId: true,
  name: true,
  status: true,
  statusReason: true,
  tokenEnc: true,
  tokenExpiresAt: true,
  socialAccountId: true,
  socialAccount: {
    select: {
      id: true,
      externalId: true,
      status: true,
      statusReason: true,
      accessTokenEnc: true,
      accessTokenExpiresAt: true,
      refreshTokenEnc: true,
    },
  },
} as const satisfies Prisma.ProfileSelect;
type CredentialsRow = Prisma.ProfileGetPayload<{ select: typeof credentialsSelect }>;

/**
 * O que `reportAuthFailure` concluiu:
 *   EXPIRED  o perfil (e a conexão, quando o token é o da conta) ficou EXPIRED: o usuário precisa reconectar
 *   RENEWED  a rede aceitou renovar o acesso: a conexão continua ACTIVE; peça as credenciais de novo e repita
 *   IGNORED  perfil inexistente ou já desconectado: nada a marcar
 */
export type AuthFailureOutcome = 'EXPIRED' | 'RENEWED' | 'IGNORED';

/**
 * CREDENCIAIS DOS PERFIS — a porta de entrada das ondas 3 (publicação) e 4 (métricas) para os tokens das redes.
 * Ninguém mais decifra token: peça aqui, use e descarte (não guarde em variável de longa duração, log ou banco).
 *
 *   const credentials = await this.credentials.getForProfile(target.profileId);
 *   try { await adapter.publish({ credentials, ... }); }
 *   catch (error) {
 *     if (error instanceof ProviderError && error.kind === 'AUTH') {
 *       await this.credentials.reportAuthFailure(target.profileId, error.message);
 *     }
 *     throw error;
 *   }
 */
@Injectable()
export class ProfileCredentialsService {
  private readonly logger = new Logger(ProfileCredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: TokenCipher,
    private readonly refresher: TokenRefreshService,
    private readonly state: ConnectionStateService,
  ) {}

  /**
   * Credenciais decifradas e VÁLIDAS do perfil. Para fanpage do Facebook, o token da Página; para as demais redes,
   * o token de acesso da conta — renovado na hora (sob a mesma trava da renovação automática) quando vence em
   * menos de 5 minutos.
   *
   * Lança `ProviderError`:
   *   AUTH       perfil inexistente, desconectado, com a conexão EXPIRED/ERROR, ou a rede recusou a renovação
   *              (a conexão já ficou EXPIRED). Mensagem pt-BR pronta para o usuário.
   *   TRANSIENT  não deu para renovar agora (rede fora do ar, outra renovação em andamento): tente depois.
   *   outros     o que a rede devolveu na renovação (RATE_LIMIT, PERMISSION, UNKNOWN).
   */
  async getForProfile(profileId: string): Promise<ProfileCredentials> {
    let profile = await this.load(profileId);
    let account = this.assertUsable(profile);

    if (profile.kind === 'FACEBOOK_PAGE') {
      if (profile.tokenEnc === null || (profile.tokenExpiresAt && profile.tokenExpiresAt <= new Date())) {
        throw new ProviderError(
          'AUTH',
          `O acesso à fanpage ${profile.name} expirou. Reconecte a conta do Facebook e escolha a fanpage de novo.`,
        );
      }
      return {
        accessToken: this.decrypt(profile.tokenEnc),
        profileExternalId: profile.externalId,
        accountExternalId: account.externalId,
      };
    }

    if (
      account.accessTokenExpiresAt &&
      account.accessTokenExpiresAt.getTime() - Date.now() < ON_DEMAND_MIN_VALIDITY_MS
    ) {
      const result = await this.refresher.ensureFresh(account.id, ON_DEMAND_MIN_VALIDITY_MS, {
        source: 'credentials',
      });
      if (result.outcome !== 'refreshed' && result.outcome !== 'fresh') {
        if (result.outcome === 'expired' || result.outcome === 'error' || result.outcome === 'skipped') {
          // A conexão acabou de mudar de situação (ou sumiu): a mensagem sai da situação gravada.
          this.assertUsable(await this.load(profileId));
        }
        throw (
          result.error ??
          new ProviderError(
            'TRANSIENT',
            'Não foi possível renovar o acesso agora. Tente de novo em instantes.',
          )
        );
      }
      profile = await this.load(profileId);
      account = this.assertUsable(profile);
    }

    return {
      accessToken: this.decrypt(account.accessTokenEnc),
      profileExternalId: profile.externalId,
      accountExternalId: account.externalId,
    };
  }

  /**
   * A rede recusou o token (erro AUTH) durante uma publicação ou coleta.
   *
   *  - Fanpage do Facebook (token próprio, que não se renova): o PERFIL fica EXPIRED; se nenhuma fanpage da conta
   *    continuar ativa, a conexão também.
   *  - Demais redes (token da conta): quando existe refresh token, tenta renovar antes de condenar a conexão — o
   *    token pode só ter vencido no meio de um envio longo ou sido trocado por uma renovação concorrente. Se a
   *    rede renovar, nada é marcado (`RENEWED`). Se recusar, ou se não der para conferir, conexão e perfis ficam
   *    EXPIRED com `reason`.
   *
   * Audita e publica `connection.updated` quando algo muda. Idempotente. `reason`: mensagem legível, sem segredos.
   * `renew: false`: não tenta renovar (falta permissão que a conta não concedeu; renovar não muda as permissões).
   */
  async reportAuthFailure(
    profileId: string,
    reason: string,
    options: { renew?: boolean } = {},
  ): Promise<AuthFailureOutcome> {
    const reportedAt = new Date();
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: credentialsSelect,
    });
    if (!profile || profile.socialAccount === null) return 'IGNORED';
    const account = profile.socialAccount;
    const statusReason = safeReason(reason).length >= 8 ? safeReason(reason) : expiredReason(profile.network);

    if (profile.kind === 'FACEBOOK_PAGE') {
      await this.state.markProfile(profile.id, 'EXPIRED', statusReason, 'publish');
      await this.state.syncFacebookStatus(account.id, 'publish');
      return 'EXPIRED';
    }

    if (options.renew !== false && account.status === 'ACTIVE' && account.refreshTokenEnc !== null) {
      const result = await this.refresher.forceRefresh(account.id, reportedAt, { source: 'publish' });
      if (result.outcome === 'refreshed' || result.outcome === 'fresh') {
        this.logger.warn(
          `Perfil ${profile.id} (${profile.network}): a rede recusou o token, mas aceitou renovar o acesso.`,
        );
        return 'RENEWED';
      }
    }
    await this.state.markAccount(account.id, 'EXPIRED', statusReason, 'publish');
    return 'EXPIRED';
  }

  /**
   * Permissões que a conta do perfil concedeu no login (`SocialAccount.scopes`); vazio quando desconhecidas ou
   * sem conta. Para conferir, antes de publicar, se a conta precisa reconectar (ver publish-scopes.ts).
   */
  async grantedScopes(profileId: string): Promise<string[]> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { socialAccount: { select: { scopes: true } } },
    });
    return profile?.socialAccount?.scopes ?? [];
  }

  private async load(profileId: string): Promise<CredentialsRow> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: credentialsSelect,
    });
    if (!profile) throw new ProviderError('AUTH', 'Este perfil não existe mais.');
    return profile;
  }

  /** Recusa perfil desconectado ou com a conexão fora de ACTIVE. Devolve a conta por trás do perfil. */
  private assertUsable(profile: CredentialsRow): NonNullable<CredentialsRow['socialAccount']> {
    const network = NETWORK_LABELS[profile.network];
    const account = profile.socialAccount;
    if (account === null) {
      throw new ProviderError(
        'AUTH',
        `O perfil ${profile.name} está desconectado. Conecte a conta do ${network} de novo na aba Conexões.`,
      );
    }
    if (account.status !== 'ACTIVE') {
      throw new ProviderError('AUTH', account.statusReason ?? expiredReason(profile.network));
    }
    if (profile.status !== 'ACTIVE') {
      throw new ProviderError('AUTH', profile.statusReason ?? expiredReason(profile.network));
    }
    return account;
  }

  private decrypt(envelope: string): string {
    try {
      return this.cipher.decrypt(envelope);
    } catch (error) {
      if (!(error instanceof TokenCipherError)) throw error;
      this.logger.error(`Token guardado ilegível (${error.code}).`);
      throw new ProviderError('AUTH', unreadableTokenReason());
    }
  }
}
