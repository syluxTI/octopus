import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import type { TokensRefreshMessage } from '../../infra/amqp/messages.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { TokenCipher, TokenCipherError } from '../../infra/crypto/token-cipher.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { LockService } from '../../infra/redis/lock.service.js';
import { OAuthProviders, ProviderError, type TokenSet } from '../../providers/provider.types.js';
import { ConsumerRegistry } from '../../worker/consumer-registry.js';
import { SchedulerService } from '../../worker/scheduler.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import {
  ACCOUNT_ACCESS_EXPIRED_KEY,
  describeFailure,
  readMeta,
  reasonFromProviderError,
  reconnectDeadlineReason,
  toJsonColumn,
  unreadableTokenReason,
} from './connection-utils.js';

const HOUR_MS = 3_600_000;

/** Vida mínima do token de acesso entregue a quem vai publicar ou coletar métricas. */
export const ON_DEMAND_MIN_VALIDITY_MS = 5 * 60_000;

const SCAN_PAGE_SIZE = 200;
const LOCK_TTL_MS = 60_000;
/** Quanto a renovação "na hora" espera por uma renovação da mesma conta que já está em andamento. */
const LOCK_WAIT_MS = 20_000;
const LOCK_POLL_MS = 150;

const refreshSelect = {
  id: true,
  workspaceId: true,
  blockId: true,
  network: true,
  status: true,
  accessTokenEnc: true,
  refreshTokenEnc: true,
  accessTokenExpiresAt: true,
  refreshTokenExpiresAt: true,
  lastRefreshedAt: true,
  createdAt: true,
  meta: true,
} as const satisfies Prisma.SocialAccountSelect;
type RefreshRow = Prisma.SocialAccountGetPayload<{ select: typeof refreshSelect }>;

const scanSelect = {
  id: true,
  network: true,
  accessTokenExpiresAt: true,
  refreshTokenExpiresAt: true,
  lastRefreshedAt: true,
  createdAt: true,
  meta: true,
} as const satisfies Prisma.SocialAccountSelect;
type ScanRow = Prisma.SocialAccountGetPayload<{ select: typeof scanSelect }>;

/**
 * O que aconteceu em uma tentativa de renovação:
 *   refreshed  conjunto novo gravado (cifrado)
 *   fresh      não precisava: ainda falta muito, ou outro processo acabou de renovar
 *   expired    a rede recusou em definitivo (AUTH) ou o prazo fixo de reconexão passou. Conexão e perfis ficam
 *              EXPIRED — exceto no Facebook, em que só o acesso da CONTA é marcado como vencido (ver contrato)
 *   error      falha definitiva de outro tipo (permissão retirada, token guardado ilegível): conexão ERROR
 *   deferred   falha passageira (rede, limite, erro não classificado): nada muda; o próximo ciclo tenta de novo
 *   busy       outra instância está renovando esta conta agora
 *   skipped    conta inexistente, fora da situação ACTIVE ou sem o que renovar
 */
export type RefreshOutcome = 'refreshed' | 'fresh' | 'expired' | 'error' | 'deferred' | 'busy' | 'skipped';

export interface RefreshResult {
  outcome: RefreshOutcome;
  /** Erro da rede, quando houve (para quem precisa repassar o tipo: publicação, conferência). */
  error?: ProviderError;
}

type RefreshPolicy =
  /** Regra do agendador: falta menos de min(TOKEN_REFRESH_AHEAD_HOURS, metade da vida do token). */
  | { mode: 'scheduled' }
  /** Renova se o token de acesso vale por menos de `ms`. */
  | { mode: 'validFor'; ms: number }
  /** Renova de qualquer jeito, a não ser que alguém já tenha renovado depois de `unlessRefreshedAfter`. */
  | { mode: 'force'; unlessRefreshedAfter: Date };

interface RefreshOptions {
  /** Tenta mesmo com a conexão EXPIRED/ERROR (conferência pedida pelo usuário). */
  ignoreStatus?: boolean;
  /** Quem pediu (vai para a auditoria quando a conexão expira). */
  source: string;
}

/**
 * Janela de antecedência da renovação automática: `min(TOKEN_REFRESH_AHEAD_HOURS, metade da vida do token)`.
 * A vida do token é contada de quando o conjunto atual foi obtido (`lastRefreshedAt`; na falta, `createdAt`).
 * Sem isso, um token de 1 hora (YouTube) ou de 2 horas (TikTok) estaria sempre "dentro" de uma janela de 24 horas
 * e seria renovado a cada ciclo.
 */
