import { type Picture, type World, painter } from './worlds';

/**
 * The front page as one take, led by the scroll bar: the scenes are in the page as plain text, and this
 * puts the canvas behind them and moves both. Each scene says where the three dots are (`data-dot`).
 */

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => {
  const x = clamp(t);
  // Its speed too begins and ends at nothing, and in the middle it does not rush.
  return x * x * x * (x * (6 * x - 15) + 10);
};

/** Scenes: 0 the start, 1 worlds apart, 2 in one chat, 3 in one file, 4 the bubble. */
export const LAST = 4;
/** How far it is from scene `k` to the next, 0 to 1. Around each scene it rests. */
export const between = (p: number, k: number, late = 0) => ease((p - k - 0.13 - late) / 0.68);
/** How much of the words of scene `k` is seen. They have gone before the next ones come. */
export const shown = (p: number, k: number) =>
  Math.min(
    k === 0 ? 1 : clamp((p - k + 0.42) / 0.24),
    k === LAST ? 1 : clamp((k + 0.42 - p) / 0.24),
  );

/** Who speaks when in scene 2: the dot, and how far the page has gone. `landing.tsx` shows the words then. */
export const SPEAKS = [
  { i: 1, at: 1.84 },
  { i: 0, at: 1.94 },
  { i: 2, at: 2.04 },
] as const;

/** For how long it goes on by itself after somebody moved: less than five seconds (WCAG 2.2.2). */
const AWAKE_MS = 4500;

