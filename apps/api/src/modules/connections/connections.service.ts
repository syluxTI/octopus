import { Injectable, Logger } from '@nestjs/common';
import {
  type Connection as ConnectionDto,
  type FacebookPageOption,
  type FacebookPagesResponse,
  MAX_FACEBOOK_PAGES_PER_BLOCK,
  NETWORK_LABELS,
  NETWORK_PROFILE_KIND,
  type Network,
  type SelectFacebookPagesRequest,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { TokenCipher } from '../../infra/crypto/token-cipher.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { CacheService } from '../../infra/redis/cache.service.js';
import { RateCounterService } from '../../infra/redis/rate-counter.service.js';
import {
  type OAuthProvider,
  OAuthProviders,
  type ProviderAccount,
  ProviderError,
  type ProviderProfile,
} from '../../providers/provider.types.js';
import { missingPublishScopeError } from '../../providers/publish/publish-scopes.js';
import { AuditService } from '../audit/audit.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import {
  ACCOUNT_ACCESS_EXPIRED_KEY,
  describeFailure,
  readMeta,
  reasonFromProviderError,
  safeReason,
  sanitizeProviderMeta,
  toJsonColumn,
} from './connection-utils.js';
import { connectionViewSelect, toConnectionDto } from './connection-view.js';
import { ON_DEMAND_MIN_VALIDITY_MS, TokenRefreshService } from './token-refresh.service.js';

const CONNECTION_NOT_FOUND = 'Conexão não encontrada.';
const FACEBOOK_ACCESS_EXPIRED =
  'O acesso da conta do Facebook venceu. Reconecte a conta para alterar as fanpages.';
const PAGES_BUSY_MESSAGE =
  'Muitas consultas às fanpages desta conexão em pouco tempo. Aguarde alguns segundos e tente de novo.';
const REVOKE_TIMEOUT_MS = 8_000;
const MAX_INT = 2_147_483_647;
const NAME_ORDER = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/**
 * Proteção das cotas das redes nas rotas em que é o USUÁRIO quem manda consultar a rede. Sem isto, repetir a
 * chamada gastaria a cota do aplicativo, que é de TODAS as áreas (YouTube: 10.000 unidades por dia; Graph: limite
 * por aplicativo). Valem por conexão, no Redis (todas as instâncias da API enxergam o mesmo). Os testes ajustam.
 */
export const CONNECTION_NETWORK_LIMITS = {
  /**
   * Intervalo mínimo entre duas conferências NA REDE da mesma conexão. Dentro dele, `check` responde com a
   * situação já gravada, sem chamar a rede.
   */
  checkIntervalSeconds: 30,
  /** Por quanto tempo a lista de fanpages de uma conexão é servida do cache. */
  pagesCacheSeconds: 60,
  /**
   * Idas à rede para listar as fanpages de uma conexão (lista fora do cache e gravação da escolha, que precisa
   * dos tokens das páginas e por isso nunca usa o cache), a cada `pagesFetchWindowSeconds`.
   */
  pagesFetchLimit: 10,
  pagesFetchWindowSeconds: 60,
};

/**
 * O que fica no cache da lista de fanpages: SÓ campos que já saem na resposta da rota. Nunca o token da página.
 * `selected` e `inOtherBlock` não entram: dependem do banco e são calculados a cada resposta.
 */
type CachedPage = Pick<FacebookPageOption, 'externalId' | 'name' | 'avatarUrl' | 'category' | 'canPublish'>;

const pagesCacheKey = (accountId: string): string => `connections:facebook-pages:${accountId}`;

/** Conta com as colunas cifradas: só para uso interno do serviço (nunca vira resposta). */
const accountSecretSelect = {
  id: true,
  workspaceId: true,
  blockId: true,
  network: true,
  externalId: true,
  displayName: true,
  status: true,
  accessTokenEnc: true,
  refreshTokenEnc: true,
  accessTokenExpiresAt: true,
  meta: true,
} as const satisfies Prisma.SocialAccountSelect;
export type AccountSecretRow = Prisma.SocialAccountGetPayload<{ select: typeof accountSecretSelect }>;

/** Tokens em claro guardados só até a tentativa de revogação na rede (depois de apagar a conta). */
export interface PendingRevocation {
  network: Network;
  accountId: string;
  accessToken: string;
  refreshToken: string | null;
}

export interface ProfileLinkTarget {
  workspaceId: string;
  blockId: string;
  accountId: string;
  network: Network;
}

