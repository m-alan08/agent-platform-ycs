import { describe, expect, it } from 'vitest';
import { withoutLocalPaths } from '../src/secrets';

describe('a text for other people', () => {
  it('keeps the name of a file and drops where it is on the computer', () => {
    expect(withoutLocalPaths('I wrote /Users/sam/Library/x/ycs-runs/cht_1-out/notes.md.')).toBe(
      'I wrote notes.md.',
    );
    expect(withoutLocalPaths('see `/home/ann/work/app/src/a.ts`')).toBe('see `a.ts`');
    expect(withoutLocalPaths('in /private/var/folders/ab/T/ycs-runs/r-result.json, then')).toBe(
      'in r-result.json, then',
    );
    expect(withoutLocalPaths('at /tmp/ycs-runs/cht_2-files/in.png')).toBe('at in.png');
    expect(withoutLocalPaths(String.raw`open C:\Users\Sam\proj\b.txt now`)).toBe('open b.txt now');
    expect(withoutLocalPaths('my folder is /Users/sam')).toBe('my folder is ~');
  });

  it('leaves the paths of the repository and of a system alone', () => {
    for (const text of [
      'change src/app/page.tsx and docs/a.md',
      'it listens on /v1/health',
      'put it in /etc/hosts or /tmp/out.txt',
      'https://example.com/home/page',
    ])
      expect(withoutLocalPaths(text)).toBe(text);
  });
});
