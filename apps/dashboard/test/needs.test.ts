import type { ChatListItem } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { needsOf, stillFinished, wanted, whyOf } from '../src/lib/needs';

const chat = (id: string, status: Partial<ChatListItem['status']> = {}, more = {}): ChatListItem =>
  ({
    id,
    ownerId: 'me',
    title: id,
    status: { state: 'done', agentId: null, agentName: null, until: null, reason: null, ...status },
    ...more,
  }) as ChatListItem;

describe('what waits for the person', () => {
  it('names why, and nothing for what goes on by itself', () => {
    const none = new Set<string>();
    expect(whyOf(chat('a', { state: 'working', asks: true }), none)).toBe('asks');
    expect(whyOf(chat('a', { state: 'queued', paused: true }), none)).toBe('paused');
    expect(whyOf(chat('a', { state: 'unavailable' }), none)).toBe('blocked');
    expect(whyOf(chat('a', { state: 'queued', computer: 'signed_out' }), none)).toBe('blocked');
    expect(whyOf(chat('a', { state: 'queued', offline: true }), none)).toBe(null);
    expect(whyOf(chat('a', { state: 'failed' }), none)).toBe('failed');
    expect(whyOf(chat('a', {}, { unread: true }), none)).toBe('news');
    expect(whyOf(chat('a', { state: 'working' }), none)).toBe(null);
    expect(whyOf(chat('a', { state: 'limited' }), none)).toBe(null);
    expect(whyOf(chat('a'), none)).toBe(null);
    expect(whyOf(chat('a'), new Set(['a']))).toBe('ready');
  });

  it('lists only one’s own, the most pressing first', () => {
    const list = needsOf(
      [
        chat('ready'),
        chat('news', {}, { unread: true }),
        chat('theirs', { state: 'failed' }, { ownerId: 'other' }),
        chat('asks', { state: 'working', asks: true }),
      ],
      'me',
      new Set(['ready']),
    );
    expect(list.map((n) => n.chat.id)).toEqual(['asks', 'news', 'ready']);
  });

  it('forgets an answer once it is opened, gone, or at work again', () => {
    const chats = [chat('a'), chat('b'), chat('c', { state: 'working' })];
    expect(stillFinished(['a', 'b', 'c', 'gone'], chats, 'a')).toEqual(['b']);
  });
});

describe('what a question really wants to run', () => {
  const of = (title: string, detail?: string, about: 'tool' | 'plan' = 'tool') =>
    wanted({ about, title, ...(detail ? { detail } : {}) });
  it('is shown where the title is the AI’s own words for it', () => {
    expect(of('Bash: Tidy up', 'rm -rf build')).toBe('rm -rf build');
    expect(of('Bash: git status', 'git status')).toBeNull();
    expect(of('Bash: git status', 'git status && rm -rf x')).toBe('git status && rm -rf x');
  });
  it('is not a change of a file, nor a plan', () => {
    expect(of('Edit: a.ts', '-old\n+new')).toBeNull();
    expect(of('Go ahead?', 'The plan', 'plan')).toBeNull();
    expect(of('Edit: a.ts')).toBeNull();
  });
});
