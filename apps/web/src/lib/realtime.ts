import {
  realtimeEventSchema,
  STREAM_WORKSPACE_PARAM,
  type RealtimeEvent,
  type RealtimeEventType,
} from '@octopus/shared';
import { API_PREFIX } from './api';
import { getSelectedWorkspaceId } from './workspace';

/** GET /stream — eventos enviados pelo servidor (contracts/system.ts). */
export const STREAM_PATH = `${API_PREFIX}/stream`;

/**
 * Endereço do fluxo. O EventSource não envia cabeçalhos, então a área escolhida pelo ADMIN vai na consulta
 * (STREAM_WORKSPACE_PARAM); sem área escolhida, o servidor usa a do próprio usuário.
 */
export function streamUrl(workspaceId: string | null): string {
  return workspaceId ? `${STREAM_PATH}?${STREAM_WORKSPACE_PARAM}=${encodeURIComponent(workspaceId)}` : STREAM_PATH;
}

/** Tipos de evento do contrato (cada um chega como `event: <type>`). */
export const REALTIME_EVENT_TYPES = [
  'target.updated',
  'publication.updated',
  'connection.updated',
  'media.updated',
  'metrics.updated',
  'comment.updated',
] as const satisfies readonly RealtimeEventType[];

export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'reconnecting';

type EventOf<K extends RealtimeEventType> = Extract<RealtimeEvent, { type: K }>;
type Handler<K extends RealtimeEventType> = (event: EventOf<K>) => void;
type AnyHandler = (event: RealtimeEvent) => void;

export interface RealtimeClientOptions {
  /** Chamado em cada conexão DEPOIS de uma queda: os eventos perdidos não são reenviados, a tela refaz as consultas. */
  onReconnect?: () => void;
  /** Chamado quando o estado da conexão muda. */
  onStatusChange?: (status: RealtimeStatus) => void;
  /** Cria a conexão (padrão: EventSource do navegador, com cookies). Os testes passam um dublê. */
  createSource?: (url: string) => EventSource;
  /** Espera (ms) antes de cada nova tentativa quando o navegador desistiu de reconectar. */
  backoff?: (attempt: number) => number;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

/** 1s, 2s, 4s... até 30s. */
export const defaultBackoff = (attempt: number): number => Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));

/**
 * Cliente do tempo real: UMA conexão EventSource com `GET /stream`, mensagens validadas pelo schema do
 * contrato e entregues a quem assinou.
 *
 * Reconexão: o EventSource reconecta sozinho em quedas de rede; quando o navegador desiste (resposta de erro
 * do servidor, readyState CLOSED) o cliente abre outra conexão com espera crescente. Toda reabertura depois
 * de uma queda chama `onReconnect`.
 */
export class RealtimeClient {
  private source: EventSource | null = null;
  private readonly handlers = new Map<RealtimeEventType, Set<AnyHandler>>();
  private readonly anyHandlers = new Set<AnyHandler>();
  private everOpened = false;
  private dropped = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private currentStatus: RealtimeStatus = 'idle';
  private currentUrl: string | null = null;

  constructor(private readonly options: RealtimeClientOptions = {}) {}

  get status(): RealtimeStatus {
    return this.currentStatus;
  }

  /** Assina um tipo de evento; devolve a função que cancela. */
  subscribe<K extends RealtimeEventType>(type: K, handler: Handler<K>): () => void {
    const set = this.handlers.get(type) ?? new Set<AnyHandler>();
    set.add(handler as AnyHandler);
    this.handlers.set(type, set);
    return () => {
      set.delete(handler as AnyHandler);
    };
  }

  /** Assina todos os eventos; devolve a função que cancela. */
  subscribeAll(handler: AnyHandler): () => void {
    this.anyHandlers.add(handler);
    return () => {
      this.anyHandlers.delete(handler);
    };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.source?.close();
    this.source = null;
    this.everOpened = false;
    this.dropped = false;
    this.attempt = 0;
    this.setStatus('idle');
  }

  /**
   * A página está saindo de cena (navegação para o login de uma rede, cache de voltar/avançar do navegador):
   * fecha a conexão sem esquecer o estado. Uma página guardada pelo navegador com a conexão aberta continua
   * ocupando uma das poucas conexões por servidor, e depois de algumas idas e voltas as consultas travam.
   * Se a página voltar, `nudge` reabre e, como houve queda, as consultas são refeitas.
   */
  suspend(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.source) return;
    this.source.close();
    this.source = null;
    if (this.everOpened) this.dropped = true;
    this.setStatus(this.everOpened ? 'reconnecting' : 'connecting');
  }

  /** A aba voltou ao primeiro plano ou a rede voltou: se a conexão tinha sido encerrada, abre outra já. */
  nudge(): void {
    if (this.stopped) return;
    if (!this.source || this.source.readyState === CLOSED) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.open();
    }
  }

  /**
   * O ADMIN trocou de área de trabalho: o servidor filtra os eventos pela área informada ao abrir a conexão,
   * então ela é reaberta para a área nova. Sem mudança de área (ou com o cliente parado) não faz nada.
   */
  syncWorkspace(): void {
    if (this.stopped || !this.source) return;
    if (this.currentUrl === streamUrl(getSelectedWorkspaceId())) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.open();
  }

  private setStatus(status: RealtimeStatus): void {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    this.options.onStatusChange?.(status);
  }

  private open(): void {
    if (this.stopped) return;
    // Sem EventSource (navegador muito antigo): o app segue sem tempo real, só com as consultas.
    if (!this.options.createSource && typeof EventSource === 'undefined') return;
    this.source?.close();
    const create = this.options.createSource ?? ((url: string) => new EventSource(url, { withCredentials: true }));
    const url = streamUrl(getSelectedWorkspaceId());
    const source = create(url);
    this.currentUrl = url;
    this.source = source;
    this.setStatus(this.everOpened ? 'reconnecting' : 'connecting');

    source.onopen = () => {
      if (this.source !== source) return;
      this.attempt = 0;
      this.setStatus('open');
      if (this.everOpened && this.dropped) this.options.onReconnect?.();
      this.everOpened = true;
      this.dropped = false;
    };
    source.onerror = () => {
      if (this.source !== source || this.stopped) return;
      // Qualquer queda perde eventos: a próxima abertura refaz as consultas.
      this.dropped = true;
      this.setStatus('reconnecting');
      if (source.readyState === CLOSED) {
        const wait = (this.options.backoff ?? defaultBackoff)(this.attempt);
        this.attempt += 1;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          this.open();
        }, wait);
      }
    };
    for (const type of REALTIME_EVENT_TYPES) {
      source.addEventListener(type, (event) => this.dispatch((event as MessageEvent<string>).data));
    }
  }

  private dispatch(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = realtimeEventSchema.safeParse(json);
    if (!parsed.success) return;
    const event = parsed.data;
    for (const handler of this.handlers.get(event.type) ?? []) handler(event);
    for (const handler of this.anyHandlers) handler(event);
  }
}

export const REALTIME_READY_STATE = { CONNECTING, OPEN, CLOSED } as const;
