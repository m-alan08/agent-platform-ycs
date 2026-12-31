/**
 * The three worlds of our front page as globes of printed dots, risen half at the foot of the start page.
 * They turn towards the pointer, are lit from there, and their dots rise under it.
 */
interface World {
  x: number;
  y: number;
  r: number;
  /** A point on a globe of 1, and how much land is there: 0 or 1. */
  dots: Float32Array;
}
export interface Dot {
  x: number;
  y: number;
  r: number;
  /** Which of the three worlds. */
  i: number;
  /** How much light is on it, 0 to 1. */
  light: number;
}
export interface Look {
  /** Radians. Along the equator, and over the poles. */
  turn: number;
  tilt: number;
  /** Where the pointer is, in the strip. Above it `y` is negative. */
  at: { x: number; y: number } | null;
}
export const RESTING: Look = { turn: 0, tilt: 0, at: null };

const GAP = 7.5;
/** Of the strip's width: where the middle is, and half of what is seen. Of its height: how high it rises. */
const PLACES = [
  { x: 0.17, half: 0.17, up: 0.86 },
  { x: 0.5, half: 0.155, up: 0.62 },
  { x: 0.83, half: 0.17, up: 0.76 },
];

/** Land and water, another for each world. Made up. */
const land = (x: number, y: number, z: number, i: number) =>
  Math.sin(2.7 * x + 1.9 * i + 1.7 * Math.sin(2.3 * y + i)) +
    Math.sin(3.1 * y - 1.3 * i + 1.4 * Math.sin(2.1 * z)) +
    Math.sin(2.9 * z + 2.2 * i + 1.6 * Math.sin(2.6 * x)) >
  0.25;

export function worldsOf(width: number, height: number): World[] {
  if (width < 1 || height < 1) return [];
  return PLACES.map((p, i) => {
    // On a wide screen they stay round, and stand further apart. On a phone they are lower.
    const half = Math.min(p.half * width, 2.1 * height);
    const up = Math.min(p.up * height, (p.up + 0.1) * half);
    const r = (half * half + up * up) / (2 * up);
    // Evenly over a globe: Fibonacci's spiral.
    const n = Math.min(16_000, Math.round((4 * Math.PI * r * r) / (GAP * GAP)));
    const dots = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) {
      const y = 1 - (2 * k + 1) / n;
      const ring = Math.sqrt(1 - y * y);
      const a = k * Math.PI * (3 - Math.sqrt(5));
      const [x, z] = [ring * Math.cos(a), ring * Math.sin(a)];
      dots.set([x, y, z, land(x, y, z, i) ? 1 : 0], k * 4);
    }
    return { x: p.x * width, y: height - up + r, r, dots };
  });
}

/** How far the pointer lifts dots. */
const UNDER = 90;

/** What is seen of them. `see` gets the same object again and again: there are thousands. */
export function eachDot(worlds: World[], height: number, look: Look, see: (d: Dot) => void) {
  const d: Dot = { x: 0, y: 0, r: 0, i: 0, light: 0 };
  for (const [i, w] of worlds.entries()) {
    // The three do not turn as one.
    const [ct, st] = [Math.cos(look.turn * (1 + 0.15 * i)), Math.sin(look.turn * (1 + 0.15 * i))];
    const [cl, sl] = [Math.cos(look.tilt), Math.sin(look.tilt)];
    // The light: from the upper left, or from where the pointer is.
    let [lx, ly, lz] = [-0.5, -0.75, 0.6];
    if (look.at) {
      [lx, ly, lz] = [(look.at.x - w.x) / w.r, (look.at.y - w.y) / w.r, 0.7];
      const far = Math.hypot(lx, ly, lz);
      [lx, ly, lz] = [lx / far, ly / far, lz / far];
    }
    for (let k = 0; k < w.dots.length; k += 4) {
      const [px, py, pz] = [w.dots[k]!, w.dots[k + 1]!, w.dots[k + 2]!];
      const x = px * ct + pz * st;
      const z1 = pz * ct - px * st;
      const y = py * cl - z1 * sl;
      const z = z1 * cl + py * sl;
      if (z < 0.02) continue;
      d.y = w.y + y * w.r;
      if (d.y > height + GAP) continue;
      d.x = w.x + x * w.r;
      d.i = i;
      d.light = Math.min(1, Math.max(0, 0.18 + 0.95 * (x * lx + y * ly + z * lz)));
      // Towards the edge a dot is seen from the side.
      d.r = (w.dots[k + 3] ? 2.7 : 1) * (0.45 + 0.55 * Math.sqrt(z));
      if (look.at) {
        const [dx, dy] = [d.x - look.at.x, d.y - look.at.y];
        const near = Math.max(0, 1 - Math.hypot(dx, dy) / UNDER);
        if (near) {
          const by = near * near;
          d.r += 1.9 * by;
          d.light = Math.min(1, d.light + by);
          d.x += (dx / UNDER) * 9 * by;
          d.y += (dy / UNDER) * 9 * by - 3 * by;
        }
      }
      see(d);
    }
  }
}
