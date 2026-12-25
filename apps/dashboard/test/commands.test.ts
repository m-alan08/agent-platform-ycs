import { describe, expect, it } from 'vitest';
import { commandsFor } from '../src/lib/commands';

describe('the commands that "/" offers', () => {
  const all = [{ name: 'code-review' }, { name: 'review' }, { name: 'compact' }];
  const names = (text: string) => commandsFor(text, all).map((c) => c.name);
  it('are those with these letters, first the ones that begin with them', () => {
    expect(names('/')).toEqual(['code-review', 'review', 'compact']);
    expect(names('/Rev')).toEqual(['review', 'code-review']);
    expect(names('/x')).toEqual([]);
  });
  it('are none once something follows, or in the middle of a text', () => {
    expect([names('/review now'), names('a /re'), names('')]).toEqual([[], [], []]);
    expect(commandsFor('/', undefined)).toEqual([]);
  });
});
