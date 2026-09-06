type Handler<T = unknown> = (payload: T) => void;

class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  on<T = unknown>(event: string, handler: Handler<T>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as Handler);
    return () => {
      set?.delete(handler as Handler);
    };
  }

  emit<T = unknown>(event: string, payload?: T): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of set) h(payload as T);
  }

  clear(): void {
    this.handlers.clear();
  }
}

export const bus = new EventBus();
