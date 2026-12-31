import type { StreamEvent, StreamEventType } from '@ycs/protocol';

type Listener = (e: StreamEvent) => void;

/** In-process fan-out for SSE with a small replay buffer for Last-Event-ID reconnects. */
export class EventBus {
  private seq = 0;
  private buffer: StreamEvent[] = [];
  private listeners = new Set<Listener>();
  constructor(private readonly max = 1000) {}

  emit(type: StreamEventType, projectId: string | null, entityId: string | null, data?: unknown) {
    const e: StreamEvent = {
      seq: ++this.seq,
      type,
      projectId,
      entityId,
      at: new Date().toISOString(),
      ...(data === undefined ? {} : { data }),
    };
    // Live text is worth nothing later, and would push real changes out of the replay.
    if (type !== 'chat.live' && type !== 'chat.parts') this.buffer.push(e);
    if (this.buffer.length > this.max) this.buffer.shift();
    // The caller is somebody's request: one reader's failure must not fail it, or the others.
    for (const l of this.listeners) {
      try {
        l(e);
      } catch (err) {
        console.error('[backend] an event listener failed', err);
      }
    }
  }

  /** Events after `seq`. A number this process never handed out is from before a restart: all. */
  since(seq: number): StreamEvent[] {
    if (seq > this.seq) return [...this.buffer];
    return this.buffer.filter((e) => e.seq > seq);
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  get size() {
    return this.listeners.size;
  }
}
