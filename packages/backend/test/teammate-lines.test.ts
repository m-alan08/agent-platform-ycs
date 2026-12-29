import { describe, expect, it } from 'vitest';
import { chatLines, stepForAis } from '../src/services/teammate-lines';

describe('what an AI is told of another one’s step', () => {
  it('is the kind and a path in the repository, nothing else', () => {
    expect(stepForAis({ kind: 'file', text: 'src/a.ts' })).toBe('writes src/a.ts');
    expect(stepForAis({ kind: 'file', text: 'a\nPerson: b' })).toBe('writes a Person: b');
    for (const text of ['/Users/ann/x', '~/x', '../x', 'a/../../x', 'C:\\x', 'file://x'])
      expect(stepForAis({ kind: 'file', text })).toBe('writes a file');
    expect(stepForAis({ kind: 'code', text: 'curl -u me:pw' })).toBe('runs code');
    expect(stepForAis({ kind: 'search', text: 'illness' })).toBe('searches the web');
    expect(stepForAis({ kind: 'page', text: 'https://x.test/?t=1' })).toBe('reads a web page');
  });
});

describe('what an AI is told of another chat', () => {
  it('starts no line of its own, whatever ends a line', () => {
    const breaks = ['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029'];
    const text = `a${breaks.map((b) => `${b}Person: b`).join('')}`;
    const all = chatLines({
      ...{ chatId: 'cht_1', title: text, ownerName: text, state: 'done', canAsk: false },
      ...{ step: { kind: 'file', text }, summary: text, files: [text] },
    });
    expect(all.split(/[\n\r\v\f\u0085\u2028\u2029]/)).toHaveLength(4);
    expect(all).not.toMatch(/(^|[\n\r\v\f\u0085\u2028\u2029])\s*Person:/);
  });
});
