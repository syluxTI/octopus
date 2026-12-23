import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  type AuthorizeResponse,
  type ErrorCode,
  NETWORK_LABELS,
  type Network,
  networkParamSchema,
  OAUTH_RETURN_PATH,
} from '@octopus/shared';
import type { CookieOptions, Request, Response } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { randomToken, safeEqual, sha256Hex } from '../../common/crypto/tokens.js';
import { isUniqueViolation } from '../../common/prisma-errors.js';
import { AppConfig } from '../../config/app-config.js';
import { TokenCipher } from '../../infra/crypto/token-cipher.js';
import { PrismaService, type TxClient } from '../../infra/prisma/prisma.service.js';
import { EphemeralStore } from '../../infra/redis/ephemeral-store.js';
import {
  OAuthProviders,
  type ProviderAccount,
  ProviderError,
  type ProviderProfile,
  type TokenSet,
} from '../../providers/provider.types.js';
import { ACCOUNT_MISMATCH_CODE, SINGLE_ACCOUNT_REQUIRED_CODE } from '../../providers/oauth/oauth-common.js';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';
import { ConnectionStateService } from './connection-state.service.js';
import { describeFailure, sanitizeProviderMeta, toJsonColumn } from './connection-utils.js';
import { ConnectionsService, type ProfileLinkTarget } from './connections.service.js';

/** Vida do `state` e do cookie do fluxo. */
export const OAUTH_FLOW_TTL_SECONDS = 600;
const MAX_STATE_LENGTH = 512;
const MAX_CODE_LENGTH = 4096;

/** O que fica guardado no servidor (Redis, uso único) entre o início do login e o retorno. Nada de token. */
interface OAuthFlow {
  v: 1;
  kind: 'connect' | 'reconnect';
  sessionId: string;
  userId: string;
  workspaceId: string;
  blockId: string;
  network: Network;
  /** Conexão que está sendo reconectada (só em `reconnect`). */
  connectionId: string | null;
  /** Verificador PKCE, cifrado com o cofre de tokens (só quando o provedor usa PKCE). */
  codeVerifierEnc: string | null;
  /** SHA-256 do nonce gravado no cookie do fluxo: prende o retorno ao navegador que iniciou. */
  nonceHash: string;
}

interface StartInput {
  kind: OAuthFlow['kind'];
  network: Network;
  blockId: string;
  connectionId: string | null;
  accountHint?: string;
}

/**
 * Login oficial das redes (RF-19): início (`authorize`/`reconnect`) e retorno (`/oauth/:network/callback`).
 * As regras de segurança estão no cabeçalho de packages/shared/src/contracts/connections.ts.
 *
 * O retorno NUNCA responde JSON nem detalhe técnico: sempre devolve o endereço do front para onde redirecionar,
 * com `resultado=ok` ou `resultado=erro&codigo=<ErrorCode>`. O motivo completo fica no log e na auditoria.
 */
@Injectable()
export class OAuthFlowService {
  private readonly logger = new Logger(OAuthFlowService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly providers: OAuthProviders,
    private readonly cipher: TokenCipher,
    private readonly store: EphemeralStore,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly state: ConnectionStateService,
    private readonly connections: ConnectionsService,
  ) {}

  // ── Início ────────────────────────────────────────────────────────────────

  /** Conectar uma rede em um bloco que ainda não tem conta dela. */
  async authorize(
    blockId: string,
    network: Network,
    auth: AuthContext,
    response: Response,
  ): Promise<AuthorizeResponse> {
    const block = await this.prisma.block.findFirst({
      where: { id: blockId, workspaceId: auth.workspace.id },
      select: { id: true, accounts: { where: { network }, select: { id: true } } },
    });
    if (!block) throw new AppException('NOT_FOUND', 404, 'Bloco não encontrado.');
    this.assertConfigured(network);
    if (block.accounts.length > 0) {
      throw new AppException(
        'NETWORK_ALREADY_CONNECTED',
        409,
        `Este bloco já tem uma conta do ${NETWORK_LABELS[network]}. Desconecte-a antes de conectar outra.`,
      );
    }
    return this.start({ kind: 'connect', network, blockId: block.id, connectionId: null }, auth, response);
  }

