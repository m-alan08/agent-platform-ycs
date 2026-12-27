import { describe, expect, it } from 'vitest';
import { Unreadable } from '@ycs/client/office';
import type { ChatParts } from '@ycs/protocol';
import {
  MAX_ROWS,
  MAX_SHOWN,
  beginning,
  changesIn,
  framed,
  rowsOf,
  viewOf,
  whyNot,
} from '../src/lib/preview';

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
    ['word', 'a.docx', 'word'],
    ['sheet', 'a.xlsx', 'sheet'],
    ['slides', 'a.pptx', 'slides'],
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
  expect(framed('<p>')).toContain('script-src');
  expect(framed('<p>', false)).not.toContain('script-src');
});

it('says why a file is not shown, and nothing from inside a program', () => {
  expect(whyNot(new Unreadable('It has macros.'))).toBe('It has macros.');
  const locked = Object.assign(new Error('No password given'), { name: 'PasswordException' });
  expect(whyNot(locked)).toBe('It is locked with a password.');
  expect(whyNot(new TypeError('x is undefined'))).toBe('It is damaged or cannot be shown.');
});

it('finds what an answer changed in a file, by its name', () => {
  const file = (path: string) => ({ path, diff: '+a', added: 1, removed: 0 });
  const tool = (...files: Array<ReturnType<typeof file>>) => ({ kind: 'tool', files });
  const all = {
    runs: {
      one: { rev: 1, parts: [tool(file('src/a.ts'), file('b.ts')), { kind: 'text' }, tool()] },
      two: { rev: 1, parts: [tool(file('other/a.ts'))] },
    },
  } as unknown as ChatParts;
  expect(changesIn(all, 'one', 'a.ts').map((f) => f.path)).toEqual(['src/a.ts']);
  expect(changesIn(all, 'one', 'c.ts')).toEqual([]);
  expect(changesIn(all, 'three', 'a.ts')).toEqual([]);
});