/** Erro da rede em uma rota da API: AUTH → CONNECTION_EXPIRED (409); o resto → PROVIDER_ERROR (502). */
export function toProviderException(
  error: ProviderError,
  secrets: readonly (string | null | undefined)[] = [],
): AppException {
  const message =
    safeReason(error.message, secrets) || 'A rede respondeu com erro. Tente de novo em instantes.';
  if (error.kind === 'AUTH') return new AppException('CONNECTION_EXPIRED', 409, message);
  return new AppException(
    'PROVIDER_ERROR',
    502,
    message,
    error.retryAfterSeconds !== undefined && error.retryAfterSeconds > 0
      ? { retryAfterSeconds: Math.ceil(error.retryAfterSeconds) }
      : {},
  );
}

/**
 * Conexões já existentes: conferir na rede, desconectar e escolher as fanpages do Facebook. Também guarda as
 * operações de ligar/desligar perfis de uma conta, usadas pelo retorno do OAuth e pela remoção de blocos.
 * O início e o retorno do login oficial ficam em OAuthFlowService.
 */
@Injectable()
export class ConnectionsService {
  private readonly logger = new Logger(ConnectionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: OAuthProviders,
    private readonly cipher: TokenCipher,
    private readonly audit: AuditService,
    private readonly state: ConnectionStateService,
    private readonly refresher: TokenRefreshService,
    private readonly rate: RateCounterService,
    private readonly cache: CacheService,
  ) {}

  /** Conexão pronta para a tela (sem nenhuma coluna de token). 404 se não for da área. */
  async getView(id: string, workspaceId: string): Promise<ConnectionDto> {
    const row = await this.prisma.socialAccount.findFirst({
      where: { id, workspaceId },
      select: connectionViewSelect,
    });
    if (!row) throw new AppException('NOT_FOUND', 404, CONNECTION_NOT_FOUND);
    return toConnectionDto(row);
  }

  /** Conta com os tokens cifrados, para uso interno. 404 se não for da área. */
  async findAccount(id: string, workspaceId: string): Promise<AccountSecretRow> {
    const row = await this.prisma.socialAccount.findFirst({
      where: { id, workspaceId },
      select: accountSecretSelect,
    });
    if (!row) throw new AppException('NOT_FOUND', 404, CONNECTION_NOT_FOUND);
    return row;
  }

  // ── Desconectar (RF-21) ───────────────────────────────────────────────────

  async disconnect(id: string, auth: AuthContext, request: Request): Promise<void> {
    const account = await this.findAccount(id, auth.workspace.id);
    const revocation = await this.prepareRevocation(account);
    await this.prisma.$transaction((tx) => this.removeInTx(tx, account, auth, request));
    await this.forgetPages(account.id);
    await this.state.notify(account.workspaceId, account.blockId, account.network);
    await this.revokeBestEffort(revocation);
  }

  /**
   * Apaga a conta (os tokens somem com ela) e desliga os perfis: eles continuam existindo, sem bloco, sem conta e
   * sem token, com `removedAt` preenchido, para o histórico de publicações e métricas não se perder.
   */
  async removeInTx(
    tx: TxClient,
    account: Pick<
      AccountSecretRow,
      'id' | 'workspaceId' | 'blockId' | 'network' | 'externalId' | 'displayName'
    >,
    auth: AuthContext,
    request: Request,
  ): Promise<void> {
    const detached = await this.detachProfiles(tx, {
      workspaceId: account.workspaceId,
      socialAccountId: account.id,
    });
    await tx.socialAccount.deleteMany({ where: { id: account.id, workspaceId: account.workspaceId } });
    await this.audit.record(
      {
        action: 'connection.removed',
        auth,
        workspaceId: account.workspaceId,
        entity: 'connection',
        entityId: account.id,
        meta: {
          network: account.network,
          blockId: account.blockId,
          displayName: account.displayName,
          externalId: account.externalId,
          profiles: detached,
        },
        request,
      },
      tx,
    );
  }

  /** Desliga perfis da conta/bloco: ficam como identidade histórica, sem token. Devolve quantos desligou. */
  async detachProfiles(
    tx: TxClient,
    where: { workspaceId: string } & ({ socialAccountId: string } | { blockId: string } | { ids: string[] }),
  ): Promise<number> {
    const filter: Prisma.ProfileWhereInput =
      'ids' in where
        ? { workspaceId: where.workspaceId, id: { in: where.ids } }
        : 'socialAccountId' in where
          ? { workspaceId: where.workspaceId, socialAccountId: where.socialAccountId }
          : { workspaceId: where.workspaceId, blockId: where.blockId };
    const result = await tx.profile.updateMany({
      where: filter,
      data: {
        blockId: null,
        socialAccountId: null,
        tokenEnc: null,
        tokenExpiresAt: null,
        removedAt: new Date(),
      },
    });
    return result.count;
  }

