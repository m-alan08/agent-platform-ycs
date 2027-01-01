import { describe, expect, it } from 'vitest';
import type { ChatListItem } from '@ycs/protocol';
import { byRepository } from '../src/lib/by-repository';

const chat = (id: string, projectId: string) => ({ id, projectId }) as ChatListItem;
const names: Record<string, string> = { p1: 'Shop', p2: 'Lab' };

describe('chats under their repositories', () => {
  it('keeps the order they came in, the repository of the newest first', () => {
    const groups = byRepository(
      [chat('a', 'p2'), chat('b', 'p1'), chat('c', 'p2'), chat('d', 'p1')],
      (id) => names[id],
    );
    expect(groups.map((g) => [g.name, g.chats.map((c) => c.id).join('')])).toEqual([
      ['Lab', 'ac'],
      ['Shop', 'bd'],
    ]);
  });
  it('is one group for one repository, and says when a name is not known', () => {
    expect(byRepository([chat('a', 'p1'), chat('b', 'p1')], (id) => names[id])).toHaveLength(1);
    expect(byRepository([chat('a', 'p9')], (id) => names[id])[0]!.name).toBe('');
    expect(byRepository([], () => '')).toEqual([]);
  });
});
