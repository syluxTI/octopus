import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import {
  type AiIntegration,
  type AiTestResponse,
  type FieldError,
  type IntegrationsResponse,
  NETWORKS,
  type Network,
  type NetworkIntegration,
  type SaveAiIntegrationRequest,
  type SaveNetworkIntegrationRequest,
  usesLoginConfig,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AppConfig } from '../../config/app-config.js';
import { Prisma } from '../../generated/prisma/client.js';
import { TokenCipher } from '../../infra/crypto/token-cipher.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RateCounterService } from '../../infra/redis/rate-counter.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AiClient, DEFAULT_AI_MODEL } from '../texts/ai-client.js';
import { type AiKeyTestResult, describeAiModel, describeAiTestError } from './ai-key-test.js';
import {
  AI_INTEGRATION_KEY,
  type AiSettings,
  IntegrationSettings,
  type IntegrationSnapshot,
  type NetworkAppSettings,
  type PanelStamp,
  readPanelConfigId,
  readPanelModel,
} from './integration-settings.js';

/** Testes da chave da IA por Admin a cada janela (contrato: no máximo 6 por minuto). */
export const AI_TEST_RATE_LIMIT = 6;
export const AI_TEST_RATE_WINDOW_SECONDS = 60;
/** Teto do teste da chave: passou disso, a resposta é "sem resposta da Anthropic". */
export const AI_TEST_TIMEOUT_MS = 15_000;

const AI_NOT_CONFIGURED_MESSAGE = 'Nenhuma chave de IA em uso. Grave a chave antes de testar.';
const AI_TEST_RATE_LIMITED_MESSAGE = 'Muitos testes em pouco tempo. Aguarde um instante e tente de novo.';
const SECRET_REQUIRED_MESSAGE = 'Informe a chave secreta do aplicativo.';
const SECRET_REQUIRED_NEW_APP_MESSAGE =
  'O identificador do aplicativo mudou: informe também a chave secreta do novo aplicativo.';

const CONFIG_REQUIRED_MESSAGE = 'Informe o ID da configuração de login.';
const CONFIG_NOT_USED_MESSAGE = 'Esta rede não usa configuração de login.';

type UpdaterNames = ReadonlyMap<string, string>;

/**
 * Integrações gravadas pelo Admin (rotas /integrations…). Regras no cabeçalho de
 * packages/shared/src/contracts/integrations.ts.
 *
 * Esta seção é do SISTEMA INTEIRO e só do ADMIN: as linhas de `integration_settings` não pertencem a uma área de
 * trabalho, por isso as consultas daqui não filtram por `workspaceId` e a auditoria sai sem área.
 *
 * Segredos: entram cifrados no banco (`TokenCipher`, o cofre dos tokens das redes) e nunca saem — as respostas,
 * a auditoria e os logs levam só os NOMES dos campos alterados.
 */
