import { describe, expect, it } from 'vitest';
import { parseCriteriaText } from '../src';

describe('parseCriteriaText', () => {
  it('one per line, bullets and numbering dropped, blanks ignored', () => {
    expect(
      parseCriteriaText(
        '- totals are exact\n\n* no float math\n2. tests pass\n  • only pricing.js  ',
      ),
    ).toEqual(['totals are exact', 'no float math', 'tests pass', 'only pricing.js']);
  });
  it('";" still separates on one line (the CLI convention)', () => {
    expect(parseCriteriaText('a; b ;c')).toEqual(['a', 'b', 'c']);
  });
  it('"|" is not a separator: it stays one criterion (the UI warns)', () => {
    expect(parseCriteriaText('a | b')).toEqual(['a | b']);
  });
  it('keeps negative numbers and hyphenated words', () => {
    expect(parseCriteriaText('-5 stays\nwell-formed')).toEqual(['-5 stays', 'well-formed']);
  });
});
