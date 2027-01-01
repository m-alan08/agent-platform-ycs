import { describe, expect, it } from 'vitest';
import {
  type LineComment,
  MAX_COMMENTS,
  commentsMessage,
  diffLines,
  kept,
  withComment,
} from '../src/lib/line-comments';

const diff = [
  '@@ -3,4 +3,5 @@',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  '+const c = 4;',
  ' export { a };',
  '\\ No newline at end of file',
  '@@ -20,1 +21,1 @@',
  '-old();',
  '+fresh();',
].join('\n');

const on = (path: string, line: number | null, quote: string, text: string, removed = false) =>
  ({ runId: 'run_1', path, line, removed, quote, text }) satisfies LineComment;

describe('the lines of a diff', () => {
  it('have their number in the file: after the change, or before it when removed', () => {
    expect(diffLines(diff).map((l) => l.at && [l.at.line, l.at.removed, l.at.quote])).toEqual([
      null,
      [3, false, 'const a = 1;'],
      [4, true, 'const b = 2;'],
      [4, false, 'const b = 3;'],
      [5, false, 'const c = 4;'],
      [6, false, 'export { a };'],
      null,
      null,
      [20, true, 'old();'],
      [21, false, 'fresh();'],
    ]);
  });
  it('have no number where the diff has no head, and are still lines', () => {
    expect(diffLines('+one\n-two').map((l) => l.at)).toEqual([
      { line: null, removed: false, quote: 'one' },
      { line: null, removed: true, quote: 'two' },
    ]);
  });
});

describe('comments on lines', () => {
  it('are one per line: written again it is changed, and without words it is gone', () => {
    let all = withComment([], on('a.ts', 4, 'const b = 3;', ' Why 3? '));
    all = withComment(all, on('a.ts', 21, 'fresh();', 'Name it better'));
    expect(all.map((c) => c.text)).toEqual(['Why 3?', 'Name it better']);
    all = withComment(all, on('a.ts', 4, 'const b = 3;', 'Why not 2?'));
    expect(all.map((c) => c.text)).toEqual(['Why not 2?', 'Name it better']);
    // The removed line with the same number is another line.
    all = withComment(all, on('a.ts', 4, 'const b = 2;', 'Keep this', true));
    expect(all).toHaveLength(3);
    expect(withComment(all, on('a.ts', 21, 'fresh();', '  ')).map((c) => c.text)).toEqual([
      'Why not 2?',
      'Keep this',
    ]);
    const full = Array.from({ length: MAX_COMMENTS }, (_, i) => on('a.ts', i, 'x', 'y'));
    expect(withComment(full, on('b.ts', 1, 'x', 'one more'))).toHaveLength(MAX_COMMENTS);
  });

  it('go as one message, each with its file, its line and the line quoted', () => {
    const { text, sent, left } = commentsMessage([
      on('src/b.ts', 21, 'fresh();  ', 'Name it\nbetter'),
      on('src/a.ts', 9, 'return x', 'Can this be null?'),
      on('src/b.ts', 4, 'const b = 2;', 'Keep this', true),
      on('notes.md', null, 'Some text', 'Shorter'),
    ]);
    expect({ sent, left }).toEqual({ sent: 4, left: 0 });
    expect(text).toBe(
      [
        'Comments on the changes:',
        '',
        'src/b.ts, line 4, removed',
        '> const b = 2;',
        'Keep this',
        '',
        'src/b.ts, line 21',
        '> fresh();',
        'Name it better',
        '',
        'src/a.ts, line 9',
        '> return x',
        'Can this be null?',
        '',
        'notes.md',
        '> Some text',
        'Shorter',
      ].join('\n'),
    );
  });

  it('that do not fit into one message stay, and a long line is quoted in short', () => {
    expect(commentsMessage([])).toEqual({ text: '', sent: 0, left: 0 });
    const long = commentsMessage([on('a.ts', 1, 'x'.repeat(5000), 'Too long')]);
    expect(long.text.length).toBeLessThan(400);
    expect(long.text).toContain('…\nToo long');
    const many = Array.from({ length: 40 }, (_, i) =>
      on('a.ts', i + 1, 'q'.repeat(300), 'c'.repeat(200)),
    );
    const { text, sent, left } = commentsMessage(many);
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(sent).toBeGreaterThan(0);
    expect(sent + left).toBe(40);
    expect(left).toBeGreaterThan(0);
  });

  it('are read back as what they were, and nothing else is', () => {
    const all = [on('a.ts', 4, 'const b = 3;', 'Why 3?'), on('a.ts', null, 'x', 'y', true)];
    expect(kept(JSON.stringify(all))).toEqual(all);
    expect(kept(null)).toEqual([]);
    expect(kept('{')).toEqual([]);
    expect(kept('{"a":1}')).toEqual([]);
    expect(
      kept(JSON.stringify([null, 3, { ...all[0], line: 'four' }, { ...all[0], text: ' ' }])),
    ).toEqual([]);
    expect(kept(JSON.stringify([{ ...all[0], more: 'x' }]))).toEqual([all[0]]);
  });
});
