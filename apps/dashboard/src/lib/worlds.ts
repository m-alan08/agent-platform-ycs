/** The three worlds of our front page as printed dots, half risen at the foot of the start page. */
export interface Dot {
  x: number;
  y: number;
  r: number;
  /** Which of the three worlds. */
  i: number;
}

/** Between two dots. */
const STEP = 8.5;

/** Where the dots are in a strip of this size. Larger where the light does not reach. */
export function dotsOf(width: number, height: number): Dot[] {
  if (width < 1 || height < 1) return [];
  const worlds = [
    { x: 0.17, y: 1.02, r: 0.86 },
    { x: 0.52, y: 1.42, r: 1.02 },
    { x: 0.85, y: 0.98, r: 0.7 },
  ].map((w) => {
    // On a phone they stay apart.
    const r = Math.min(w.r * height, width * 0.16 * (w.r / 0.86));
    return { x: w.x * width, y: height - r + (w.y - 0.02) * r, r };
  });
  const dots: Dot[] = [];
  for (let row = 0, y = 0; y < height + STEP; row++, y = row * STEP * 0.866)
    for (let x = row % 2 ? STEP / 2 : 0; x < width + STEP; x += STEP) {
      const i = worlds.findIndex((w) => (x - w.x) ** 2 + (y - w.y) ** 2 <= w.r ** 2);
      if (i < 0) continue;
      const w = worlds[i]!;
      const [dx, dy] = [(x - w.x) / w.r, (y - w.y) / w.r];
      const light = Math.sqrt(Math.max(0, 1 - dx * dx - dy * dy)) * 0.56 - dx * 0.55 - dy * 0.62;
      dots.push({ x, y, i, r: Math.sqrt(Math.min(1, Math.max(0.05, 1.02 - light))) * STEP * 0.5 });
    }
  return dots;
}
