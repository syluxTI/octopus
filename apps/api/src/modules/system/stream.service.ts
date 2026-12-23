import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { RealtimeEvent } from '@octopus/shared';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';

/** Intervalo do comentário de ping (mantém a conexão viva em proxies e detecta clientes que sumiram). */
export const STREAM_PING_INTERVAL_MS = 25_000;
/**
 * De quanto em quanto tempo as sessões com fluxo aberto são conferidas no banco. É o que encerra o fluxo depois de
 * logout, bloqueio do usuário ou mudança de área — em qualquer instância da API, não só na que atendeu a ação.
 */
export const STREAM_SESSION_CHECK_INTERVAL_MS = 15_000;
/**
 * Teto de fluxos abertos por usuário NESTE processo. O front mantém um por aba; sem teto, um usuário autenticado
 * abrindo conexões em laço esgotaria descritores e memória do processo, para todas as áreas.
 */
export const STREAM_MAX_CONNECTIONS_PER_USER = 12;
/** Tempo que o navegador espera antes de reconectar (campo `retry` do SSE). */
const STREAM_RETRY_MS = 5_000;
/** Cliente lento demais (sem ler o que foi enviado): a conexão é encerrada e ele reconecta. */
const MAX_PENDING_BYTES = 1024 * 1024;
/** Maior espera aceita por setTimeout (~24,8 dias). */
const MAX_TIMER_MS = 2 ** 31 - 1;

interface StreamConnection {
  workspaceId: string;
  userId: string;
  sessionId: string;
  close(): void;
}