export function play(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
  bar: HTMLElement,
): (() => void) | null {
  const paint = painter(canvas);
  if (!paint) return null;
  const scenes = [...stage.querySelectorAll<HTMLElement>('[data-scene]')];
  const lines = [...stage.querySelectorAll<HTMLElement>('[data-from]')];
  let [W, H] = [0, 0];
  /** Per scene, the places of its dots in the window. */
  let places: World[][] = [];
  let bubble = { x: 0, y: 0, a: 0 };

  /** Where an element is in the window when its scene is there, whatever moves it now. */
  const spot = (el: HTMLElement): World => {
    let [x, y] = [el.offsetWidth / 2, el.offsetHeight / 2];
    for (let e: HTMLElement | null = el; e && !e.hasAttribute('data-scene');)
      [x, y, e] = [x + e.offsetLeft, y + e.offsetTop, e.offsetParent as HTMLElement | null];
    return { x, y, r: el.offsetWidth / 2, flat: 1 };
  };
  const measure = () => {
    [W, H] = [canvas.clientWidth, canvas.clientHeight];
    paint.resize(W, H);
    const least = Math.min(W, H);
    const high = W < H;
    places = scenes.map((s) =>
      [...s.querySelectorAll<HTMLElement>('[data-dot]')]
        .sort((a, b) => Number(a.dataset.dot) - Number(b.dataset.dot))
        .map(spot),
    );
    places[0] = places[0]!.map((w) => ({ ...w, flat: 0 }));
    // Apart, and too big for the window: one is never seen in full.
    places[1] = high
      ? [
          { x: W * 0.06, y: H * 0.25, r: least * 0.27, flat: 0 },
          { x: W * 0.98, y: H * 0.3, r: least * 0.2, flat: 0 },
          { x: W * 0.8, y: H * 0.94, r: least * 0.46, flat: 0 },
        ]
      : [
          { x: W * 0.34, y: H * 0.02, r: least * 0.24, flat: 0 },
          { x: W * 0.8, y: H * 0.2, r: least * 0.1, flat: 0 },
          { x: W * 0.9, y: H * 0.96, r: least * 0.4, flat: 0 },
        ];
    const b = spot(stage.querySelector<HTMLElement>('[data-bubble]')!);
    bubble = { x: b.x, y: b.y, a: b.r };
    // As they lie in the icon.
    places[4] = [-1, 0, 1].map((i) => ({
      x: b.x + (i * 128 * b.r) / 272,
      y: b.y,
      r: (48 * b.r) / 272,
      flat: 1,
    }));
  };

  /** How far one scrolls from the first scene to the last. Not from `innerHeight`: a phone's bar changes it. */
  const way = () => Math.max(1, stage.offsetHeight - H);
  const goal = () => clamp(-stage.getBoundingClientRect().top / way()) * LAST;
  let p = 0;
  let speed = 0;
  let light: [number, number] = [-0.65, -0.6];
  let aim: [number, number] = [-0.65, -0.6];
  let turn = 0;
  let time = 0;
  let began = 0;
  let before = 0;
  let awake = 0;
  let frame = 0;
  /** The ends of the drops: they come after their dots. */
  let ends: [number, number][] = [];

  const picture = (now: number): Picture => {
    const k = Math.min(LAST - 1, Math.floor(p));
    // The first second: they are flat as in the page, and get their faces.
    const cut = ease((now - began - 150) / 1400);
    const alive = clamp((awake - now) / 900);
    const worlds = [0, 1, 2].map((i) => {
      const a = places[k]![i]!;
      const b = places[k + 1]![i]!;
      const t = between(p, k, i * 0.045);
      // On their way they swing, each to its side.
      const bow = Math.sin(Math.PI * t) * Math.min(W, H) * 0.07 * (i - 1 || 0.5);
      const w = {
        x: mix(a.x, b.x, t) + bow,
        y: mix(a.y, b.y, t) - Math.abs(bow) * 0.6,
        r: mix(a.r, b.r, t),
        flat: mix(a.flat, b.flat, clamp(t * 1.4 - 0.4)),
      };
      if (p < 1) {
        w.flat = Math.max(w.flat, 1 - cut);
      }
      // Somebody is typing: at the start, and at the end in the bubble.
      const hop = Math.max(0, Math.sin(time * 3.4 - i * 0.75)) ** 3 * alive;
      w.y -= hop * w.r * (0.2 * clamp(1 - p * 3) + 0.4 * clamp((p - 3.88) * 9));
      // Who speaks swells for a moment.
      const mine = SPEAKS.find((s) => s.i === i)!.at;
      w.r *= 1 + 0.22 * Math.sin(Math.PI * clamp((p - mine + 0.03) / 0.09));
      return w;
    });
    // From inside the bubble to all of it, evenly for the eye: each moment by the same part.
    const out = between(p, LAST - 1);
    const far = Math.hypot(W, H) * 3;
    return {
      worlds,
      light,
      turn,
      bubble:
        k === LAST - 1 && out > 0
          ? {
              x: mix(W / 2, bubble.x, out),
              y: mix(H / 2, bubble.y, out),
              a: bubble.a * (far / bubble.a) ** (1 - out),
            }
          : null,
    };
  };

  const step = (now: number) => {
    // A frame can carry a time from just before it was asked for.
    const dt = clamp((now - before) / 1000, 0, 0.05);
    before = now;
    const to = goal();
    // A spring without a bounce: where a wheel jumps, its speed still changes evenly.
    const [away, damp] = [p - to, Math.exp(-dt * 12)];
    const pull = speed + 12 * away;
    p = to + (away + pull * dt) * damp;
    speed = (speed - 12 * pull * dt) * damp;
    if (Math.abs(p - to) < 0.0004 && Math.abs(speed) < 0.002) [p, speed] = [to, 0];
    const soft = 1 - Math.exp(-dt * 5);
    light = [mix(light[0], aim[0], soft), mix(light[1], aim[1], soft)];
    const alive = clamp((awake - now) / 900);
    time += dt * alive;
    turn += dt * 0.22 * alive;
    const shot = picture(now);
    let drawn = false;
    ends = shot.worlds.map((w, i) => {
      const [x, y] = ends[i] ?? [w.x, w.y];
      const late = Math.exp(-dt * 13);
      return [mix(w.x, x, late), mix(w.y, y, late)];
    });
    shot.worlds.forEach((w, i) => {
      const [x, y] = [ends[i]![0] - w.x, ends[i]![1] - w.y];
      const long = Math.hypot(x, y);
      const fit = Math.min(1, (w.r * 2.2) / (long || 1)) * clamp((w.flat - 0.7) * 4);
      w.tail = [x * fit, y * fit];
      if (long > 0.5) drawn = true;
    });
    paint.draw(shot);
    scenes.forEach((s, k) => {
      const v = shown(p, k);
      s.style.opacity = String(v);
      // The letters widen as they come and narrow as they go, one after the other.
      s.style.setProperty('--in', (k === 0 ? 1 : clamp((p - k + 0.46) / 0.42)).toFixed(3));
      s.style.setProperty('--out', (k === LAST ? 0 : clamp((p - k - 0.12) / 0.36)).toFixed(3));
      // Only unseen, not gone: a screen reader and the Tab key still find it.
      s.style.pointerEvents = v > 0.5 ? '' : 'none';
      // While the dots are at their places nothing moves away from them.
      const far = Math.max(0, Math.abs(k - p) - 0.13);
      const off = Math.sign(k - p) * far * far * 2;
      s.style.transform = `translate3d(0, ${(off * 18).toFixed(3)}vh, 0)`;
    });
    for (const l of lines) l.toggleAttribute('data-on', p >= Number(l.dataset.from));
    // From here on there is only black and white behind the name and the sign-in, and they turn with it.
    bar.toggleAttribute('data-turns', p > LAST - 1);
    // About when the edge of the bubble comes up over the lower edge of the window.
    stage.toggleAttribute('data-white', p > LAST - 0.45);
    frame = p !== to || drawn || alive > 0 || now - began < 1700 ? requestAnimationFrame(step) : 0;
  };
  const wake = () => {
    awake = performance.now() + AWAKE_MS;
    if (frame || document.hidden) return;
    before = performance.now();
    frame = requestAnimationFrame(step);
  };
  const point = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    aim = [((e.clientX / innerWidth) * 2 - 1) * 1.1, ((e.clientY / innerHeight) * 2 - 1) * 1.1];
    wake();
  };
  /** With large letters in a small window the words need more than one: then they stand below each other. */
  const fits = () => scenes.every((s) => s.scrollHeight <= s.clientHeight + 1);
  const fit = new ResizeObserver(() => {
    measure();
    if (fits()) wake();
    else end();
  });
  // Without a picture there is only the text, as before.
  const lost = (e: Event) => {
    e.preventDefault();
    end();
  };
  /** A key can lead to a button whose scene is not there. */
  const focus = (e: FocusEvent) => {
    const k = scenes.findIndex((s) => s.contains(e.target as Node));
    if (k < 0 || shown(p, k) > 0.9) return;
    const top = scrollY + stage.getBoundingClientRect().top;
    scrollTo({ top: top + (way() * k) / LAST });
  };
  const end = () => {
    cancelAnimationFrame(frame);
    fit.disconnect();
    removeEventListener('scroll', wake);
    removeEventListener('pointermove', point);
    document.removeEventListener('visibilitychange', wake);
    canvas.removeEventListener('webglcontextlost', lost);
    stage.removeEventListener('focusin', focus);
    stage.removeAttribute('data-live');
    stage.removeAttribute('data-white');
    bar.removeAttribute('data-live');
    for (const s of scenes) s.removeAttribute('style');
  };

  stage.setAttribute('data-live', '');
  bar.setAttribute('data-live', '');
  measure();
  if (!fits()) {
    end();
    return null;
  }
  p = goal();
  began = before = performance.now();
  fit.observe(canvas);
  // It is as high as four letters: larger letters are noticed too.
  fit.observe(bar);
  addEventListener('scroll', wake, { passive: true });
  addEventListener('pointermove', point, { passive: true });
  document.addEventListener('visibilitychange', wake);
  canvas.addEventListener('webglcontextlost', lost);
  stage.addEventListener('focusin', focus);
  wake();
  // Another font moves the places.
  void document.fonts.ready.then(
    () => stage.hasAttribute('data-live') && (measure(), fits() ? wake() : end()),
  );
  return end;
}