  /**
   * Liga um perfil devolvido pela rede à conta. O perfil é identidade permanente da área: se já existir uma linha
   * para ele (mesmo desligada), é a MESMA linha que volta, com o mesmo id. `conflict` é o erro quando o perfil
   * está ligado a outra conta (outro bloco).
   */
  async attachProfile(
    tx: TxClient,
    target: ProfileLinkTarget,
    profile: ProviderProfile,
    conflict: () => AppException,
  ): Promise<string> {
    if (profile.kind !== NETWORK_PROFILE_KIND[target.network] || !profile.externalId) {
      throw new ProviderError('UNKNOWN', 'A rede devolveu um perfil que não corresponde à conta conectada.');
    }
    const data = {
      blockId: target.blockId,
      socialAccountId: target.accountId,
      name: profile.name || profile.username || NETWORK_LABELS[target.network],
      username: profile.username,
      avatarUrl: profile.avatarUrl,
      url: profile.url,
      followerCount: toFollowerCount(profile.followerCount),
      status: 'ACTIVE' as const,
      statusReason: null,
      tokenEnc: profile.token ? this.cipher.encrypt(profile.token.value) : null,
      tokenExpiresAt: profile.token?.expiresAt ?? null,
      meta: toJsonColumn(sanitizeProviderMeta(profile.meta)),
      removedAt: null,
    };
    const existing = await tx.profile.findUnique({
      where: {
        workspaceId_kind_externalId: {
          workspaceId: target.workspaceId,
          kind: profile.kind,
          externalId: profile.externalId,
        },
      },
      select: { id: true, socialAccountId: true },
    });
    if (!existing) {
      const created = await tx.profile.create({
        data: {
          workspaceId: target.workspaceId,
          kind: profile.kind,
          network: target.network,
          externalId: profile.externalId,
          enabled: true,
          ...data,
        },
        select: { id: true },
      });
      return created.id;
    }
    if (existing.socialAccountId !== null && existing.socialAccountId !== target.accountId) throw conflict();
    const updated = await tx.profile.updateMany({
      where: {
        id: existing.id,
        workspaceId: target.workspaceId,
        OR: [{ socialAccountId: null }, { socialAccountId: target.accountId }],
      },
      // Perfil que estava desligado volta LIGADO na seleção de destinos; o que já estava na conta mantém a escolha.
      data: { ...data, ...(existing.socialAccountId === null ? { enabled: true } : {}) },
    });
    if (updated.count === 0) throw conflict();
    return existing.id;
  }

  /**
   * Tokens da conta para revogar na rede DEPOIS de apagá-la. null quando não há o que revogar: a rede não oferece,
   * o token está ilegível, ou a mesma conta da rede continua conectada em outra área (revogar derrubaria lá).
   */
  async prepareRevocation(account: AccountSecretRow): Promise<PendingRevocation | null> {
    if (!this.providers.isConfigured(account.network)) return null;
    if (!this.providers.get(account.network).revoke) return null;
    const elsewhere = await this.prisma.socialAccount.count({
      where: { network: account.network, externalId: account.externalId, id: { not: account.id } },
    });
    if (elsewhere > 0) return null;
    try {
      return {
        network: account.network,
        accountId: account.id,
        accessToken: this.cipher.decrypt(account.accessTokenEnc),
        refreshToken: account.refreshTokenEnc === null ? null : this.cipher.decrypt(account.refreshTokenEnc),
      };
    } catch {
      return null;
    }
  }

