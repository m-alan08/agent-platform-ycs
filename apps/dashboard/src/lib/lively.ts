import { still } from './motion';

/**
 * The faces of the AIs answer the person: they make faces, look where the pointer goes and at what is typed, blink,
 * and hop: by themselves now and then, and when pointed at or pressed. One that is asleep does none of it, for nobody would answer. That an AI works
 * is not shown here but by its state (`globals.css`).
 */

/** How far the eyes go, of a face that is 32 wide. */
const FAR = 3;
/** From here on they look as far as they can. */
const REACH = 180;
/** So long after somebody moved or typed they look ahead again. */
const REST = 4000;

/** Where the eyes go for something that is so far from the face. */
export function gazeAt(dx: number, dy: number): { x: number; y: number } {
  const far = Math.hypot(dx, dy);
  if (!far) return { x: 0, y: 0 };
  const by = (Math.min(1, far / REACH) * FAR) / far;
  return { x: dx * by, y: dy * by };
}

/** About where the next letter goes. The page need not be measured for a glance. */
export function caretIn(
  box: { left: number; top: number; width: number },
  text: string,
): { x: number; y: number } {
  const line = text.slice(text.lastIndexOf('\n') + 1);
  return { x: box.left + ((line.length * 8) % Math.max(box.width, 1)), y: box.top + 12 };
}

/** All that answer, and whether they hop by themselves. */
const faces = new Map<SVGSVGElement, boolean>();
/** Until when somebody looks elsewhere. */
const away = new WeakMap<Element, number>();
const awake = (el: SVGSVGElement) => el.dataset.state !== 'asleep';

let typing = false;
/** When somebody last moved or typed. */
let seen = Date.now();
let spot: { x: number; y: number } | null = null;
let frame = 0;
let rest: ReturnType<typeof setTimeout> | undefined;
let caught: ReturnType<typeof setTimeout> | undefined;
let idles: ReturnType<typeof setTimeout> | undefined;

function look() {
  frame = 0;
  // First all are measured, then all are moved.
  const all = [...faces.keys()].map((el) => {
    if (!spot || !awake(el) || still()) return [el, { x: 0, y: 0 }] as const;
    const r = el.getBoundingClientRect();
    return [el, gazeAt(spot.x - r.left - r.width / 2, spot.y - r.top - r.height / 2)] as const;
  });
  for (const [el, { x, y }] of all) {
    if ((away.get(el) ?? 0) > Date.now()) continue;
    el.style.setProperty('--look-x', `${x.toFixed(2)}px`);
    el.style.setProperty('--look-y', `${y.toFixed(2)}px`);
  }
}
function lookAt(to: typeof spot, byTyping = false) {
  spot = to;
  typing = byTyping;
  clearTimeout(rest);
  if (to) seen = Date.now();
  if (to) rest = setTimeout(() => lookAt(null), REST);
  frame ||= requestAnimationFrame(look);
}
const onPointer = (e: PointerEvent) => lookAt({ x: e.clientX, y: e.clientY });
const onLeave = () => lookAt(null);
const onInput = (e: Event) => {
  const box = e.target;
  if (!(box instanceof HTMLTextAreaElement)) return;
  lookAt(caretIn(box.getBoundingClientRect(), box.value), true);
  // They read along.
  for (const el of faces.keys()) if (el.dataset.state === 'awake') feel(el, 'curious', 1400);
  // And one is caught at it when they stop.
  clearTimeout(caught);
  caught = setTimeout(() => {
    const one = pick(
      [...faces.keys()].filter(
        (el) =>
          el.dataset.state === 'awake' &&
          faces.get(el) &&
          // Not one that is busy with something else.
          (el.dataset.mood ?? 'curious') === 'curious',
      ),
    );
    if (one && !still()) whistle(one);
  }, 1500);
};

/**
 * What its brows, eyes and mouth say. Each is drawn once and switched in `globals.css`. `focused` is for
 * an AI at work, `sorry` for a message that did not get through: never for anything else.
 */
export type Mood =
  | 'smile'
  | 'glad'
  | 'wow'
  | 'curious'
  | 'shy'
  | 'wink'
  | 'drowsy'
  | 'whistle'
  | 'sneeze'
  | 'dizzy'
  | 'focused'
  | 'sorry';
const moods = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** Back to its own face, or to that of one at work. */
export function compose(el: SVGSVGElement) {
  clearTimeout(moods.get(el));
  if (el.dataset.state === 'working') el.dataset.mood = 'focused';
  else delete el.dataset.mood;
}
/** It makes this face for a while. */
export function feel(el: SVGSVGElement, mood: Mood, ms: number) {
  if (!awake(el) || still()) return;
  clearTimeout(moods.get(el));
  el.dataset.mood = mood;
  moods.set(
    el,
    setTimeout(() => compose(el), ms),
  );
}