  /** Reconectar (RF-20): o mesmo login, mas a conta que voltar tem de ser a MESMA da conexão. */
  async reconnect(connectionId: string, auth: AuthContext, response: Response): Promise<AuthorizeResponse> {
    const account = await this.prisma.socialAccount.findFirst({
      where: { id: connectionId, workspaceId: auth.workspace.id },
      select: { id: true, blockId: true, network: true, externalId: true },
    });
    if (!account) throw new AppException('NOT_FOUND', 404, 'Conexão não encontrada.');
    this.assertConfigured(account.network);
    return this.start(
      {
        kind: 'reconnect',
        network: account.network,
        blockId: account.blockId,
        connectionId: account.id,
        accountHint: account.externalId,
      },
      auth,
      response,
    );
  }

  private async start(input: StartInput, auth: AuthContext, response: Response): Promise<AuthorizeResponse> {
    const provider = this.providers.get(input.network);
    const state = randomToken(32);
    const nonce = randomToken(32);
    const codeVerifier = provider.usesPkce ? randomToken(48) : null;
    const flow: OAuthFlow = {
      v: 1,
      kind: input.kind,
      sessionId: auth.session.id,
      userId: auth.user.id,
      workspaceId: auth.workspace.id,
      blockId: input.blockId,
      network: input.network,
      connectionId: input.connectionId,
      codeVerifierEnc: codeVerifier === null ? null : this.cipher.encrypt(codeVerifier),
      nonceHash: sha256Hex(nonce),
    };
    await this.store.put(stateKey(state), flow, OAUTH_FLOW_TTL_SECONDS);
    response.cookie(this.flowCookieName, nonce, {
      ...this.flowCookieOptions(input.network),
      maxAge: OAUTH_FLOW_TTL_SECONDS * 1000,
    });
    const authorizeUrl = provider.buildAuthorizeUrl({
      state,
      redirectUri: this.config.oauthRedirectUri(input.network),
      ...(codeVerifier === null ? {} : { codeChallenge: pkceChallenge(codeVerifier) }),
      ...(input.accountHint === undefined ? {} : { accountHint: input.accountHint }),
    });
    return { authorizeUrl };
  }

  private assertConfigured(network: Network): void {
    if (this.providers.isConfigured(network)) return;
    throw new AppException(
      'PROVIDER_NOT_CONFIGURED',
      409,
      `A conexão com ${NETWORK_LABELS[network]} ainda não foi configurada neste servidor.`,
    );
  }

  // ── Cookie do fluxo ───────────────────────────────────────────────────────

  /** `__Secure-` exige Secure; não dá para usar `__Host-` porque o caminho é restrito ao retorno. */
  get flowCookieName(): string {
    return this.config.env.COOKIE_SECURE ? '__Secure-octopus_oauth' : 'octopus_oauth';
  }

