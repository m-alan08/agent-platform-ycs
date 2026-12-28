/**
 * How things move (docs/design.md): as on a spring, from where they are, and never in anybody's way.
 * What opens and closes is a CSS transition with the same springs (`--spring` in globals.css).
 */

export interface Spring {
  /** Seconds, about how long it is seen to move. */
  duration: number;
  /** 0 stops without passing the place, 0.15 goes a hair too far. */
  bounce: number;
}
/** For what has a way to go. */
export const CALM: Spring = { duration: 0.35, bounce: 0 };
/** For what answers a press. */
export const SNAP: Spring = { duration: 0.3, bounce: 0.15 };

/**
 * What is left of a way of `x` and how fast it goes, after `t` seconds. Mass 1, stiffness
 * (2π / duration)², damping 4π (1 − bounce) / duration, as in Apple's "Animate with springs".
 */
export function springAt(s: Spring, t: number, x = 1, v = 0): readonly [x: number, v: number] {
  const w = (2 * Math.PI) / s.duration;
  const a = w * (1 - s.bounce);
  const fade = Math.exp(-a * t);
  if (s.bounce <= 0) {
    const b = v + w * x;
    return [(x + b * t) * fade, (v - w * b * t) * fade];
  }
  const q = Math.sqrt(w * w - a * a);
  const b = (v + a * x) / q;
  const [cos, sin] = [Math.cos(q * t), Math.sin(q * t)];
  return [fade * (x * cos + b * sin), fade * (v * cos - (a * b + q * x) * sin)];
}

/** Seconds until nothing more is seen: less than `near` is left, for good. */
export function restOf(s: Spring, near = 0.001, x = 1, v = 0): number {
  let rest = 0;
  for (let t = 0; t <= 1; t += 1 / 120)
    if (Math.abs(springAt(s, t, x, v)[0]) > near) rest = t + 1 / 120;
  return rest;
}

/** The spring for CSS and `Element.animate`: a curve and its time. */
export function curveOf(s: Spring): { easing: string; ms: number } {
  const ms = Math.round(restOf(s) * 1000);
  const steps = 28;
  const points = Array.from({ length: steps + 1 }, (_, i) =>
    i === steps ? 1 : Number((1 - springAt(s, (i / steps) * (ms / 1000))[0]).toFixed(4)),
  );
  return { easing: `linear(${points.join(', ')})`, ms };
}

/** Whether nothing should move: the person asked for less, or does not look. */
export const still = () =>
  typeof window === 'undefined' ||
  document.hidden ||
  matchMedia('(prefers-reduced-motion: reduce)').matches;

const curves = new Map<Spring, ReturnType<typeof curveOf>>();
const curve = (s: Spring) => {
  if (!curves.has(s)) curves.set(s, curveOf(s));
  return curves.get(s)!;
};
const gliding = new WeakMap<Element, Animation>();

export interface Spot {
  left: number;
  top: number;
  width?: number;
  height?: number;
}

/**
 * It is in its new place already and is seen to come from `from`, where it, or what it came out of,
 * was in the window. While it still moves it starts from where it is.
 */
export function glide(
  el: HTMLElement,
  from: Spot,
  { spring = CALM, fade = false } = {},
): Animation | null {
  if (still()) return null;
  gliding.get(el)?.cancel();
  const to = el.getBoundingClientRect();
  if (!to.width || !to.height) return null;
  const [x, y] = [from.left - to.left, from.top - to.top];
  const w = (from.width ?? to.width) / to.width;
  const h = (from.height ?? to.height) / to.height;
  if (Math.abs(x) < 1 && Math.abs(y) < 1 && w === 1 && h === 1 && !fade) return null;
  const { easing, ms } = curve(spring);
  const a = el.animate(
    [
      {
        transform: `translate(${x}px, ${y}px) scale(${w}, ${h})`,
        transformOrigin: '0 0',
        ...(fade ? { opacity: 0 } : {}),
      },
      { transform: 'none', transformOrigin: '0 0', ...(fade ? { opacity: 1 } : {}) },
    ],
    { duration: ms, easing },
  );
  gliding.set(el, a);
  return a;
}

/** Stands where it belongs, whatever moved it. */
export const settle = (el: Element) => gliding.get(el)?.cancel();

/** It goes into `to` and is gone there: the card it came out of. Null: that is not seen any more. */
export function goInto(el: HTMLElement, to: Spot | null) {
  if (still()) return;
  // Asked for halfway, it turns round where it is.
  const { transform, opacity } = getComputedStyle(el);
  gliding.get(el)?.cancel();
  const at = el.getBoundingClientRect();
  const { easing, ms } = curve(CALM);
  const target = to
    ? `translate(${to.left - at.left}px, ${to.top - at.top}px) scale(${(to.width ?? at.width) / at.width}, ${(to.height ?? at.height) / at.height})`
    : 'scale(0.96)';
  const transformOrigin = to ? '0 0' : '50% 50%';
  const a = el.animate(
    [
      { transform, opacity, transformOrigin },
      { transform: target, opacity: 0, transformOrigin },
    ],
    { duration: ms, easing, fill: 'forwards' },
  );
  gliding.set(el, a);
}