@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly cipher: TokenCipher,
    private readonly settings: IntegrationSettings,
    private readonly ai: AiClient,
    private readonly rate: RateCounterService,
    private readonly audit: AuditService,
  ) {}

  /** A tela inteira. Relê o banco antes de responder: o Admin sempre vê o que está gravado agora. */
  async overview(): Promise<IntegrationsResponse> {
    const snapshot = await this.settings.reload();
    const stamps = [...NETWORKS.map((network) => snapshot.networks[network].panel), snapshot.ai.panel];
    const [accounts, names] = await Promise.all([this.countAccountsByNetwork(), this.updaterNames(stamps)]);
    return {
      simulation: this.settings.simulation,
      networks: NETWORKS.map((network) =>
        this.toNetworkView(snapshot.networks[network], accounts.get(network) ?? 0, names),
      ),
      ai: this.toAiView(snapshot.ai, names),
    };
  }

  /**
   * Grava o aplicativo de uma rede. O segredo pode ser omitido só quando o painel já tem um segredo utilizável
   * para ESTE identificador: na primeira gravação e quando o identificador muda, ele é obrigatório.
   */
  async saveNetwork(
    network: Network,
    input: SaveNetworkIntegrationRequest,
    auth: AuthContext,
    request: Request,
  ): Promise<NetworkIntegration> {
    const changed = await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationSetting.findUnique({
        where: { key: network },
        select: { clientId: true, secretEnc: true, options: true },
      });
      const sameApp = row?.clientId === input.clientId;
      const details: FieldError[] = [];
      if (input.clientSecret === undefined && !(sameApp && this.isReadable(row.secretEnc))) {
        const message = row?.clientId && !sameApp ? SECRET_REQUIRED_NEW_APP_MESSAGE : SECRET_REQUIRED_MESSAGE;
        details.push({ path: 'clientSecret', message });
      }
      // A configuração de login pertence ao aplicativo: trocou o aplicativo, a gravada não serve mais.
      const savedConfigId = sameApp ? readPanelConfigId(row.options) : null;
      const configId = input.configId ?? savedConfigId;
      if (usesLoginConfig(network) && configId === null) {
        details.push({ path: 'configId', message: CONFIG_REQUIRED_MESSAGE });
      } else if (!usesLoginConfig(network) && input.configId !== undefined) {
        details.push({ path: 'configId', message: CONFIG_NOT_USED_MESSAGE });
      }
      const [firstError] = details;
      if (firstError) throw new AppException('VALIDATION_ERROR', 422, firstError.message, { details });

      const fields: string[] = [];
      if (!sameApp) fields.push('clientId');
      if (input.clientSecret !== undefined) fields.push('clientSecret');
      if (configId !== savedConfigId) fields.push('configId');
      // Tudo igual ao gravado: não há o que gravar nem o que auditar.
      if (fields.length === 0) return false;

      const data = {
        clientId: input.clientId,
        ...(input.clientSecret !== undefined ? { secretEnc: this.cipher.encrypt(input.clientSecret) } : {}),
        ...(configId !== null ? { options: { configId } } : {}),
        updatedById: auth.user.id,
      };
      await tx.integrationSetting.upsert({
        where: { key: network },
        create: { key: network, ...data },
        update: data,
      });
      await this.audit.record(
        {
          action: 'integration.updated',
          auth,
          workspaceId: null,
          entity: 'integration',
          entityId: network,
          meta: { integration: network, fields },
          request,
        },
        tx,
      );
      return true;
    });
    return this.networkAfter(network, changed);
  }

  /** Apaga o que o painel gravou para a rede; volta a valer o ambiente, se ele definir o aplicativo. Idempotente. */
  async clearNetwork(network: Network, auth: AuthContext, request: Request): Promise<NetworkIntegration> {
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.integrationSetting.deleteMany({ where: { key: network } });
      if (count === 0) return false;
      await this.audit.record(
        {
          action: 'integration.cleared',
          auth,
          workspaceId: null,
          entity: 'integration',
          entityId: network,
          meta: {
            integration: network,
            fields: ['clientId', 'clientSecret', ...(usesLoginConfig(network) ? ['configId'] : [])],
          },
          request,
        },
        tx,
      );
      return true;
    });
    return this.networkAfter(network, changed);
  }

  /**
   * Grava a chave e/ou o modelo da IA (independentes): campo omitido mantém o que está gravado; `model: null`
   * tira o modelo do painel. Só com `model` e sem linha, cria a linha sem chave (a chave segue a do ambiente).
   */
  async saveAi(input: SaveAiIntegrationRequest, auth: AuthContext, request: Request): Promise<AiIntegration> {
    const changed = await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationSetting.findUnique({
        where: { key: AI_INTEGRATION_KEY },
        select: { secretEnc: true, options: true },
      });
      const fields: string[] = [];
      let secretEnc = row?.secretEnc ?? null;
      if (input.apiKey !== undefined) {
        secretEnc = this.cipher.encrypt(input.apiKey);
        fields.push('apiKey');
      }
      let model = readPanelModel(row?.options);
      if (input.model !== undefined && input.model !== model) {
        model = input.model;
        fields.push('model');
      }
      if (fields.length === 0) return false;

      if (secretEnc === null && model === null) {
        // Sem chave e sem modelo a linha não diz nada: sai, e a tela volta a mostrar só o ambiente.
        await tx.integrationSetting.deleteMany({ where: { key: AI_INTEGRATION_KEY } });
      } else {
        const data = {
          secretEnc,
          options: model === null ? Prisma.DbNull : { model },
          updatedById: auth.user.id,
        };
        await tx.integrationSetting.upsert({
          where: { key: AI_INTEGRATION_KEY },
          create: { key: AI_INTEGRATION_KEY, ...data },
          update: data,
        });
      }
      await this.audit.record(
        {
          action: 'integration.updated',
          auth,
          workspaceId: null,
          entity: 'integration',
          entityId: AI_INTEGRATION_KEY,
          meta: { integration: AI_INTEGRATION_KEY, fields },
          request,
        },
        tx,
      );
      return true;
    });
    return this.aiAfter(changed);
  }

  /** Apaga o que o painel gravou para a IA (chave e modelo); voltam a valer os do ambiente. Idempotente. */
  async clearAi(auth: AuthContext, request: Request): Promise<AiIntegration> {
    const changed = await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationSetting.findUnique({
        where: { key: AI_INTEGRATION_KEY },
        select: { secretEnc: true, options: true },
      });
      if (!row) return false;
      await tx.integrationSetting.deleteMany({ where: { key: AI_INTEGRATION_KEY } });
      const fields = [
        ...(row.secretEnc ? ['apiKey'] : []),
        ...(readPanelModel(row.options) ? ['model'] : []),
      ];
      await this.audit.record(
        {
          action: 'integration.cleared',
          auth,
          workspaceId: null,
          entity: 'integration',
          entityId: AI_INTEGRATION_KEY,
          meta: { integration: AI_INTEGRATION_KEY, fields },
          request,
        },
        tx,
      );
      return true;
    });
    return this.aiAfter(changed);
  }

  /**
   * Confere a chave e o modelo EM USO sem gerar texto: consulta a ficha do modelo na Anthropic. Com chave, a
   * resposta é sempre 200 — `ok` e a frase dizem o que aconteceu.
   */
  async testAi(auth: AuthContext, request: Request): Promise<AiTestResponse> {
    const { ai } = await this.settings.reload();
    if (!this.ai.available) {
      throw new AppException('PROVIDER_NOT_CONFIGURED', 409, AI_NOT_CONFIGURED_MESSAGE);
    }
    await this.enforceTestRateLimit(auth);

    const { model } = ai;
    let result: AiKeyTestResult;
    try {
      result = describeAiModel(model, await this.ai.retrieveModel(model, { timeoutMs: AI_TEST_TIMEOUT_MS }));
    } catch (error) {
      const described = describeAiTestError(model, error);
      if (!described) throw error;
      result = described;
      // O motivo técnico fica no log, sem a chave e sem a mensagem crua da resposta.
      const status = error instanceof Anthropic.APIError && error.status ? ` status=${error.status}` : '';
      const requestId =
        error instanceof Anthropic.APIError && error.requestID ? ` requestId=${error.requestID}` : '';
      this.logger.warn(`Teste da chave da IA (${model}): ${result.outcome}${status}${requestId}`);
    }

    await this.audit.record({
      action: 'integration.ai_tested',
      auth,
      workspaceId: null,
      entity: 'integration',
      entityId: AI_INTEGRATION_KEY,
      meta: {
        integration: AI_INTEGRATION_KEY,
        model,
        ok: result.ok,
        outcome: result.outcome,
        origin: ai.source,
      },
      request,
    });
    return { ok: result.ok, model, message: result.message };
  }

  private async enforceTestRateLimit(auth: AuthContext): Promise<void> {
    const result = await this.rate.hit(
      `integrations-ai-test:${auth.user.id}`,
      AI_TEST_RATE_LIMIT,
      AI_TEST_RATE_WINDOW_SECONDS,
    );
    if (result.allowed) return;
    const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000));
    throw new AppException('RATE_LIMITED', 429, AI_TEST_RATE_LIMITED_MESSAGE, { retryAfterSeconds });
  }

  /** O segredo gravado decifra com as chaves atuais do cofre (um que não decifra conta como ausente). */
  private isReadable(envelope: string | null | undefined): boolean {
    if (!envelope) return false;
    try {
      this.cipher.decrypt(envelope);
      return true;
    } catch {
      return false;
    }
  }

  /** Estado da rede depois de uma gravação: recarrega o retrato e, se algo mudou, avisa os outros processos. */
  private async networkAfter(network: Network, changed: boolean): Promise<NetworkIntegration> {
    const snapshot = await this.refresh(changed);
    const app = snapshot.networks[network];
    const [accounts, names] = await Promise.all([
      // Sem filtro por área de propósito (ver `countAccountsByNetwork`).
      this.prisma.socialAccount.count({ where: { network } }),
      this.updaterNames([app.panel]),
    ]);
    return this.toNetworkView(app, accounts, names);
  }

  private async aiAfter(changed: boolean): Promise<AiIntegration> {
    const snapshot = await this.refresh(changed);
    return this.toAiView(snapshot.ai, await this.updaterNames([snapshot.ai.panel]));
  }

  private refresh(changed: boolean): Promise<IntegrationSnapshot> {
    return changed ? this.settings.notifyChanged() : this.settings.reload();
  }

  /**
   * Contas conectadas por rede em TODAS as áreas de trabalho. Aqui NÃO há filtro por `workspaceId`, de
   * propósito: o aplicativo de uma rede é um só para o sistema inteiro, então trocar ou apagar a chave atinge
   * as contas de todas as áreas, e é esse total que o Admin (único perfil com acesso a esta seção) precisa ver
   * antes de mexer. A resposta leva só o número, nunca dados das contas.
   */
  private async countAccountsByNetwork(): Promise<Map<Network, number>> {
    const groups = await this.prisma.socialAccount.groupBy({ by: ['network'], _count: { _all: true } });
    return new Map(groups.map((group) => [group.network, group._count._all]));
  }

  /** Nomes de quem gravou (usuário removido não aparece: a coluna fica nula e `updatedBy` volta null). */
  private async updaterNames(stamps: readonly (PanelStamp | null)[]): Promise<UpdaterNames> {
    const ids = [...new Set(stamps.flatMap((stamp) => (stamp?.updatedById ? [stamp.updatedById] : [])))];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(users.map((user) => [user.id, user.name]));
  }

  private toNetworkView(
    app: NetworkAppSettings,
    connectedAccounts: number,
    names: UpdaterNames,
  ): NetworkIntegration {
    return {
      network: app.network,
      clientId: app.clientId,
      secretSet: app.clientSecret !== null,
      configId: app.configId,
      source: app.source,
      envFallback: app.envFallback,
      configured: app.configured,
      redirectUri: this.config.oauthRedirectUri(app.network),
      connectedAccounts,
      ...this.toStampView(app.panel, names),
    };
  }

  private toAiView(ai: AiSettings, names: UpdaterNames): AiIntegration {
    return {
      keySet: ai.apiKey !== null,
      source: ai.source,
      envFallback: ai.envFallback,
      model: ai.model,
      modelSource: ai.modelSource,
      defaultModel: DEFAULT_AI_MODEL,
      ...this.toStampView(ai.panel, names),
    };
  }

  private toStampView(
    stamp: PanelStamp | null,
    names: UpdaterNames,
  ): Pick<NetworkIntegration, 'updatedAt' | 'updatedBy'> {
    if (!stamp) return { updatedAt: null, updatedBy: null };
    const name = stamp.updatedById ? names.get(stamp.updatedById) : undefined;
    return {
      updatedAt: stamp.updatedAt.toISOString(),
      updatedBy: stamp.updatedById && name !== undefined ? { id: stamp.updatedById, name } : null,
    };
  }
}
