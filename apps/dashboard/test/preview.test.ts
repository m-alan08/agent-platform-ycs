import { describe, expect, it } from 'vitest';
import { MAX_ROWS, MAX_SHOWN, beginning, framed, rowsOf, viewOf } from '../src/lib/preview';

describe('how a file is shown', () => {
  it.each([
    ['image', 'a.png', 'image'],
    ['pdf', 'a.pdf', 'pdf'],
    ['text', 'page.HTML', 'page'],
    ['text', 'logo.svg', 'image'],
    ['text', 'a.csv', 'table'],
    ['text', 'README.md', 'prose'],
    ['text', 'a.ts', 'code'],
    ['text', 'Makefile', 'code'],
    ['word', 'a.docx', null],
    ['sheet', 'a.xlsx', null],
  ] as const)('%s %s', (kind, name, view) => {
    expect(viewOf({ kind, name })).toBe(view);
  });
});

describe('a table', () => {
  it('reads quotes, line breaks in cells, and the separators people use', () => {
    expect(rowsOf('a,b\r\n"x, ""y""","1\n2"\n').rows).toEqual([
      ['a', 'b'],
      ['x, "y"', '1\n2'],
    ]);
    expect(rowsOf('\uFEFFa;b,c;d').rows).toEqual([['a', 'b,c', 'd']]);
    expect(rowsOf('a\tb\n1\t').rows).toEqual([
      ['a', 'b'],
      ['1', ''],
    ]);
    expect(rowsOf('')).toEqual({ rows: [], whole: true });
  });
  it('ends after 500 rows and says so, quickly for a large one', () => {
    const start = Date.now();
    const { rows, whole } = rowsOf('a,b\n'.repeat(100_000));
    expect([rows.length, whole]).toEqual([MAX_ROWS, false]);
    expect(rowsOf(`"${'x'.repeat(5_000_000)}`).whole).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

it('a long text is cut, and a page can reach nothing', () => {
  expect(beginning('x'.repeat(MAX_SHOWN + 1))).toMatchObject({ whole: false });
  expect(framed('<p>')).toMatch(/^<!doctype html><meta[^>]*default-src 'none'/);
});
