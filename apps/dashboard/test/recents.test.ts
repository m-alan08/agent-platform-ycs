import { describe, expect, it } from 'vitest';
import { newest } from '../src/lib/recents';

describe('recent searches and chats', () => {
  it('keeps the newest first, each once, and only a few', () => {
    expect(newest(['b', 'a'], 'a')).toEqual(['a', 'b']);
    expect(newest(['1', '2', '3', '4', '5'], '6')).toEqual(['6', '1', '2', '3', '4']);
  });
});
