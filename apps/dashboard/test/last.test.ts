import { describe, expect, it } from 'vitest';
import { preselect } from '../src/lib/last';

describe('what is preselected', () => {
  it('takes the last one while it is still offered', () => {
    expect(preselect(['a', 'b'], 'b')).toEqual({ value: 'b', last: true });
    expect(preselect(['a', 'b'], 'gone')).toEqual({ value: '', last: false });
  });

  it('takes the only one, and nothing when there are several', () => {
    expect(preselect(['a'], null)).toEqual({ value: 'a', last: false });
    expect(preselect(['a', 'b'], null).value).toBe('');
    expect(preselect([], 'a').value).toBe('');
  });
});
