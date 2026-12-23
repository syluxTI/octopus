import { Injectable, Logger } from '@nestjs/common';
import { type RealtimeEvent, realtimeEventSchema } from '@octopus/shared';
import { REALTIME_CHANNEL_NAME } from '../redis/redis.keys.js';
import { RedisService } from '../redis/redis.service.js';

export type RealtimeListener = (event: RealtimeEvent) => void;

/**
 * Avisos em tempo real entre processos, pelo canal Redis `${REDIS_PREFIX}:realtime`.
 *
 * O worker (ou a própria API) publica; cada processo que atende HTTP mantém UMA assinatura Redis e repassa os
 * eventos aos ouvintes locais (as conexões SSE do GET /stream). A assinatura só é aberta no primeiro
 * `subscribe`, então processos que só publicam (papel `worker`) não assinam nada.
 *
 * É "melhor esforço": eventos não são guardados nem reenviados (ao reconectar, a tela refaz as consultas), e
 * `publish` nunca lança — um aviso perdido não pode derrubar o trabalho que o originou.
 */
@Injectable()
export class RealtimeBus {
  private readonly logger = new Logger(RealtimeBus.name);
  private readonly listeners = new Set<RealtimeListener>();
  private subscription: Promise<void> | undefined;

  constructor(private readonly redis: RedisService) {}

  /**
   * Valida o evento e o publica para todos os processos. Devolve `true` se o Redis aceitou; `false` (com o
   * motivo no log) se o evento é inválido ou o Redis está indisponível.
   */
  async publish(event: RealtimeEvent): Promise<boolean> {
    const parsed = realtimeEventSchema.safeParse(event);
    if (!parsed.success) {
      const issues = parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || '(raiz)'}: ${issue.message}`,
      );
      this.logger.error(`Evento de tempo real inválido, não publicado: ${issues.join('; ')}`);
      return false;
    }
    try {
      await this.redis.publish(REALTIME_CHANNEL_NAME, JSON.stringify(parsed.data));
      return true;
    } catch (error) {
      this.logger.warn(`Evento ${parsed.data.type} não publicado (Redis indisponível): ${describe(error)}`);
      return false;
    }
  }

  /** Registra um ouvinte local e devolve a função que o cancela. Abre a assinatura Redis na primeira chamada. */
  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    void this.ensureSubscription();
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Resolve quando a assinatura Redis deste processo está ativa (os testes esperam por isto antes de publicar). */
  async whenSubscribed(): Promise<void> {
    await this.ensureSubscription();
  }

  /** Ouvintes locais registrados (diagnóstico e testes). */
  get listenerCount(): number {
    return this.listeners.size;
  }

  private ensureSubscription(): Promise<void> {
    // Não se espera por ela em `subscribe`: com o Redis fora do ar a assinatura fica pendente e se completa
    // sozinha quando ele volta.
    this.subscription ??= this.redis
      .subscribe(REALTIME_CHANNEL_NAME, (message) => this.dispatch(message))
      .then(
        () => undefined,
        (error: unknown) => {
          this.subscription = undefined; // uma próxima chamada tenta de novo
          this.logger.error(`Falha ao assinar o canal de tempo real: ${describe(error)}`);
        },
      );
    return this.subscription;
  }

  private dispatch(message: string): void {
    let event: RealtimeEvent;
    try {
      event = realtimeEventSchema.parse(JSON.parse(message));
    } catch {
      this.logger.warn('Mensagem inválida recebida no canal de tempo real: ignorada.');
      return;
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        this.logger.error(`Ouvinte de tempo real lançou erro: ${describe(error)}`);
      }
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
