import { still } from './motion';

/**
 * The faces of the AIs answer the person: they look where the pointer goes and at what is typed, blink,
 * and hop when pressed. One that is asleep does none of it, for nobody would answer. That an AI works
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

const faces = new Set<SVGSVGElement>();
const awake = (el: SVGSVGElement) => el.dataset.state !== 'asleep';

let spot: { x: number; y: number } | null = null;
let frame = 0;
let rest: ReturnType<typeof setTimeout> | undefined;
let blinks: ReturnType<typeof setTimeout> | undefined;

function look() {
  frame = 0;
  // First all are measured, then all are moved.
  const all = [...faces].map((el) => {
    if (!spot || !awake(el) || still()) return [el, { x: 0, y: 0 }] as const;
    const r = el.getBoundingClientRect();
    return [el, gazeAt(spot.x - r.left - r.width / 2, spot.y - r.top - r.height / 2)] as const;
  });
  for (const [el, { x, y }] of all) {
    el.style.setProperty('--look-x', `${x.toFixed(2)}px`);
    el.style.setProperty('--look-y', `${y.toFixed(2)}px`);
  }
}
function lookAt(to: typeof spot) {
  spot = to;
  clearTimeout(rest);
  if (to) rest = setTimeout(() => lookAt(null), REST);
  frame ||= requestAnimationFrame(look);
}
const onPointer = (e: PointerEvent) => lookAt({ x: e.clientX, y: e.clientY });
const onLeave = () => lookAt(null);
const onInput = (e: Event) => {
  const box = e.target;
  if (box instanceof HTMLTextAreaElement) lookAt(caretIn(box.getBoundingClientRect(), box.value));
};

function blink(el: SVGSVGElement) {
  for (const eye of el.querySelectorAll('.face-eye'))
    eye.animate({ transform: ['scaleY(1)', 'scaleY(0.1)', 'scaleY(1)'] }, 170);
}
/** Now and then one of them, never all at once. */
function blinkSoon() {
  blinks = setTimeout(
    () => {
      const some = [...faces].filter(awake);
      const one = some[Math.floor(Math.random() * some.length)];
      if (one && !document.hidden && !still()) blink(one);
      blinkSoon();
    },
    1500 + Math.random() * 3000,
  );
}

/** It is glad: somebody pressed it, it was sent something, it has answered, it is there again. */
export function hop(el: Element) {
  if (still()) return;
  el.animate(
    {
      transform: [
        'none',
        'translateY(4%) scale(1.08, 0.9)',
        'translateY(-24%) scale(0.95, 1.06)',
        'translateY(3%) scale(1.05, 0.94)',
        'none',
      ],
    },
    { duration: 450, easing: 'ease-out' },
  );
}
/** Pressed while it sleeps, it turns over and sleeps on. */
function stir(el: Element) {
  if (still()) return;
  const turned = ['none', 'rotate(-5deg)', 'rotate(4deg)', 'none'];
  el.animate({ transform: turned }, { duration: 400, easing: 'ease-in-out' });
}

/** From now on this face answers. */
export function enliven(el: SVGSVGElement): () => void {
  const press = () => (awake(el) ? hop(el) : stir(el));
  el.addEventListener('pointerdown', press);
  if (!faces.size) {
    addEventListener('pointermove', onPointer, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    addEventListener('input', onInput);
    blinkSoon();
  }
  faces.add(el);
  return () => {
    el.removeEventListener('pointerdown', press);
    faces.delete(el);
    if (faces.size) return;
    removeEventListener('pointermove', onPointer);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    removeEventListener('input', onInput);
    clearTimeout(blinks);
    clearTimeout(rest);
    cancelAnimationFrame(frame);
    frame = 0;
    spot = null;
  };
}
