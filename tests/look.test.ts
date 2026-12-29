import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '../apps/dashboard/src');
const lines = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f))
  .flatMap((f) =>
    readFileSync(join(src, f), 'utf8')
      .split('\n')
      .map((text, i) => ({ at: `${f}:${i + 1}`, text })),
  );
const where = (wrong: (text: string) => boolean) =>
  lines.filter((l) => wrong(l.text)).map((l) => l.at);

/** docs/design.md, "Look". */
describe('the look of the dashboard', () => {
  it('has corners of the agreed sizes only', () => {
    const sizes = new Set(['', '-lg', '-xl', '-2xl', '-full']);
    expect(
      where((text) =>
        [
          ...text.matchAll(
            /\brounded(?:-(?:[trbl]|[trbl][lr]))?((?:-[a-z0-9]+|-\[[^\]]*\])?)(?![\w-])/g,
          ),
        ].some((m) => !sizes.has(m[1]!)),
      ),
    ).toEqual([]);
  });

  it('has no round buttons', () => {
    expect(where((t) => /\brounded-full\b/.test(t) && /\b(hover|focus-visible):/.test(t))).toEqual(
      [],
    );
  });

  it('shows the keyboard focus in one colour', () => {
    expect(where((t) => /\boutline-fg\b/.test(t))).toEqual([]);
  });
});
