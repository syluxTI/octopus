import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { TokenCipher, TokenCipherError } from '../../infra/crypto/token-cipher.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { DEFAULT_AI_MODEL } from '../texts/ai-client.js';
import {
  type IntegrationSnapshot,
  IntegrationSettings,
  type IntegrationState,
  type PanelEntry,
  readPanelConfigId,
  readPanelModel,
  resolveIntegrations,
} from './integration-settings.js';

/** Canal do Redis (sem o prefixo do ambiente) onde um processo avisa os outros de que as chaves mudaram. */
export const INTEGRATIONS_CHANNEL_NAME = 'integrations';

/** Recarga periódica: garante a atualização de quem perdeu o aviso (Redis fora do ar, processo reiniciando). */
export const INTEGRATIONS_RELOAD_INTERVAL_MS = 30_000;

/** Resumo do retrato, para saber se o conteúdo mudou sem guardar outra cópia dos segredos. */
function fingerprint(state: IntegrationState): string {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

/**
 * Implementação real de `IntegrationSettings`: retrato em memória da tabela `integration_settings`, com o
 * ambiente como reserva.
 *
 * O retrato é carregado na subida do módulo (antes de o agendador e os consumidores do worker começarem, que só
 * ligam em `onApplicationBootstrap`) e recarregado:
 *   1. logo depois de cada gravação feita NESTE processo (`notifyChanged`);
 *   2. quando chega o aviso de outro processo pelo canal `${REDIS_PREFIX}:integrations` — é assim que a troca
 *      feita na API chega ao worker (renovação de tokens, publicação, métricas) em instantes;
 *   3. a cada 30 s, por garantia.
 *
 * O aviso não carrega chave nenhuma: só diz "releia o banco". Com o Redis fora do ar o processo sobe do mesmo
 * jeito e fica com as recargas 1 e 3.
 *
 * Segredo que não decifra (chave do cofre trocada sem manter a antiga) conta como ausente: fica o erro no log,
 * sem o valor, e a integração segue com o ambiente.
 */
@Injectable()
export class DbIntegrationSettings extends IntegrationSettings implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('IntegrationSettings');
  /** Identifica este processo nos avisos, para ele não recarregar por causa do próprio aviso. */
  private readonly instanceId = randomUUID();

  private current: IntegrationSnapshot;
  private currentFingerprint: string;
  /** Recargas em fila: cada uma começa depois da anterior, então a última leitura do banco é a que fica. */
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private destroyed = false;
  /** Segredos que não decifram já relatados (chave → envelope), para o log não repetir a cada recarga. */
  private readonly undecryptable = new Map<string, string>();

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly cipher: TokenCipher,
    private readonly redis: RedisService,
  ) {
    super();
    // Até a primeira leitura do banco vale só o ambiente.
    const state = resolveIntegrations(config.env, [], DEFAULT_AI_MODEL);
    this.current = { version: 0, ...state };
    this.currentFingerprint = fingerprint(state);
  }

  get simulation(): boolean {
    return this.config.env.PROVIDERS_SIMULATION;
  }

  get snapshot(): IntegrationSnapshot {
    return this.current;
  }

  /**
   * Primeira carga (se o banco não responde, a subida falha, como no `PrismaService`: seguir só com o ambiente
   * faria o worker renovar tokens com o aplicativo errado), assinatura do canal e recarga periódica.
   */
  async onModuleInit(): Promise<void> {
    await this.reload();
    this.listen();
    this.timer = setInterval(
      () => this.reloadInBackground('recarga periódica'),
      INTEGRATIONS_RELOAD_INTERVAL_MS,
    );
    // O timer não segura o processo (nem o encerramento de um teste).
    this.timer.unref();
  }

  /** Para o timer e a assinatura e espera a recarga em andamento (ela usa o banco, que fecha em seguida). */
  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await this.queue;
  }

  reload(): Promise<IntegrationSnapshot> {
    // `queue` nunca rejeita: a falha de uma recarga vai para quem a pediu e não trava as seguintes.
    const next = this.queue.then(() => this.load());
    this.queue = next.catch(() => undefined);
    return next;
  }

  async notifyChanged(): Promise<IntegrationSnapshot> {
    try {
      return await this.reload();
    } finally {
      // O aviso sai mesmo que a recarga local falhe: a linha já está gravada e os outros processos precisam saber.
      await this.publishNotice();
    }
  }

  /** Avisa os outros processos. Nunca lança: quem perder o aviso se atualiza na recarga periódica. */
  private async publishNotice(): Promise<void> {
    try {
      await this.redis.publish(INTEGRATIONS_CHANNEL_NAME, JSON.stringify({ origin: this.instanceId }));
    } catch (error) {
      this.logger.warn(
        `Aviso de mudança nas integrações não publicado (Redis indisponível): ${describe(error)}. ` +
          'Os outros processos se atualizam na recarga periódica.',
      );
    }
  }

  private async load(): Promise<IntegrationSnapshot> {
    const rows = await this.prisma.integrationSetting.findMany({
      select: {
        key: true,
        clientId: true,
        secretEnc: true,
        options: true,
        updatedAt: true,
        updatedById: true,
      },
    });
    const entries = rows.map((row): PanelEntry => ({
      key: row.key,
      clientId: row.clientId,
      secret: this.decrypt(row.key, row.secretEnc),
      model: readPanelModel(row.options),
      configId: readPanelConfigId(row.options),
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    }));
    for (const key of [...this.undecryptable.keys()]) {
      if (!rows.some((row) => row.key === key && row.secretEnc === this.undecryptable.get(key))) {
        this.undecryptable.delete(key);
      }
    }

    const state = resolveIntegrations(this.config.env, entries, DEFAULT_AI_MODEL);
    const nextFingerprint = fingerprint(state);
    if (nextFingerprint !== this.currentFingerprint) {
      this.current = { version: this.current.version + 1, ...state };
      this.currentFingerprint = nextFingerprint;
    }
    return this.current;
  }

  private decrypt(key: string, envelope: string | null): string | null {
    if (!envelope) return null;
    try {
      return this.cipher.decrypt(envelope);
    } catch (error) {
      if (this.undecryptable.get(key) !== envelope) {
        this.undecryptable.set(key, envelope);
        const reason = error instanceof TokenCipherError ? error.code : 'erro inesperado';
        this.logger.error(
          `O segredo da integração ${key} gravado no painel não pôde ser decifrado (${reason}): confira ` +
            'TOKEN_ENCRYPTION_KEYS ou grave a chave de novo em Configurações → Integrações. ' +
            'Até lá vale o que o ambiente do servidor definir.',
        );
      }
      return null;
    }
  }

  /** Assina o canal sem esperar: com o Redis fora do ar a assinatura fica pendente e se completa quando ele volta. */
  private listen(): void {
    this.redis
      .subscribe(INTEGRATIONS_CHANNEL_NAME, (message) => this.onNotice(message))
      .then(
        (unsubscribe) => {
          if (this.destroyed) unsubscribe();
          else this.unsubscribe = unsubscribe;
        },
        (error: unknown) => {
          if (this.destroyed) return;
          this.logger.error(
            `Falha ao assinar o canal das integrações: ${describe(error)}. ` +
              'Este processo se atualiza só pela recarga periódica.',
          );
        },
      );
  }

  private onNotice(message: string): void {
    if (this.destroyed) return;
    let origin: unknown;
    try {
      origin = (JSON.parse(message) as { origin?: unknown }).origin;
    } catch {
      origin = undefined; // aviso ilegível: recarrega do mesmo jeito (ele só diz "releia o banco")
    }
    if (origin === this.instanceId) return;
    this.reloadInBackground('aviso de outro processo');
  }

  /** Recarga sem ninguém esperando: a falha vai para o log e o retrato anterior continua valendo. */
  private reloadInBackground(trigger: string): void {
    if (this.destroyed) return;
    this.reload().catch((error: unknown) => {
      if (this.destroyed) return;
      this.logger.error(`Falha ao recarregar as chaves das integrações (${trigger}): ${describe(error)}`);
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}
