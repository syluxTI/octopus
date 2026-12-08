/**
 * Fila por chave, em memória: as tarefas da MESMA chave rodam uma de cada vez; chaves diferentes não se esperam.
 * Usado no login para que tentativas paralelas com o mesmo e-mail não ganhem palpites além do limite
 * (a contagem de falhas é "confere e depois grava").
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    // A cauda nunca rejeita (senão a próxima tarefa herdaria o erro da anterior).
    const tail = current.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