function blink(el: SVGSVGElement) {
  for (const eye of el.querySelectorAll('.face-eye'))
    eye.animate({ transform: ['scaleY(1)', 'scaleY(0.1)', 'scaleY(1)'] }, 170);
}
/** What passes over a face with nothing to do. The longer nobody is there, the drowsier. */
export const passing = (chance: number, quiet: boolean): Mood =>
  quiet && chance < 0.5
    ? 'drowsy'
    : (['smile', 'curious', 'shy', 'wink', 'wow'] as const)[Math.floor(chance * 5)]!;

const pick = <T>(all: T[]): T | undefined => all[Math.floor(Math.random() * all.length)];
const beside = (el: Element) =>
  [el.previousElementSibling, el.nextElementSibling].filter(
    (x): x is SVGSVGElement => x instanceof SVGSVGElement && awake(x),
  );
/** It looks aside, whatever the others look at. */
function aside(el: SVGSVGElement, x: number, y: number, ms: number) {
  away.set(el, Date.now() + ms);
  el.style.setProperty('--look-x', `${x}px`);
  el.style.setProperty('--look-y', `${y}px`);
  setTimeout(() => (frame ||= requestAnimationFrame(look)), ms + 20);
}
/** Moves what stands beside the face: a bubble, a note, drops. */
const prop = (el: Element, name: string, keys: PropertyIndexedKeyframes, ms: number, delay = 0) =>
  el.querySelectorAll(`[data-prop=${name}]`).forEach((p, i) =>
    p.animate(keys, {
      duration: ms,
      delay: delay + i * (name === 'z' ? 380 : 0),
      easing: 'ease-out',
    }),
  );

/** Asleep: a bubble that grows and bursts, a z for each breath, and it drools. */
function snore(el: SVGSVGElement) {
  const breath = { transform: ['none', 'scale(1.03, 0.97)', 'scale(0.98, 1.03)', 'none'] };
  el.animate(breath, { duration: 2400, easing: 'ease-in-out' });
  prop(
    el,
    'bubble',
    {
      opacity: [0, 0.9, 0.9, 0.9, 0],
      transform: ['scale(0.1)', 'scale(0.6)', 'scale(0.5)', 'scale(1.1)', 'scale(1.5)'],
      offset: [0, 0.35, 0.5, 0.95, 1],
    },
    2300,
  );
  prop(
    el,
    'z',
    { opacity: [0, 1, 0], transform: ['translate(-3px, 4px)', 'none', 'translate(3px, -5px)'] },
    1400,
    300,
  );
  prop(el, 'drool', { transform: ['none', 'scaleY(1.7)', 'scaleY(1.7)', 'none'] }, 2300);
}
/** Ah, ah, and the others jump. */
function sneeze(el: SVGSVGElement) {
  feel(el, 'sneeze', 1500);
  el.animate(
    {
      transform: [
        'none',
        'rotate(-7deg) translateY(-6%)',
        'rotate(-4deg)',
        'rotate(-12deg) translateY(-10%)',
        'rotate(12deg) translateY(8%)',
        'none',
      ],
      offset: [0, 0.25, 0.4, 0.68, 0.76, 1],
    },
    { duration: 1300, easing: 'ease-in-out' },
  );
  el.querySelectorAll('[data-prop=drop]').forEach((p, i) =>
    p.animate(
      {
        opacity: [0, 1, 0],
        transform: ['none', '', `translate(${(i - 1) * 9 + 4}px, 11px)`].filter(Boolean),
      },
      { duration: 450, delay: 950, easing: 'ease-out' },
    ),
  );
  setTimeout(() => {
    for (const other of beside(el)) {
      feel(other, 'wow', 900);
      hop(other, { own: true });
    }
  }, 960);
}
/** It is catching. */
function yawn(el: SVGSVGElement) {
  feel(el, 'drowsy', 1700);
  el.querySelector('.mouth-drowsy')?.animate(
    { transform: ['none', 'scale(1.3, 2)', 'scale(1.3, 2)', 'none'] },
    { duration: 1500, easing: 'ease-in-out' },
  );
  setTimeout(() => beside(el).forEach((o) => !o.dataset.mood && feel(o, 'drowsy', 1200)), 1300);
}
/** Not me. I was looking at the ceiling all the time. */
function whistle(el: SVGSVGElement) {
  feel(el, 'whistle', 1800);
  aside(el, 2.6, -2.2, 1800);
  prop(
    el,
    'note',
    {
      opacity: [0, 1, 1, 0],
      transform: ['translate(-3px, 3px)', 'none', 'translate(3px, -5px)', 'translate(1px, -10px)'],
    },
    1500,
    200,
  );
}
/** Two look at each other and find something funny. */
function giggle(el: SVGSVGElement) {
  const other = pick(beside(el));
  if (!other) return feel(el, 'wink', 1000);
  const side = el.nextElementSibling === other ? 1 : -1;
  aside(el, 3 * side, 0, 1900);
  aside(other, -3 * side, 0, 1900);
  feel(el, 'smile', 1900);
  setTimeout(() => {
    feel(other, 'glad', 1300);
    hop(other, { own: true });
  }, 600);
}
/** Pressed again and again. */
function dizzy(el: SVGSVGElement) {
  feel(el, 'dizzy', 2200);
  el.animate(
    {
      transform: ['none', 'rotate(9deg)', 'rotate(-9deg)', 'rotate(6deg)', 'rotate(-4deg)', 'none'],
    },
    { duration: 2000, easing: 'ease-in-out' },
  );
  for (const eye of el.querySelectorAll('.cross-eye'))
    eye.animate({ rotate: ['0deg', '540deg'] }, { duration: 2200, easing: 'ease-out' });
}