export function refreshThresholdMs(
  account: Pick<ScanRow, 'accessTokenExpiresAt' | 'lastRefreshedAt' | 'createdAt'>,
  aheadMs: number,
): number {
  if (!account.accessTokenExpiresAt) return 0;
  const issuedAt = account.lastRefreshedAt ?? account.createdAt;
  const lifetimeMs = account.accessTokenExpiresAt.getTime() - issuedAt.getTime();
  return lifetimeMs > 0 ? Math.min(aheadMs, lifetimeMs / 2) : aheadMs;
}

/**
 * Renovação dos tokens das contas conectadas (RNF-02).
 *
 *  - AUTOMÁTICA: o job `tokens.refresh-scan` (worker) encontra as contas ACTIVE cujo token de acesso está perto
 *    de vencer e publica `{ socialAccountId }` em `tokens.renovar`; o consumidor renova.
 *  - NA HORA: `ensureFresh` (usado por ProfileCredentialsService e pela conferência da conexão).
 *
 * Toda renovação acontece SOB TRAVA por conta (`token-refresh:<id>`) e relê o registro depois de pegar a trava:
 * duas instâncias nunca renovam a mesma conta ao mesmo tempo (o refresh token do TikTok é rotativo — usar um já
 * trocado derruba a conexão) e uma mensagem entregue duas vezes não chama a rede de novo.
 * Os tokens só existem em claro na memória, durante a chamada; nunca vão para log, auditoria ou evento.
 */
@Injectable()
export class TokenRefreshService implements OnModuleInit {
  private readonly logger = new Logger(TokenRefreshService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly providers: OAuthProviders,
    private readonly cipher: TokenCipher,
    private readonly locks: LockService,
    private readonly amqp: AmqpService,
    private readonly scheduler: SchedulerService,
    private readonly consumers: ConsumerRegistry,
    private readonly state: ConnectionStateService,
  ) {}

  onModuleInit(): void {
    this.scheduler.registerJob({
      name: 'tokens.refresh-scan',
      // De quanto em quanto tempo procura tokens perto de vencer (o do YouTube dura 1 hora).
      intervalSeconds: this.config.env.TOKEN_REFRESH_SCAN_SECONDS,
      lockTtlSeconds: 60,
      run: async () => {
        const published = await this.enqueueDue();
        if (published > 0) this.logger.log(`Renovação de tokens: ${published} conta(s) na fila.`);
      },
    });
    this.consumers.register(
      QUEUES.TOKENS_REFRESH,
      async (message) => {
        await this.handleMessage(message);
      },
      { concurrency: 2 },
    );
  }