  /**
   * HttpOnly; SameSite=Lax (o retorno é uma navegação vinda do site da rede: Strict não chegaria); Secure conforme
   * COOKIE_SECURE (obrigatório em produção); caminho restrito ao retorno DESTA rede — logins de redes diferentes
   * iniciados ao mesmo tempo não se atropelam.
   */
  flowCookieOptions(network: Network): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.env.COOKIE_SECURE,
      path: new URL(this.config.oauthRedirectUri(network)).pathname,
    };
  }

  // ── Retorno ───────────────────────────────────────────────────────────────

  /** Processa o retorno da rede e devolve o endereço do front para o redirecionamento (302). Nunca lança. */
  async complete(
    networkParam: string,
    query: Record<string, unknown>,
    request: Request,
    response: Response,
  ): Promise<string> {
    const parsed = networkParamSchema.safeParse(networkParam);
    if (!parsed.success) return this.returnUrl({ code: 'OAUTH_STATE_INVALID' });
    const network = parsed.data;
    let flow: OAuthFlow | null = null;
    let validated = false;
    const secrets: (string | null | undefined)[] = [];
    try {
      flow = await this.takeFlow(query);
      // O cookie serve a UM retorno: com o `state` consumido, ele é apagado em qualquer desfecho.
      const nonce = this.readFlowCookie(request);
      response.clearCookie(this.flowCookieName, this.flowCookieOptions(network));
      await this.assertSameOrigin(flow, network, nonce);
      validated = true;
      await this.finish(flow, query, request, secrets);
      return this.returnUrl({ network, blockId: flow.blockId });
    } catch (error) {
      const code = toReturnCode(error);
      const detail = describeFailure(error, secrets);
      if (code === 'INTERNAL_ERROR') {
        this.logger.error(
          `Retorno do login (${network}) falhou: ${detail}`,
          error instanceof Error ? error.stack : undefined,
        );
      } else {
        this.logger.warn(`Retorno do login (${network}) recusado: ${code}: ${detail}`);
      }
      if (flow) await this.auditFailure(flow, network, code, detail, validated, request);
      // O bloco só vai na URL depois de confirmado que o retorno é do navegador e da sessão que iniciaram.
      return this.returnUrl({ network, code, ...(flow && validated ? { blockId: flow.blockId } : {}) });
    }
  }

  /** `state` de uso único: lido e apagado na mesma operação. */
  private async takeFlow(query: Record<string, unknown>): Promise<OAuthFlow> {
    const state = singleParam(query['state'], MAX_STATE_LENGTH);
    if (!state) throw invalidReturn('O retorno veio sem o parâmetro state.');
    const flow = await this.store.take<OAuthFlow>(stateKey(state));
    if (!flow || flow.v !== 1 || typeof flow.sessionId !== 'string') {
      throw invalidReturn('O state não existe, venceu ou já foi usado.');
    }
    return flow;
  }

  /**
   * O retorno tem de ser da MESMA rede, do MESMO navegador (nonce do cookie do fluxo, em tempo constante) e a
   * sessão que iniciou precisa continuar válida no banco. O cookie de sessão (SameSite=Strict) não chega aqui.
   */
  private async assertSameOrigin(flow: OAuthFlow, network: Network, nonce: string | null): Promise<void> {
    if (flow.network !== network) throw invalidReturn('O state foi emitido para outra rede.');
    if (nonce === null || !safeEqual(sha256Hex(nonce), flow.nonceHash)) {
      throw invalidReturn(
        'O cookie do fluxo está ausente ou não confere: o retorno veio de outro navegador.',
      );
    }
    const session = await this.prisma.session.findUnique({
      where: { id: flow.sessionId },
      select: {
        userId: true,
        expiresAt: true,
        lastSeenAt: true,
        revokedAt: true,
        user: {
          select: { role: true, status: true, workspaceId: true, workspace: { select: { active: true } } },
        },
      },
    });
    const alive =
      session !== null &&
      session.userId === flow.userId &&
      this.sessions.isAlive(session) &&
      session.user.status === 'ACTIVE' &&
      session.user.workspace.active &&
      (session.user.role === 'ADMIN' || session.user.workspaceId === flow.workspaceId);
    if (!alive) throw invalidReturn('A sessão que iniciou o login não vale mais.');
  }

  private readFlowCookie(request: Request): string | null {
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const value = cookies?.[this.flowCookieName];
    return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
  }

  /** Troca o código por tokens, busca a conta, aplica as regras do contrato e grava tudo (cifrado). */
  private async finish(
    flow: OAuthFlow,
    query: Record<string, unknown>,
    request: Request,
    secrets: (string | null | undefined)[],
  ): Promise<void> {
    const { network, workspaceId, blockId } = flow;
    const denial = singleParam(query['error'], 200);
    const code = singleParam(query['code'], MAX_CODE_LENGTH);
    if (denial) {
      throw new AppException('OAUTH_DENIED', 400, `A rede devolveu o erro "${denial}" (acesso negado).`);
    }
    if (!code) throw invalidReturn('O retorno veio sem o código de autorização.');
    secrets.push(code);

    const block = await this.prisma.block.findFirst({
      where: { id: blockId, workspaceId },
      select: { id: true },
    });
    if (!block) throw new AppException('NOT_FOUND', 404, 'O bloco foi apagado durante o login.');
    const existing =
      flow.kind === 'reconnect' && flow.connectionId
        ? await this.prisma.socialAccount.findFirst({
            where: { id: flow.connectionId, workspaceId, blockId, network },
            select: {
              id: true,
              externalId: true,
              displayName: true,
              username: true,
              profiles: { select: { id: true } },
            },
          })
        : null;
    if (flow.kind === 'reconnect' && !existing) {
      throw new AppException('NOT_FOUND', 404, 'A conexão foi removida durante o login.');
    }
    if (flow.kind === 'connect') await this.assertNetworkFree(workspaceId, blockId, network);

    const provider = this.providers.get(network);
    const redirectUri = this.config.oauthRedirectUri(network);
    const codeVerifier =
      flow.codeVerifierEnc === null ? undefined : this.cipher.decrypt(flow.codeVerifierEnc);
    secrets.push(codeVerifier);
    const tokens = await provider.exchangeCode({
      code,
      redirectUri,
      ...(codeVerifier === undefined ? {} : { codeVerifier }),
    });
    secrets.push(tokens.accessToken, tokens.refreshToken);
    if (typeof tokens.accessToken !== 'string' || tokens.accessToken.length === 0) {
      throw new ProviderError('UNKNOWN', 'A rede não devolveu um token de acesso.');
    }
    const remote = await provider.fetchAccount(
      tokens.accessToken,
      existing
        ? { expectedExternalId: existing.externalId }
        : { connectedExternalIds: await this.connectedExternalIds(workspaceId, network) },
    );
    if (!remote.externalId)
      throw new ProviderError('UNKNOWN', 'A rede não devolveu o identificador da conta.');
    if (network !== 'FACEBOOK' && remote.profiles.length === 0) {
      throw new ProviderError(
        'PERMISSION',
        `A conta do ${NETWORK_LABELS[network]} não tem um perfil em que o Octopus possa publicar.`,
      );
    }

    if (existing) {
      if (remote.externalId !== existing.externalId) {
        const elsewhere = await this.prisma.socialAccount.findFirst({
          where: { workspaceId, network, externalId: remote.externalId, id: { not: existing.id } },
          select: { id: true },
        });
        throw elsewhere
          ? accountInAnotherBlock(network)
          : new AppException(
              'CONFLICT',
              409,
              `Para reconectar, entre com a mesma conta do ${NETWORK_LABELS[network]} (${existing.username ?? existing.displayName}).`,
            );
      }
      // Facebook: as fanpages já escolhidas recebem o token novo (o antigo pode ter caído junto com o da conta).
      const pages =
        network === 'FACEBOOK' && existing.profiles.length > 0 && provider.listPages
          ? await provider.listPages(tokens.accessToken)
          : null;
      for (const page of pages ?? []) secrets.push(page.token?.value);
      await this.prisma.$transaction((tx) =>
        this.saveReconnection(tx, flow, existing.id, tokens, remote, pages, request),
      );
      // O login novo pode ter concedido outras fanpages: a lista guardada deixa de valer.
      if (network === 'FACEBOOK') await this.connections.forgetPages(existing.id);
      if (network === 'FACEBOOK') await this.state.syncFacebookStatus(existing.id, 'reconnect');
    } else {
      try {
        await this.prisma.$transaction((tx) => this.saveConnection(tx, flow, tokens, remote, request));
      } catch (error) {
        // Corrida: dois retornos gravando a mesma rede no bloco, ou a mesma conta em dois blocos.
        if (isUniqueViolation(error)) {
          await this.assertNetworkFree(workspaceId, blockId, network);
          throw accountInAnotherBlock(network);
        }
        throw error;
      }
    }
    await this.state.notify(workspaceId, blockId, network);
  }

  /** Contas da rede já ligadas a blocos desta área (um login do Instagram pode liberar várias de uma vez). */
  private async connectedExternalIds(workspaceId: string, network: Network): Promise<string[]> {
    const rows = await this.prisma.socialAccount.findMany({
      where: { workspaceId, network },
      select: { externalId: true },
    });
    return rows.map((row) => row.externalId);
  }

  private async assertNetworkFree(workspaceId: string, blockId: string, network: Network): Promise<void> {
    const taken = await this.prisma.socialAccount.findFirst({
      where: { workspaceId, blockId, network },
      select: { id: true },
    });
    if (taken) {
      throw new AppException(
        'NETWORK_ALREADY_CONNECTED',
        409,
        `O bloco já tem uma conta do ${NETWORK_LABELS[network]}.`,
      );
    }
  }

  private accountData(flow: OAuthFlow, tokens: TokenSet, remote: ProviderAccount, now: Date) {
    return {
      displayName: remote.displayName || remote.username || NETWORK_LABELS[flow.network],
      username: remote.username,
      avatarUrl: remote.avatarUrl,
      status: 'ACTIVE' as const,
      statusReason: null,
      scopes: [...tokens.scopes],
      accessTokenEnc: this.cipher.encrypt(tokens.accessToken),
      refreshTokenEnc: tokens.refreshToken === null ? null : this.cipher.encrypt(tokens.refreshToken),
      accessTokenExpiresAt: tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      // Momento em que o conjunto atual de tokens foi obtido: base da "metade da vida" na renovação automática.
      lastRefreshedAt: now,
      lastCheckedAt: now,
      // Grava só os dados do provedor: o aviso de acesso vencido da conta do Facebook some ao reconectar.
      meta: toJsonColumn(sanitizeProviderMeta(remote.meta)),
      connectedById: flow.userId,
    };
  }

  private async saveConnection(
    tx: TxClient,
    flow: OAuthFlow,
    tokens: TokenSet,
    remote: ProviderAccount,
    request: Request,
  ): Promise<void> {
    const { workspaceId, blockId, network } = flow;
    const elsewhere = await tx.socialAccount.findFirst({
      where: { workspaceId, network, externalId: remote.externalId },
      select: { id: true },
    });
    if (elsewhere) throw accountInAnotherBlock(network);
    const account = await tx.socialAccount.create({
      data: {
        workspaceId,
        blockId,
        network,
        externalId: remote.externalId,
        ...this.accountData(flow, tokens, remote, new Date()),
      },
      select: { id: true },
    });
    const target: ProfileLinkTarget = { workspaceId, blockId, accountId: account.id, network };
    // Facebook nasce sem perfis: as fanpages são escolhidas depois (PUT /connections/:id/facebook-pages).
    const profiles = network === 'FACEBOOK' ? [] : remote.profiles;
    for (const profile of profiles) {
      await this.connections.attachProfile(tx, target, profile, () => accountInAnotherBlock(network));
    }
    await this.audit.record(
      {
        action: 'connection.created',
        userId: flow.userId,
        workspaceId,
        entity: 'connection',
        entityId: account.id,
        meta: {
          network,
          blockId,
          externalId: remote.externalId,
          displayName: remote.displayName,
          profiles: profiles.length,
          scopes: [...tokens.scopes],
        },
        request,
      },
      tx,
    );
  }

  private async saveReconnection(
    tx: TxClient,
    flow: OAuthFlow,
    accountId: string,
    tokens: TokenSet,
    remote: ProviderAccount,
    pages: ProviderProfile[] | null,
    request: Request,
  ): Promise<void> {
    const { workspaceId, blockId, network } = flow;
    const updated = await tx.socialAccount.updateMany({
      where: { id: accountId, workspaceId },
      data: this.accountData(flow, tokens, remote, new Date()),
    });
    if (updated.count === 0)
      throw new AppException('NOT_FOUND', 404, 'A conexão foi removida durante o login.');
    const target: ProfileLinkTarget = { workspaceId, blockId, accountId, network };

    if (network === 'FACEBOOK') {
      const attached = await tx.profile.findMany({
        where: { workspaceId, socialAccountId: accountId },
        select: { id: true, externalId: true },
      });
      for (const profile of pages === null ? [] : attached) {
        const page = pages?.find((candidate) => candidate.externalId === profile.externalId);
        if (page?.token?.value && page.canPublish !== false) {
          await this.connections.attachProfile(tx, target, page, () => accountInAnotherBlock(network));
        } else {
          await tx.profile.updateMany({
            where: { id: profile.id, workspaceId, socialAccountId: accountId },
            data: {
              status: 'ERROR',
              statusReason: 'A conta conectada não administra mais esta fanpage ou não pode publicar nela.',
            },
          });
        }
      }
    } else {
      const kept: string[] = [];
      for (const profile of remote.profiles) {
        kept.push(
          await this.connections.attachProfile(tx, target, profile, () => accountInAnotherBlock(network)),
        );
      }
      const gone = await tx.profile.findMany({
        where: { workspaceId, socialAccountId: accountId, id: { notIn: kept } },
        select: { id: true },
      });
      if (gone.length > 0) {
        await this.connections.detachProfiles(tx, { workspaceId, ids: gone.map((profile) => profile.id) });
      }
    }
    await this.audit.record(
      {
        action: 'connection.reconnected',
        userId: flow.userId,
        workspaceId,
        entity: 'connection',
        entityId: accountId,
        meta: { network, blockId, externalId: remote.externalId, scopes: [...tokens.scopes] },
        request,
      },
      tx,
    );
  }

  private async auditFailure(
    flow: OAuthFlow,
    network: Network,
    errorCode: ErrorCode,
    detail: string,
    validated: boolean,
    request: Request,
  ): Promise<void> {
    try {
      await this.audit.record({
        // `oauth_rejected`: o retorno não era de quem iniciou (possível ataque); `oauth_failed`: o login não deu certo.
        action: validated ? 'connection.oauth_failed' : 'connection.oauth_rejected',
        userId: flow.userId,
        workspaceId: flow.workspaceId,
        entity: flow.connectionId ? 'connection' : 'block',
        entityId: flow.connectionId ?? flow.blockId,
        meta: { network, blockId: flow.blockId, kind: flow.kind, errorCode, detail },
        request,
      });
    } catch (error) {
      this.logger.error(`Falha ao auditar o retorno do login: ${describeFailure(error)}`);
    }
  }

  /** Endereço do front no formato do contrato. A rede vai em minúsculas, como no `:network` das rotas. */
  private returnUrl(result: { network?: Network; blockId?: string; code?: ErrorCode }): string {
    const url = new URL(`${this.config.env.APP_URL}${OAUTH_RETURN_PATH}`);
    if (result.blockId) url.searchParams.set('bloco', result.blockId);
    if (result.network) url.searchParams.set('rede', result.network.toLowerCase());
    url.searchParams.set('resultado', result.code ? 'erro' : 'ok');
    if (result.code) url.searchParams.set('codigo', result.code);
    return url.toString();
  }
}