  /** Revoga o acesso na rede em melhor esforço: falha ou demora não impedem a desconexão (já feita). */
  async revokeBestEffort(revocation: PendingRevocation | null): Promise<void> {
    if (!revocation) return;
    const { network, accountId, accessToken, refreshToken } = revocation;
    let timer: NodeJS.Timeout | undefined;
    const attempt = Promise.resolve()
      .then(async () => {
        const provider = this.providers.get(network);
        await provider.revoke?.({ accessToken, refreshToken });
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Conta ${accountId} (${network}): a revogação na rede falhou: ${describeFailure(error, [accessToken, refreshToken])}`,
        );
      });
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REVOKE_TIMEOUT_MS);
      timer.unref();
    });
    await Promise.race([attempt, timeout]);
    if (timer) clearTimeout(timer);
  }

  // ── Conferir na rede (RF-20) ──────────────────────────────────────────────

  /**
   * Consulta a rede agora e atualiza a situação. A conexão volta atualizada (200) também quando a conferência
   * conclui que ela expirou; só responde erro quando não foi possível conferir (PROVIDER_ERROR).
   *
   * A rede é consultada no máximo uma vez a cada `checkIntervalSeconds` por conexão: dentro do intervalo a
   * resposta é a situação já gravada (o mesmo formato), sem chamar a rede. A vaga é gasta ao TENTAR conferir,
   * dê certo ou não — insistir enquanto a rede falha é justamente o que gastaria a cota.
   */
  async check(id: string, auth: AuthContext, request: Request): Promise<ConnectionDto> {
    const workspaceId = auth.workspace.id;
    const account = await this.findAccount(id, workspaceId);
    const provider = this.providers.get(account.network);
    const slot = await this.rate.hit(
      `connection-check:${account.id}`,
      1,
      CONNECTION_NETWORK_LIMITS.checkIntervalSeconds,
    );
    if (!slot.allowed) return this.getView(id, workspaceId);
    const before = account.status;
    if (account.network === 'FACEBOOK') await this.checkFacebook(account, provider);
    else await this.checkAccount(account, provider);
    await this.prisma.socialAccount.updateMany({
      where: { id, workspaceId },
      data: { lastCheckedAt: new Date() },
    });
    const view = await this.getView(id, workspaceId);
    if (before !== 'ACTIVE' && view.status === 'ACTIVE') {
      await this.audit.record({
        action: 'connection.reactivated',
        auth,
        entity: 'connection',
        entityId: id,
        meta: { network: account.network, blockId: account.blockId, from: before },
        request,
      });
    }
    await this.state.notify(workspaceId, account.blockId, account.network);
    return view;
  }

  /** Instagram, TikTok e YouTube: renova se preciso e busca a conta com o token de acesso. */
  private async checkAccount(account: AccountSecretRow, provider: OAuthProvider): Promise<void> {
    const startedAt = new Date();
    const fresh = await this.refresher.ensureFresh(account.id, ON_DEMAND_MIN_VALIDITY_MS, {
      ignoreStatus: true,
      source: 'check',
    });
    if (fresh.outcome === 'expired' || fresh.outcome === 'error') return; // situação já gravada pela renovação
    if (fresh.outcome === 'skipped') throw new AppException('NOT_FOUND', 404, CONNECTION_NOT_FOUND);
    if (fresh.outcome === 'deferred' || fresh.outcome === 'busy') {
      throw toProviderException(
        fresh.error ?? new ProviderError('TRANSIENT', 'Não foi possível conferir a conexão agora.'),
      );
    }

    let remote: ProviderAccount;
    // Tokens usados na consulta: se a mensagem da rede trouxer algum, ele é tirado antes de gravar ou responder.
    const secrets: string[] = [];
    try {
      remote = await this.fetchAccountRetrying(account, provider, startedAt, secrets);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const reason = reasonFromProviderError(error, account.network, secrets);
      if (error.kind === 'AUTH') {
        await this.state.markAccount(account.id, 'EXPIRED', reason, 'check');
        return;
      }
      if (error.kind === 'PERMISSION') {
        await this.state.markAccount(account.id, 'ERROR', reason, 'check');
        return;
      }
      throw toProviderException(error, secrets);
    }

    // O token vale, mas a conta não concedeu a permissão de publicar exigida hoje (TikTok sem `video.upload`,
    // conectado antes do envio como rascunho): continua pedindo reconexão.
    const granted = await this.prisma.socialAccount.findFirst({
      where: { id: account.id, workspaceId: account.workspaceId },
      select: { scopes: true },
    });
    const missingScope = missingPublishScopeError(account.network, granted?.scopes ?? []);
    if (missingScope) {
      await this.state.markAccount(account.id, 'EXPIRED', missingScope.message, 'check');
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.socialAccount.updateMany({
        where: { id: account.id, workspaceId: account.workspaceId },
        data: {
          displayName: remote.displayName || account.displayName,
          username: remote.username,
          avatarUrl: remote.avatarUrl,
          status: 'ACTIVE',
          statusReason: null,
          meta: toJsonColumn(sanitizeProviderMeta(remote.meta)),
        },
      });
      for (const profile of remote.profiles) {
        await tx.profile.updateMany({
          where: {
            workspaceId: account.workspaceId,
            socialAccountId: account.id,
            kind: profile.kind,
            externalId: profile.externalId,
          },
          data: {
            name: profile.name || profile.username || NETWORK_LABELS[account.network],
            username: profile.username,
            avatarUrl: profile.avatarUrl,
            url: profile.url,
            followerCount: toFollowerCount(profile.followerCount),
            meta: toJsonColumn(sanitizeProviderMeta(profile.meta)),
          },
        });
      }
      await tx.profile.updateMany({
        where: { workspaceId: account.workspaceId, socialAccountId: account.id, status: { not: 'ACTIVE' } },
        data: { status: 'ACTIVE', statusReason: null },
      });
    });
  }

  /**
   * A rede recusou o token de acesso que o banco dizia valer: antes de dar a conexão por expirada, tenta renovar
   * uma vez (quando há refresh token) e repete a consulta.
   */
  private async fetchAccountRetrying(
    account: AccountSecretRow,
    provider: OAuthProvider,
    startedAt: Date,
    secrets: string[],
  ): Promise<ProviderAccount> {
    const hints = { expectedExternalId: account.externalId };
    try {
      return await provider.fetchAccount(await this.readAccessToken(account, secrets), hints);
    } catch (error) {
      const canRenew = error instanceof ProviderError && error.kind === 'AUTH' && account.refreshTokenEnc;
      if (!canRenew) throw error;
      const renewed = await this.refresher.forceRefresh(account.id, startedAt, {
        ignoreStatus: true,
        source: 'check',
      });
      if (renewed.outcome !== 'refreshed' && renewed.outcome !== 'fresh') throw error;
      return provider.fetchAccount(await this.readAccessToken(account, secrets), hints);
    }
  }

  /** Token de acesso vigente (relido do banco: a renovação pode ter acabado de trocá-lo). */
  private async readAccessToken(
    account: Pick<AccountSecretRow, 'id' | 'workspaceId'>,
    secrets: string[],
  ): Promise<string> {
    const row = await this.prisma.socialAccount.findFirst({
      where: { id: account.id, workspaceId: account.workspaceId },
      select: { accessTokenEnc: true },
    });
    if (!row) throw new AppException('NOT_FOUND', 404, CONNECTION_NOT_FOUND);
    const token = this.cipher.decrypt(row.accessTokenEnc);
    secrets.push(token);
    return token;
  }

  /**
   * Facebook: o que vale é o token de cada fanpage. Página com token recusado fica EXPIRED; com todas recusadas a
   * conexão fica EXPIRED. O acesso da CONTA é conferido à parte e só liga/desliga o aviso das rotas de fanpages.
   */
  private async checkFacebook(account: AccountSecretRow, provider: OAuthProvider): Promise<void> {
    let verified = 0;
    let unverified: AppException | null = null;

    if (!readMeta(account.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) {
      const secrets: string[] = [];
      try {
        const accountToken = await this.facebookAccountToken(account);
        secrets.push(accountToken);
        const remote = await provider.fetchAccount(accountToken);
        verified += 1;
        await this.prisma.socialAccount.updateMany({
          where: { id: account.id, workspaceId: account.workspaceId },
          data: {
            displayName: remote.displayName || account.displayName,
            username: remote.username,
            avatarUrl: remote.avatarUrl,
          },
        });
      } catch (error) {
        if (error instanceof AppException && error.code === 'CONNECTION_EXPIRED') {
          verified += 1; // acesso da conta vencido: já ficou marcado
        } else if (error instanceof AppException && error.code === 'PROVIDER_ERROR') {
          unverified = error;
        } else if (!(error instanceof ProviderError)) {
          throw error;
        } else if (error.kind === 'AUTH' || error.kind === 'PERMISSION') {
          verified += 1;
          await this.refresher.flagFacebookAccountAccess(
            account,
            reasonFromProviderError(error, account.network, secrets),
          );
        } else {
          unverified = toProviderException(error, secrets);
        }
      }
    }

    const pages = await this.prisma.profile.findMany({
      where: { workspaceId: account.workspaceId, socialAccountId: account.id },
      select: { id: true, externalId: true, status: true, tokenEnc: true },
    });
    for (const page of pages) {
      if (page.tokenEnc === null) {
        await this.state.markProfile(
          page.id,
          'EXPIRED',
          'O acesso a esta fanpage não está mais guardado.',
          'check',
        );
        continue;
      }
      if (!provider.checkProfileToken) continue;
      const token = this.cipher.decrypt(page.tokenEnc);
      try {
        await provider.checkProfileToken({ token, profileExternalId: page.externalId });
        verified += 1;
        if (page.status !== 'ACTIVE') {
          await this.prisma.profile.updateMany({
            where: { id: page.id, workspaceId: account.workspaceId, socialAccountId: account.id },
            data: { status: 'ACTIVE', statusReason: null },
          });
        }
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        const reason = reasonFromProviderError(error, account.network, [token]);
        if (error.kind === 'AUTH') {
          verified += 1;
          await this.state.markProfile(page.id, 'EXPIRED', reason, 'check');
        } else if (error.kind === 'PERMISSION') {
          verified += 1;
          await this.state.markProfile(page.id, 'ERROR', reason, 'check');
        } else {
          unverified = toProviderException(error, [token]);
        }
      }
    }
    await this.state.syncFacebookStatus(account.id, 'check');
    // Nada pôde ser conferido (rede fora do ar, limite): a situação não mudou e a tela precisa saber disso.
    if (verified === 0 && unverified) throw unverified;
  }

  // ── Fanpages do Facebook (RF-17, RN-02) ───────────────────────────────────

  /**
   * Fanpages que a conta administra. A lista vem da rede no máximo uma vez a cada `pagesCacheSeconds` por conexão
   * (cache curto, sem tokens); o que depende do banco (`selected`, `inOtherBlock`) é calculado a cada resposta.
   */
  async listFacebookPages(id: string, auth: AuthContext): Promise<FacebookPagesResponse> {
    const account = await this.findFacebookAccount(id, auth.workspace.id);
    const pages = await this.listPagesCached(account);
    const known = await this.prisma.profile.findMany({
      where: {
        workspaceId: account.workspaceId,
        kind: 'FACEBOOK_PAGE',
        externalId: { in: pages.map((page) => page.externalId) },
      },
      select: {
        externalId: true,
        socialAccountId: true,
        block: { select: { id: true, name: true } },
      },
    });
    const byExternalId = new Map(known.map((profile) => [profile.externalId, profile]));
    const items: FacebookPageOption[] = pages.map((page) => {
      const profile = byExternalId.get(page.externalId);
      const selected = profile?.socialAccountId === account.id;
      return {
        externalId: page.externalId,
        name: page.name,
        avatarUrl: page.avatarUrl,
        category: page.category,
        selected,
        inOtherBlock: !selected && profile?.block ? { id: profile.block.id, name: profile.block.name } : null,
        canPublish: page.canPublish,
      };
    });
    items.sort((a, b) => NAME_ORDER.compare(a.name, b.name) || a.externalId.localeCompare(b.externalId));
    return { items, max: MAX_FACEBOOK_PAGES_PER_BLOCK };
  }

  /** Recebe a lista COMPLETA de fanpages do bloco: liga as novas, atualiza as que ficam e desliga as que saíram. */
  async selectFacebookPages(
    id: string,
    body: SelectFacebookPagesRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<ConnectionDto> {
    const workspaceId = auth.workspace.id;
    const { pageIds } = body;
    // O schema do corpo só protege o tamanho; o limite da regra (RF-17) é conferido aqui.
    if (pageIds.length > MAX_FACEBOOK_PAGES_PER_BLOCK) {
      throw new AppException(
        'TOO_MANY_PAGES',
        422,
        `Escolha no máximo ${MAX_FACEBOOK_PAGES_PER_BLOCK} fanpages por bloco.`,
        { meta: { max: MAX_FACEBOOK_PAGES_PER_BLOCK } },
      );
    }
    const account = await this.findFacebookAccount(id, workspaceId);
    const pages = await this.fetchPages(account);
    const byId = new Map(pages.map((page) => [page.externalId, page]));

    const details = pageIds.flatMap((pageId, index) => {
      const page = byId.get(pageId);
      if (!page) {
        return [
          { path: `pageIds.${index}`, message: 'Esta fanpage não está entre as que a conta administra' },
        ];
      }
      if (!canPublishOn(page)) {
        return [
          { path: `pageIds.${index}`, message: 'A conta não tem permissão para publicar nesta fanpage' },
        ];
      }
      return [];
    });
    if (details.length > 0) {
      throw new AppException('VALIDATION_ERROR', 422, 'Não é possível escolher estas fanpages.', { details });
    }
    const chosen = pageIds.map((pageId) => byId.get(pageId) as ProviderProfile);
    await this.assertPagesFree(account, chosen);

    const target: ProfileLinkTarget = {
      workspaceId,
      blockId: account.blockId,
      accountId: account.id,
      network: 'FACEBOOK',
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.profile.findMany({
          where: { workspaceId, socialAccountId: account.id },
          select: { id: true, externalId: true, name: true },
        });
        const leaving = current.filter((profile) => !pageIds.includes(profile.externalId));
        if (leaving.length > 0) {
          await this.detachProfiles(tx, { workspaceId, ids: leaving.map((profile) => profile.id) });
        }
        for (const page of chosen) {
          await this.attachProfile(tx, target, page, () =>
            pageConflict([{ externalId: page.externalId, name: page.name }]),
          );
        }
        await tx.socialAccount.updateMany({
          where: { id: account.id, workspaceId },
          data: { status: 'ACTIVE', statusReason: null },
        });
        const currentIds = new Set(current.map((profile) => profile.externalId));
        await this.audit.record(
          {
            action: 'connection.pages_selected',
            auth,
            entity: 'connection',
            entityId: account.id,
            meta: {
              network: account.network,
              blockId: account.blockId,
              total: chosen.length,
              added: chosen
                .filter((page) => !currentIds.has(page.externalId))
                .map((page) => ({ externalId: page.externalId, name: page.name })),
              removed: leaving.map((profile) => ({ externalId: profile.externalId, name: profile.name })),
            },
            request,
          },
          tx,
        );
      });
    } catch (error) {
      // Corrida: outro bloco ligou a mesma fanpage entre a conferência e a gravação.
      if (isUniqueViolation(error)) await this.assertPagesFree(account, chosen);
      throw error;
    }
    await this.forgetPages(account.id);
    await this.state.notify(workspaceId, account.blockId, account.network);
    return this.getView(id, workspaceId);
  }

  /**
   * Apaga a lista de fanpages guardada para a conexão. Chamado quando a conexão é reconectada, desconectada ou
   * tem as fanpages gravadas: a próxima listagem volta à rede.
   */
  async forgetPages(accountId: string): Promise<void> {
    await this.cache.del(pagesCacheKey(accountId));
  }

  /** Lista de fanpages do cache da conexão ou, se não houver, da rede (e então guardada, sem os tokens). */
  private async listPagesCached(account: AccountSecretRow): Promise<CachedPage[]> {
    // Acesso da conta vencido: a resposta é CONNECTION_EXPIRED até reconectar, haja ou não lista guardada.
    if (readMeta(account.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) {
      throw new AppException('CONNECTION_EXPIRED', 409, FACEBOOK_ACCESS_EXPIRED);
    }
    const key = pagesCacheKey(account.id);
    const cached = await this.cache.getJson<CachedPage[]>(key);
    if (Array.isArray(cached)) return cached;
    const pages: CachedPage[] = (await this.fetchPages(account)).map((page) => ({
      externalId: page.externalId,
      name: page.name,
      avatarUrl: page.avatarUrl,
      category: page.category ?? null,
      canPublish: canPublishOn(page),
    }));
    await this.cache.setJson(key, pages, CONNECTION_NETWORK_LIMITS.pagesCacheSeconds);
    return pages;
  }

  private async findFacebookAccount(id: string, workspaceId: string): Promise<AccountSecretRow> {
    const account = await this.findAccount(id, workspaceId);
    if (account.network !== 'FACEBOOK') {
      throw new AppException('NOT_FOUND', 404, 'Conexão do Facebook não encontrada.');
    }
    return account;
  }

  /**
   * Fanpages que a conta administra AGORA, com o token de cada uma (os tokens ficam só na memória desta chamada).
   * Com o acesso da conta vencido responde CONNECTION_EXPIRED — e passa a responder assim até reconectar.
   * Cada conexão vai à rede no máximo `pagesFetchLimit` vezes por janela; além disso, RATE_LIMITED sem chamar a rede.
   */
  private async fetchPages(account: AccountSecretRow): Promise<ProviderProfile[]> {
    const provider = this.providers.get('FACEBOOK');
    if (!provider.listPages) {
      throw new AppException(
        'PROVIDER_ERROR',
        502,
        'A lista de fanpages não está disponível neste servidor.',
      );
    }
    // Acesso já marcado como vencido: responde sem rede e sem gastar a vaga.
    if (readMeta(account.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) {
      throw new AppException('CONNECTION_EXPIRED', 409, FACEBOOK_ACCESS_EXPIRED);
    }
    const { pagesFetchLimit, pagesFetchWindowSeconds } = CONNECTION_NETWORK_LIMITS;
    const budget = await this.rate.hit(
      `connection-pages-fetch:${account.id}`,
      pagesFetchLimit,
      pagesFetchWindowSeconds,
    );
    if (!budget.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((budget.resetAt.getTime() - Date.now()) / 1000));
      throw new AppException('RATE_LIMITED', 429, PAGES_BUSY_MESSAGE, { retryAfterSeconds });
    }
    const accountToken = await this.facebookAccountToken(account);
    try {
      return await provider.listPages(accountToken);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      if (error.kind === 'AUTH') {
        await this.refresher.flagFacebookAccountAccess(
          account,
          reasonFromProviderError(error, account.network, [accountToken]),
        );
        throw new AppException('CONNECTION_EXPIRED', 409, FACEBOOK_ACCESS_EXPIRED);
      }
      throw toProviderException(error, [accountToken]);
    }
  }

  /**
   * Token de acesso da CONTA do Facebook (o que lista fanpages), em condição de uso. Perto de vencer ou vencido,
   * tenta renovar na hora, sob a trava da renovação automática. Lança CONNECTION_EXPIRED quando o acesso da conta
   * já está marcado como vencido ou a rede recusa renová-lo (a marca fica gravada); PROVIDER_ERROR quando não deu
   * para renovar agora. A situação da conexão não muda em nenhum dos casos.
   */
  private async facebookAccountToken(account: AccountSecretRow): Promise<string> {
    if (readMeta(account.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) {
      throw new AppException('CONNECTION_EXPIRED', 409, FACEBOOK_ACCESS_EXPIRED);
    }
    const expiresAt = account.accessTokenExpiresAt;
    if (expiresAt === null || expiresAt.getTime() - Date.now() >= ON_DEMAND_MIN_VALIDITY_MS) {
      return this.cipher.decrypt(account.accessTokenEnc);
    }
    const fresh = await this.refresher.ensureFresh(account.id, ON_DEMAND_MIN_VALIDITY_MS, {
      ignoreStatus: true,
      source: 'pages',
    });
    if (fresh.outcome === 'refreshed' || fresh.outcome === 'fresh') return this.readAccessToken(account, []);
    if (fresh.outcome === 'deferred' || fresh.outcome === 'busy') {
      throw toProviderException(
        fresh.error ?? new ProviderError('TRANSIENT', 'Não foi possível renovar o acesso ao Facebook agora.'),
      );
    }
    throw new AppException('CONNECTION_EXPIRED', 409, FACEBOOK_ACCESS_EXPIRED);
  }

  /** RN-02: uma fanpage pertence a um único bloco da área. */
  private async assertPagesFree(account: AccountSecretRow, pages: readonly ProviderProfile[]): Promise<void> {
    if (pages.length === 0) return;
    const taken = await this.prisma.profile.findMany({
      where: {
        workspaceId: account.workspaceId,
        kind: 'FACEBOOK_PAGE',
        externalId: { in: pages.map((page) => page.externalId) },
        socialAccountId: { not: null },
        NOT: { socialAccountId: account.id },
      },
      select: { externalId: true, name: true, block: { select: { id: true, name: true } } },
    });
    if (taken.length === 0) return;
    throw pageConflict(
      taken.map((profile) => ({
        externalId: profile.externalId,
        name: profile.name,
        block: profile.block ? { id: profile.block.id, name: profile.block.name } : null,
      })),
    );
  }
}

function pageConflict(
  pages: { externalId: string; name: string; block?: { id: string; name: string } | null }[],
): AppException {
  const names = pages.map((page) => page.name).join(', ');
  return new AppException(
    'PAGE_IN_ANOTHER_BLOCK',
    409,
    pages.length === 1
      ? `A fanpage ${names} já pertence a outro bloco.`
      : `Estas fanpages já pertencem a outro bloco: ${names}.`,
    { meta: { pages: pages.map((page) => ({ ...page, block: page.block ?? null })) } },
  );
}
function canPublishOn(page: ProviderProfile): boolean {
  return page.canPublish !== false && Boolean(page.token?.value);
}

function toFollowerCount(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.trunc(value), MAX_INT);
}
