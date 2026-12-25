import { describe, expect, it } from 'vitest';
import { stepForAis } from '../src/services/teammate-lines';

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
