import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CALM, SNAP, curveOf, restOf, springAt } from '../apps/dashboard/src/lib/motion';

const css = readFileSync(new URL('../apps/dashboard/src/app/globals.css', import.meta.url), 'utf8')
  .replace(/\s+/g, ' ')
  .replace(/linear\( ([^)]*) \)/g, 'linear($1)');

describe('springs', () => {
  it('start where it was, as fast as it was', () => {
    for (const s of [CALM, SNAP]) {
      const [x, v] = springAt(s, 0, 40, -300);
      expect(x).toBeCloseTo(40);
      expect(v).toBeCloseTo(-300);
      const [next] = springAt(s, 0.0001, 40, -300);
      expect((next - x) / 0.0001).toBeCloseTo(-300, -1);
    }
  });

  it('go no further than a hair, and are over in half a second', () => {
    const furthest = (s: typeof CALM) =>
      Math.min(...Array.from({ length: 600 }, (_, i) => springAt(s, i / 1000)[0]));
    expect(furthest(CALM)).toBeGreaterThanOrEqual(0);
    expect(furthest(SNAP)).toBeLessThan(0);
    expect(furthest(SNAP)).toBeGreaterThan(-0.01);
    expect(restOf(CALM)).toBeLessThan(0.55);
    expect(restOf(SNAP)).toBeLessThan(0.45);
  });

  it('are the same in the style sheet', () => {
    for (const [name, s] of [
      ['spring', CALM],
      ['snap', SNAP],
    ] as const) {
      const { easing, ms } = curveOf(s);
      expect(css).toContain(`--${name}: ${easing};`);
      expect(css).toContain(`--${name}-ms: ${ms}ms;`);
    }
  });

  it('move nothing for who asks for less: every transition is in that part', () => {
    const outside = css.replace(
      /@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g,
      '',
    );
    expect(outside.match(/\btransition(-duration)?: [^;]+;/g) ?? []).toEqual([]);
  });
});
