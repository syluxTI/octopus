/** Dublê de EventSource: o teste controla abertura, queda e eventos. */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static reset(): void {
    FakeEventSource.instances = [];
  }
  static last(): FakeEventSource {
    const source = FakeEventSource.instances.at(-1);
    if (!source) throw new Error('nenhuma conexão foi aberta');
    return source;
  }
  /** Para passar em `createSource`. */
  static create = (url: string): EventSource => new FakeEventSource(url) as unknown as EventSource;

  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }

  /** A conexão abriu. */
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  /** A conexão caiu. `fatal` = o navegador desistiu de reconectar (readyState CLOSED). */
  fail(fatal = false): void {
    this.readyState = fatal ? 2 : 0;
    this.onerror?.();
  }

  /** O servidor mandou `event: <name>` com `data` (objeto vira JSON). */
  emit(name: string, data: unknown): void {
    const raw = typeof data === 'string' ? data : JSON.stringify(data);
    for (const listener of this.listeners.get(name) ?? []) listener({ data: raw } as MessageEvent<string>);
  }
}
