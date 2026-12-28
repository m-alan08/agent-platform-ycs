import type { StreamEventType } from '@ycs/protocol';

/**
 * Every change the backend announces on the stream, except the greeting. EventSource only delivers
 * named events that are subscribed to by name, so one missing here is one the dashboard never
 * notices. Written as a record so that a new event type fails the typecheck until it is added.
 * Not "chat.live" and "chat.parts": they come many times a second and must not make every page fetch
 * everything again. The open chat listens to them itself, and so do channels to "channel.updated".
 */
const EVENTS: Record<
  Exclude<StreamEventType, 'hello' | 'chat.live' | 'chat.parts' | 'channel.updated'>,
  true
> = {
  'agent.registered': true,
  'session.updated': true,
  'activity.recorded': true,
  'message.created': true,
  'message.updated': true,
  'task.created': true,
  'task.updated': true,
  'handoff.created': true,
  'review.created': true,
  'review.updated': true,
  'evidence.recorded': true,
  'decision.recorded': true,
  'project.created': true,
  'run.updated': true,
  'objective.updated': true,
};
export const LIVE_EVENTS = Object.keys(EVENTS) as Array<keyof typeof EVENTS>;

/**
 * Collapses a burst of calls into one, at most `ms` after the first. Unlike a debounce it does not
 * start over on each call, so an uninterrupted stream of events still gets through.
 */
export function coalesce(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    call() {
      timer ??= setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * Asks at most once every `ms`, one request at a time, and not at all while nobody looks. What
 * happens in between is one more request afterwards, so the last change is never missed.
 */
export function pace(ask: () => Promise<unknown>, ms: number) {
  let on = true;
  let wanted = false;
  let busy = false;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const next = () => {
    if (!wanted || !on || busy || timer) return;
    const wait = Math.min(ms, last + ms - Date.now()); // the clock can be set back
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null;
        next();
      }, wait);
      return;
    }
    wanted = false;
    busy = true;
    last = Date.now();
    void ask().finally(() => {
      busy = false;
      next();
    });
  };
  return {
    want() {
      wanted = true;
      next();
    },
    turn(to: boolean) {
      on = to;
      next();
    },
  };
}

/**
 * Decides whether an answer may still be shown. A refetch does not discard the request before it:
 * on a slow connection that would throw every answer away while changes keep arriving. An answer
 * counts if it is for what is displayed now and nothing newer has already been shown.
 */
export function createGate() {
  let current: string | null = null;
  let issued = 0;
  let shown = 0;
  return {
    /** Registers a request; the result says, once, whether its answer may be shown. */
    start(key: string) {
      current = key;
      const id = ++issued;
      return () => {
        if (current !== key || id <= shown) return false;
        shown = id;
        return true;
      };
    },
    close() {
      current = null;
    },
  };
}