  /**
   * Varredura do agendador: publica em `tokens.renovar` cada conta ACTIVE que precisa de renovação (ou cujo prazo
   * fixo de reconexão passou). Devolve quantas mensagens publicou. Percorre TODAS as áreas: é um job do sistema.
   */
  async enqueueDue(now: Date = new Date()): Promise<number> {
    const aheadMs = this.aheadMs();
    const horizon = new Date(now.getTime() + aheadMs);
    let cursor: string | undefined;
    let published = 0;
    for (;;) {
      const rows: ScanRow[] = await this.prisma.socialAccount.findMany({
        where: {
          status: 'ACTIVE',
          OR: [{ accessTokenExpiresAt: { lte: horizon } }, { refreshTokenExpiresAt: { lte: now } }],
        },
        select: scanSelect,
        orderBy: { id: 'asc' },
        take: SCAN_PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const row of rows) {
        if (!this.needsWork(row, now, aheadMs)) continue;
        await this.amqp.publish(QUEUES.TOKENS_REFRESH, { socialAccountId: row.id });
        published += 1;
      }
      const last = rows.at(-1);
      if (rows.length < SCAN_PAGE_SIZE || !last) break;
      cursor = last.id;
    }
    return published;
  }

  /**
   * Consumidor de `tokens.renovar`. NUNCA lança (lançar mandaria a mensagem para a fila morta): o que falhar de
   * forma passageira fica para a próxima varredura. Idempotente: relê a conta sob trava antes de agir.
   */
  async handleMessage(message: TokensRefreshMessage): Promise<RefreshResult> {
    try {
      return await this.refreshScheduled(message.socialAccountId);
    } catch (error) {
      this.logger.error(
        `Renovação da conta ${message.socialAccountId} não concluída: ${describeFailure(error)}`,
      );
      return { outcome: 'deferred' };
    }
  }

  /** Renovação automática de uma conta. `busy` quando outra instância já está renovando a mesma conta. */
  async refreshScheduled(accountId: string): Promise<RefreshResult> {
    const result = await this.locks.withLock(
      lockName(accountId),
      LOCK_TTL_MS,
      () => this.refreshLocked(accountId, { mode: 'scheduled' }, { source: 'refresh' }),
      { autoExtend: true },
    );
    return result ?? { outcome: 'busy' };
  }

  /**
   * Renovação na hora: garante que o token de acesso da conta vale por pelo menos `minValidityMs`. Usa a MESMA
   * trava da renovação automática e espera por ela (até 20 s) se outra instância estiver renovando.
   * Não lança por erro da rede: devolve o resultado, com o `ProviderError` quando houver.
   */
  ensureFresh(
    accountId: string,
    minValidityMs: number = ON_DEMAND_MIN_VALIDITY_MS,
    options: Partial<RefreshOptions> = {},
  ): Promise<RefreshResult> {
    return this.refreshWaiting(
      accountId,
      { mode: 'validFor', ms: minValidityMs },
      { source: 'on-demand', ...options },
    );
  }

  /**
   * Renova agora mesmo que o prazo guardado diga que o token ainda vale (a rede acabou de recusá-lo), a não ser
   * que outra instância já tenha renovado depois de `since`.
   */
  forceRefresh(
    accountId: string,
    since: Date,
    options: Partial<RefreshOptions> = {},
  ): Promise<RefreshResult> {
    return this.refreshWaiting(
      accountId,
      { mode: 'force', unlessRefreshedAfter: since },
      { source: 'on-demand', ...options },
    );
  }

  private async refreshWaiting(
    accountId: string,
    policy: RefreshPolicy,
    options: RefreshOptions,
  ): Promise<RefreshResult> {
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const result = await this.locks.withLock(
        lockName(accountId),
        LOCK_TTL_MS,
        () => this.refreshLocked(accountId, policy, options),
        { autoExtend: true },
      );
      if (result !== undefined) return result;
      if (Date.now() >= deadline) {
        return {
          outcome: 'busy',
          error: new ProviderError(
            'TRANSIENT',
            'A renovação do acesso desta conta está em andamento. Tente de novo em instantes.',
          ),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  }

  /** Só é chamada com a trava da conta. */
  private async refreshLocked(
    accountId: string,
    policy: RefreshPolicy,
    options: RefreshOptions,
  ): Promise<RefreshResult> {
    const account = await this.prisma.socialAccount.findUnique({
      where: { id: accountId },
      select: refreshSelect,
    });
    if (!account) return { outcome: 'skipped' };
    if (account.status !== 'ACTIVE' && !options.ignoreStatus) return { outcome: 'skipped' };
    const now = new Date();
    const isFacebook = account.network === 'FACEBOOK';

    if (!isFacebook && account.refreshTokenExpiresAt && account.refreshTokenExpiresAt <= now) {
      await this.state.markAccount(
        account.id,
        'EXPIRED',
        reconnectDeadlineReason(account.network),
        options.source,
      );
      return {
        outcome: 'expired',
        error: new ProviderError('AUTH', reconnectDeadlineReason(account.network)),
      };
    }
    if (!this.isDue(account, policy, now)) return { outcome: 'fresh' };
    // Facebook com o acesso da conta já marcado como vencido: só um novo login resolve.
    if (isFacebook && readMeta(account.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) return { outcome: 'skipped' };

    let accessToken: string;
    let refreshToken: string | null;
    try {
      accessToken = this.cipher.decrypt(account.accessTokenEnc);
      refreshToken = account.refreshTokenEnc === null ? null : this.cipher.decrypt(account.refreshTokenEnc);
    } catch (error) {
      if (!(error instanceof TokenCipherError)) throw error;
      this.logger.error(`Conta ${account.id}: token guardado ilegível (${error.code}).`);
      await this.state.markAccount(account.id, 'ERROR', unreadableTokenReason(), options.source);
      return { outcome: 'error', error: new ProviderError('AUTH', unreadableTokenReason()) };
    }
    const secrets = [accessToken, refreshToken];

    try {
      const provider = this.providers.get(account.network);
      const tokens = await provider.refresh({
        accessToken,
        refreshToken,
        accessTokenExpiresAt: account.accessTokenExpiresAt,
      });
      if (typeof tokens.accessToken !== 'string' || tokens.accessToken.length === 0) {
        throw new ProviderError('UNKNOWN', 'A rede não devolveu um token de acesso na renovação.');
      }
      await this.store(account, tokens, now);
      return { outcome: 'refreshed' };
    } catch (error) {
      return this.onFailure(account, error, secrets, options);
    }
  }

  /** Grava o conjunto novo, cifrado — inclusive o refresh token novo, quando a rede rotaciona. */
  private async store(account: RefreshRow, tokens: TokenSet, now: Date): Promise<void> {
    await this.prisma.socialAccount.updateMany({
      where: { id: account.id, workspaceId: account.workspaceId },
      data: {
        accessTokenEnc: this.cipher.encrypt(tokens.accessToken),
        // null = a rede não usa refresh token; se já havia um guardado, ele continua valendo.
        refreshTokenEnc:
          tokens.refreshToken === null ? account.refreshTokenEnc : this.cipher.encrypt(tokens.refreshToken),
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshTokenExpiresAt: tokens.refreshTokenExpiresAt ?? account.refreshTokenExpiresAt,
        lastRefreshedAt: now,
        ...(tokens.scopes.length > 0 ? { scopes: [...tokens.scopes] } : {}),
      },
    });
  }

  private async onFailure(
    account: RefreshRow,
    error: unknown,
    secrets: readonly (string | null)[],
    options: RefreshOptions,
  ): Promise<RefreshResult> {
    const detail = describeFailure(error, secrets);
    if (!(error instanceof ProviderError)) {
      // Rede não configurada neste servidor, banco fora do ar...: nada a concluir sobre a conexão.
      this.logger.error(`Conta ${account.id} (${account.network}): renovação não concluída: ${detail}`);
      return {
        outcome: 'deferred',
        error: new ProviderError('TRANSIENT', 'Não foi possível renovar o acesso agora. Tente de novo.'),
      };
    }
    // Facebook: o token da conta só lista fanpages; sem ele (vencido ou sem permissão) a conexão segue ACTIVE.
    if (error.kind === 'AUTH' || (error.kind === 'PERMISSION' && account.network === 'FACEBOOK')) {
      const reason = reasonFromProviderError(error, account.network, secrets);
      if (account.network === 'FACEBOOK') {
        await this.flagFacebookAccountAccess(account, reason);
      } else {
        await this.state.markAccount(account.id, 'EXPIRED', reason, options.source);
      }
      this.logger.warn(`Conta ${account.id} (${account.network}): a rede recusou a renovação: ${detail}`);
      return { outcome: 'expired', error };
    }
    if (error.kind === 'PERMISSION') {
      await this.state.markAccount(
        account.id,
        'ERROR',
        reasonFromProviderError(error, account.network, secrets),
        options.source,
      );
      this.logger.warn(`Conta ${account.id} (${account.network}): permissão ausente na renovação: ${detail}`);
      return { outcome: 'error', error };
    }
    this.logger.warn(`Conta ${account.id} (${account.network}): renovação adiada: ${detail}`);
    return { outcome: 'deferred', error };
  }

  /**
   * Facebook: o acesso da CONTA venceu, mas a conexão continua ACTIVE (as fanpages publicam com o token próprio).
   * Fica registrado em `meta` para as rotas de fanpages responderem CONNECTION_EXPIRED até reconectar.
   */
  async flagFacebookAccountAccess(
    account: Pick<RefreshRow, 'id' | 'workspaceId' | 'network' | 'meta'>,
    reason: string,
  ): Promise<void> {
    if (account.network !== 'FACEBOOK') return;
    const meta = readMeta(account.meta);
    if (meta[ACCOUNT_ACCESS_EXPIRED_KEY]) return;
    meta[ACCOUNT_ACCESS_EXPIRED_KEY] = new Date().toISOString();
    meta['accountAccessReason'] = reason;
    await this.prisma.socialAccount.updateMany({
      where: { id: account.id, workspaceId: account.workspaceId },
      data: { meta: toJsonColumn(meta) },
    });
  }

  private isDue(account: RefreshRow, policy: RefreshPolicy, now: Date): boolean {
    if (policy.mode === 'force') {
      return !(account.lastRefreshedAt && account.lastRefreshedAt > policy.unlessRefreshedAfter);
    }
    if (!account.accessTokenExpiresAt) return false;
    const remainingMs = account.accessTokenExpiresAt.getTime() - now.getTime();
    if (policy.mode === 'validFor') return remainingMs < policy.ms;
    return remainingMs <= refreshThresholdMs(account, this.aheadMs());
  }

  private needsWork(row: ScanRow, now: Date, aheadMs: number): boolean {
    const isFacebook = row.network === 'FACEBOOK';
    if (isFacebook && readMeta(row.meta)[ACCOUNT_ACCESS_EXPIRED_KEY]) return false;
    if (!isFacebook && row.refreshTokenExpiresAt && row.refreshTokenExpiresAt <= now) return true;
    if (!row.accessTokenExpiresAt) return false;
    return row.accessTokenExpiresAt.getTime() - now.getTime() <= refreshThresholdMs(row, aheadMs);
  }

  private aheadMs(): number {
    return this.config.env.TOKEN_REFRESH_AHEAD_HOURS * HOUR_MS;
  }
}

function lockName(accountId: string): string {
  return `token-refresh:${accountId}`;
}