function stateKey(state: string): string {
  return `oauth-state:${sha256Hex(state)}`;
}

/** Desafio PKCE (S256): base64url do SHA-256 do verificador. */
function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Parâmetro de consulta simples (texto único, não vazio e de tamanho razoável); o resto é tratado como ausente. */
function singleParam(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

function invalidReturn(detail: string): AppException {
  return new AppException('OAUTH_STATE_INVALID', 400, detail);
}

function accountInAnotherBlock(network: Network): AppException {
  return new AppException(
    'ACCOUNT_IN_ANOTHER_BLOCK',
    409,
    `Esta conta do ${NETWORK_LABELS[network]} já está conectada em outro bloco.`,
  );
}

/** Código que vai na URL de retorno. Só o código: a mensagem fica no log e na auditoria. */
function toReturnCode(error: unknown): ErrorCode {
  if (error instanceof AppException) return error.code;
  if (error instanceof ProviderError) {
    if (error.code === ACCOUNT_MISMATCH_CODE) return 'CONFLICT';
    if (error.code === SINGLE_ACCOUNT_REQUIRED_CODE) return 'SINGLE_ACCOUNT_REQUIRED';
    return error.kind === 'AUTH' ? 'CONNECTION_EXPIRED' : 'PROVIDER_ERROR';
  }
  return 'INTERNAL_ERROR';
}