/** Formata um evento no protocolo SSE: `event: <type>` + `data: <JSON>`. */
export function formatSseEvent(event: RealtimeEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Conexões SSE do GET /stream. Cada conexão recebe SÓ os eventos da área de trabalho efetiva da requisição
 * que a abriu. Ao desconectar (ou no encerramento da aplicação) o ouvinte do barramento e os temporizadores
 * são liberados. A conexão também é encerrada quando a sessão chega ao limite absoluto e, em até
 * STREAM_SESSION_CHECK_INTERVAL_MS, quando a sessão deixa de valer (ver `closeDeadSessions`).
 *
 * Cada usuário tem no máximo `maxConnectionsPerUser` fluxos abertos: ao passar disso, o MAIS ANTIGO dele é
 * encerrado (a aba antiga reconecta sozinha, com espera crescente) em vez de a conexão nova ser recusada.
 */
@Injectable()
export class StreamService implements OnModuleDestroy {
  private readonly logger = new Logger(StreamService.name);
  private readonly connections = new Set<StreamConnection>();
  /** As mesmas conexões, por usuário e em ordem de abertura (o Set preserva a ordem de inserção). */
  private readonly byUser = new Map<string, Set<StreamConnection>>();
  /** Os testes encurtam. */
  maxConnectionsPerUser = STREAM_MAX_CONNECTIONS_PER_USER;
  /** Os testes encurtam. */
  pingIntervalMs = STREAM_PING_INTERVAL_MS;
  /** Os testes encurtam. */
  sessionCheckIntervalMs = STREAM_SESSION_CHECK_INTERVAL_MS;
  private sessionCheck: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(
    private readonly bus: RealtimeBus,
    private readonly prisma: PrismaService,
  ) {}

  /** Conexões abertas neste processo. */
  get connectionCount(): number {
    return this.connections.size;
  }

  /** Usuários com fluxo aberto neste processo. */
  get userCount(): number {
    return this.byUser.size;
  }

  /** Transforma a resposta em um fluxo SSE filtrado pela área de trabalho de `auth`. */
  open(request: Request, response: Response, auth: AuthContext): void {
    const workspaceId = auth.workspace.id;

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no'); // nginx e similares: não acumular a resposta
    response.flushHeaders();
    request.socket.setTimeout(0);
    request.socket.setNoDelay(true);
    // Abre o fluxo já com conteúdo (proxies liberam os cabeçalhos na hora) e avisa o tempo de reconexão.
    response.write(`retry: ${STREAM_RETRY_MS}\n\n: conectado\n\n`);

    let closed = false;
    const write = (chunk: string): void => {
      if (closed) return;
      if (response.writableLength > MAX_PENDING_BYTES) {
        this.logger.warn('Conexão de tempo real lenta demais: encerrada (o navegador reconecta).');
        connection.close();
        return;
      }
      response.write(chunk);
    };

    const unsubscribe = this.bus.subscribe((event) => {
      if (event.workspaceId === workspaceId) write(formatSseEvent(event));
    });
    const ping = setInterval(() => write(': ping\n\n'), this.pingIntervalMs);
    ping.unref();
    const untilExpiry = auth.session.expiresAt.getTime() - Date.now();
    const expiry = setTimeout(() => connection.close(), Math.min(Math.max(untilExpiry, 0), MAX_TIMER_MS));
    expiry.unref();

    const connection: StreamConnection = {
      workspaceId,
      userId: auth.user.id,
      sessionId: auth.session.id,
      close: () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(ping);
        clearTimeout(expiry);
        this.unregister(connection);
        this.syncSessionCheck();
        if (!response.writableEnded) response.end();
      },
    };
    this.register(connection);
    this.syncSessionCheck();

    const onGone = (): void => connection.close();
    request.on('close', onGone);
    response.on('close', onGone);
    response.on('error', onGone);
  }

  /** Põe a conexão no registro e, se o usuário passou do teto, encerra as mais antigas dele. */
  private register(connection: StreamConnection): void {
    this.connections.add(connection);
    let mine = this.byUser.get(connection.userId);
    if (!mine) {
      mine = new Set();
      this.byUser.set(connection.userId, mine);
    }
    mine.add(connection);
    const excess = mine.size - Math.max(1, this.maxConnectionsPerUser);
    if (excess <= 0) return;
    // Cópia: `close()` tira a conexão do conjunto que está sendo percorrido.
    for (const oldest of [...mine].slice(0, excess)) oldest.close();
  }

  /** Tira a conexão do registro (e o usuário, quando não sobra nenhuma dele). */
  private unregister(connection: StreamConnection): void {
    this.connections.delete(connection);
    const mine = this.byUser.get(connection.userId);
    if (!mine) return;
    mine.delete(connection);
    if (mine.size === 0) this.byUser.delete(connection.userId);
  }

  /** Encerra os fluxos de uma sessão (logout, sessão revogada). Devolve quantos foram encerrados. */
  closeSession(sessionId: string): number {
    return this.closeWhere((connection) => connection.sessionId === sessionId);
  }

  /** Encerra os fluxos de um usuário (bloqueio, troca de perfil ou de área de trabalho). */
  closeUser(userId: string): number {
    return this.closeWhere((connection) => connection.userId === userId);
  }

  /**
   * Confere no banco as sessões com fluxo aberto e encerra os fluxos das que não valem mais: sessão revogada
   * (logout, senha trocada, área desativada) ou vencida, usuário que deixou de estar ativo, e usuário que não é
   * ADMIN com fluxo de uma área que não é mais a dele. Banco fora do ar: não encerra nada (tenta na próxima).
   */
  async closeDeadSessions(now: Date = new Date()): Promise<number> {
    if (this.checking || this.connections.size === 0) return 0;
    this.checking = true;
    try {
      const sessionIds = [...new Set([...this.connections].map((connection) => connection.sessionId))];
      const rows = await this.prisma.session.findMany({
        where: {
          id: { in: sessionIds },
          revokedAt: null,
          expiresAt: { gt: now },
          user: { status: 'ACTIVE' },
        },
        select: { id: true, user: { select: { role: true, workspaceId: true } } },
      });
      const alive = new Map(rows.map((row) => [row.id, row.user]));
      return this.closeWhere((connection) => {
        const user = alive.get(connection.sessionId);
        if (!user) return true;
        return user.role !== 'ADMIN' && user.workspaceId !== connection.workspaceId;
      });
    } catch (error) {
      this.logger.warn(`Não foi possível conferir as sessões do tempo real: ${(error as Error).message}`);
      return 0;
    } finally {
      this.checking = false;
    }
  }

  /** Liga a conferência periódica enquanto houver fluxo aberto e desliga quando não houver. */
  private syncSessionCheck(): void {
    if (this.connections.size === 0) {
      if (this.sessionCheck) clearInterval(this.sessionCheck);
      this.sessionCheck = null;
      return;
    }
    if (this.sessionCheck) return;
    this.sessionCheck = setInterval(() => void this.closeDeadSessions(), this.sessionCheckIntervalMs);
    this.sessionCheck.unref();
  }

  /** No encerramento, os fluxos abertos impediriam o servidor HTTP de fechar. */
  onModuleDestroy(): void {
    this.closeWhere(() => true);
  }

  private closeWhere(predicate: (connection: StreamConnection) => boolean): number {
    let count = 0;
    for (const connection of [...this.connections]) {
      if (!predicate(connection)) continue;
      connection.close();
      count += 1;
    }
    return count;
  }
}