/** Now and then one of them, never all at once. Nothing big while somebody types. */
function stirSoon() {
  idles = setTimeout(
    () => {
      stirSoon();
      if (document.hidden || still()) return;
      const sleeper = pick([...faces.keys()].filter((el) => !awake(el) && faces.get(el)));
      if (sleeper && Math.random() < 0.6) snore(sleeper);
      const one = pick([...faces.keys()].filter(awake));
      if (!one) return;
      const quiet = Date.now() - seen > 30_000;
      if (!faces.get(one) || typing || one.dataset.mood) return blink(one);
      const what = Math.random();
      if (what < 0.3) {
        feel(one, 'smile', 900);
        hop(one, { own: true });
      } else if (what < 0.55) feel(one, passing(Math.random(), quiet), 1600);
      else if (what < 0.8)
        // While somebody moves they look there, not at each other.
        pick(spot || quiet ? [yawn, sneeze] : [giggle, whistle, sneeze, yawn])!(one);
      else blink(one);
    },
    1200 + Math.random() * 1800,
  );
}

const HOP = 'hop';
/**
 * It is glad: somebody pressed it, it was sent something, it has answered, it is there again. Its `own`
 * hop, for nothing, is a small one.
 */
export function hop(el: Element, { own = false, after = 0 } = {}) {
  // One at a time.
  if (still() || el.getAnimations().some((a) => a.id.startsWith(HOP))) return;
  const up = own ? 16 : 28;
  el.animate(
    {
      transform: [
        'none',
        'translateY(4%) scale(1.08, 0.9)',
        `translateY(-${up}%) scale(0.95, 1.06)`,
        'translateY(3%) scale(1.05, 0.94)',
        'none',
      ],
    },
    { id: own ? `${HOP}-own` : HOP, duration: 450, delay: after, easing: 'ease-out' },
  );
}
/** Pressed while it sleeps, it turns over and sleeps on. */
function stir(el: Element) {
  if (still()) return;
  const turned = ['none', 'rotate(-5deg)', 'rotate(4deg)', 'none'];
  el.animate({ transform: turned }, { duration: 400, easing: 'ease-in-out' });
}

/** From now on this face answers. `hops`: by itself as well. */
export function enliven(el: SVGSVGElement, hops: boolean): () => void {
  let presses: number[] = [];
  const press = () => {
    if (!awake(el)) return stir(el);
    const now = Date.now();
    presses = [...presses.filter((t) => now - t < 1800), now];
    if (presses.length >= 4) {
      presses = [];
      return dizzy(el);
    }
    if (el.dataset.mood === 'dizzy') return;
    feel(el, 'wow', 700);
    hop(el);
  };
  const point = () => {
    if (!awake(el) || el.dataset.mood === 'dizzy') return;
    feel(el, 'glad', 1300);
    hop(el);
  };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerenter', point);
  if (!faces.size) {
    addEventListener('pointermove', onPointer, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    addEventListener('input', onInput);
    stirSoon();
  }
  faces.set(el, hops);
  return () => {
    el.removeEventListener('pointerdown', press);
    el.removeEventListener('pointerenter', point);
    faces.delete(el);
    if (faces.size) return;
    removeEventListener('pointermove', onPointer);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    removeEventListener('input', onInput);
    clearTimeout(idles);
    clearTimeout(caught);
    clearTimeout(rest);
    cancelAnimationFrame(frame);
    frame = 0;
    spot = null;
  };
}