let handed: { name: string; frames: Keyframe[]; ms: number; easing: string; at: number } | null =
  null;
/** Another page takes over what still moves here: it goes on there in the middle of the way. */
export function handOver(name: string, el: Element) {
  const a = gliding.get(el);
  const at = a?.currentTime;
  if (typeof at !== 'number' || a!.playState !== 'running') return;
  const { easing, ms } = curve(CALM);
  const frames = (a!.effect as KeyframeEffect).getKeyframes();
  handed = {
    name,
    frames: frames.map((f) => ({
      transform: String(f.transform),
      transformOrigin: String(f.transformOrigin),
    })),
    ...{ easing, ms, at: performance.now() - at },
  };
}
export function takeOver(name: string, el: Element) {
  const h = handed;
  handed = null;
  const past = h ? performance.now() - h.at : 0;
  if (!h || h.name !== name || past >= h.ms || still()) return;
  el.animate(h.frames, { duration: h.ms, easing: h.easing }).currentTime = past;
}

/** The message that was sent last: it leaves the box and lands among the others. */
let flight: { text: string; top: number; at: number; by?: number; begun?: number } | null = null;

export function leaves(text: string, box: Element | null) {
  flight =
    box && !still() ? { text, top: box.getBoundingClientRect().top, at: performance.now() } : null;
}

/**
 * This is that message. When the server's own takes the place of the one that was shown at once, it
 * goes on in the middle of the way.
 */
export function lands(el: HTMLElement, text: string) {
  const f = flight;
  // One that is not shown at once, because it waits, does not fly later.
  if (!f || f.text !== text || performance.now() - f.at > 1500 || still()) return;
  const { easing, ms } = curve(CALM);
  const go = () => {
    f.begun ??= performance.now();
    f.by ??= f.top - el.getBoundingClientRect().top;
    const past = performance.now() - f.begun;
    if (past >= ms) return;
    // From far away it would fly across the whole page: then it only comes.
    const far = Math.abs(f.by) > innerHeight * 0.6;
    el.animate([far ? { opacity: 0 } : { transform: `translateY(${f.by}px)` }, {}], {
      duration: ms,
      easing,
    }).currentTime = past;
  };
  if (f.begun !== undefined) return go();
  // The list scrolls to its end first. Before the next picture is drawn all the same.
  const frame = requestAnimationFrame(go);
  return () => cancelAnimationFrame(frame);
}

const heights = new WeakMap<Element, Animation>();
/** It was `from` pixels high a moment ago. What is below moves along. */
export function resize(el: HTMLElement, from: number) {
  heights.get(el)?.cancel();
  const to = el.offsetHeight;
  if (still() || Math.abs(to - from) < 1) return;
  const { easing, ms } = curve(CALM);
  heights.set(
    el,
    el.animate(
      [
        { height: `${from}px`, overflow: 'clip' },
        { height: `${to}px`, overflow: 'clip' },
      ],
      { duration: ms, easing },
    ),
  );
}

/**
 * Something that is moved along again and again, such as a list that grows while it is read at its
 * end. Each push goes on from the place and the speed of now.
 */
export class Shift {
  private run: Animation | null = null;
  private x = 0;
  private v = 0;
  constructor(
    private readonly el: HTMLElement,
    /** True while it moves. */
    private readonly moves: (on: boolean) => void = () => {},
    private readonly spring: Spring = CALM,
  ) {}

  /** How far it is from its place, in pixels. */
  get left() {
    return this.now()[0];
  }

  private now(): readonly [number, number] {
    const t = this.run?.currentTime;
    return typeof t === 'number' ? springAt(this.spring, t / 1000, this.x, this.v) : [0, 0];
  }

  /** It stands `by` pixels further up than a moment ago. */
  push(by: number) {
    const [x, v] = this.now();
    this.stop();
    if (still()) return;
    this.x = x + by;
    this.v = v;
    const rest = restOf(this.spring, 0.3, this.x, this.v);
    if (rest <= 0) return;
    const steps = Math.max(2, Math.ceil(rest * 60));
    this.run = this.el.animate(
      Array.from({ length: steps + 1 }, (_, i) => ({
        transform: `translateY(${i === steps ? 0 : springAt(this.spring, (i / steps) * rest, this.x, this.v)[0]}px)`,
      })),
      { duration: rest * 1000 },
    );
    this.moves(true);
    const mine = this.run;
    mine.onfinish = () => {
      if (this.run === mine) this.stop();
    };
  }

  stop() {
    if (!this.run) return;
    this.run.onfinish = null;
    this.run.cancel();
    this.run = null;
    this.moves(false);
  }
}
