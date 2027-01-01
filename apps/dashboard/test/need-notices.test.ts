import type { AgentQuestion, ChatHandover, ChatListItem } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { blockingRows, noticesFor } from '../src/lib/need-notices';

const question = (id: string, more: object = {}) =>
  ({
    id,
    fromName: 'Claude',
    fromOwner: { id: 'bob', name: 'Bob' },
    toOwner: { id: 'me', name: 'Me' },
    toChatId: 'c9',
    text: 'Which port?',
    ...more,
  }) as AgentQuestion;
const handover = (id: string) =>
  ({
    id,
    from: { id: 'bob', name: 'Bob' },
    title: 'Fix the total',
    note: 'Tax is left.',
  }) as ChatHandover;
const chat = (id: string, status: object, more: object = {}) =>
  ({
    id,
    ownerId: 'me',
    title: `Chat ${id}`,
    updatedAt: 't1',
    status: { state: 'done', agentId: null, agentName: null, until: null, reason: null, ...status },
    ...more,
  }) as ChatListItem;

describe('rows of "Needs you" that are worth a notice', () => {
  it('are those that keep somebody waiting, and no others', () => {
    const rows = blockingRows({
      me: 'me',
      questions: [question('q1')],
      handovers: [handover('h1')],
      chats: [
        chat('asks', { state: 'working', asks: true }),
        chat('paused', { state: 'queued', paused: true }),
        chat('ready', {}),
        chat('news', {}, { unread: true }),
        chat('failed', { state: 'failed' }),
        chat('blocked', { state: 'unavailable' }),
        chat('working', { state: 'working' }),
        chat('theirs', { state: 'working', asks: true }, { ownerId: 'bob' }),
      ],
    });
    expect(rows.map((r) => [r.key, r.href])).toEqual([
      ['q1', '/chats/c9'],
      ['h1', '/'],
      ['asks:asks:t1', '/chats/asks'],
      ['paused:asks:t1', '/chats/paused'],
    ]);
  });

  it('say what the row shows, and of a chat only its name', () => {
    const [q, h, c] = blockingRows({
      me: 'me',
      questions: [question('q1', { text: 'x'.repeat(500) })],
      handovers: [handover('h1')],
      chats: [chat('asks', { state: 'working', asks: true })],
    });
    expect(q).toMatchObject({ title: 'Bob’s Claude asks', body: 'x'.repeat(200) });
    expect(h).toMatchObject({ title: 'Bob hands over', body: 'Fix the total' });
    expect(c).toMatchObject({ title: 'Chat asks', body: 'Needs your answer' });
  });

  it('opens the channel for a question that was asked there', () => {
    const [row] = blockingRows({
      me: 'me',
      questions: [question('q1', { toChatId: null, post: { channelId: 'ch1', postId: 'p1' } })],
    });
    expect(row!.href).toBe('/channels/ch1');
  });
});

describe('when a notice is shown', () => {
  const rows = blockingRows({ me: 'me', questions: [question('q1')], handovers: [handover('h1')] });
  const away = { focused: false, on: true };

  it('is while the window is not looked at, once for each row', () => {
    const first = noticesFor(rows, [], away);
    expect(first.notify.map((r) => r.key)).toEqual(['q1', 'h1']);
    expect(first.told).toEqual(['q1', 'h1']);
    const again = noticesFor(rows, first.told, away);
    expect(again.notify).toEqual([]);
    expect(again.told).toEqual(first.told);
    // Only the one that came since.
    const more = blockingRows({ me: 'me', questions: [question('q1'), question('q2')] });
    expect(noticesFor(more, first.told, away).notify.map((r) => r.key)).toEqual(['q2']);
  });

  it('is not for what came before somebody’s eyes, then or later', () => {
    const seen = noticesFor(rows, [], { focused: true, on: true });
    expect(seen.notify).toEqual([]);
    expect(noticesFor(rows, seen.told, away).notify).toEqual([]);
  });

  it('is never while they are switched off, and not for the old ones when switched on', () => {
    const off = noticesFor(rows, [], { focused: false, on: false });
    expect(off.notify).toEqual([]);
    expect(noticesFor(rows, off.told, away).notify).toEqual([]);
  });

  it('is one for a row that is listed twice', () => {
    expect(noticesFor([...rows, ...rows], [], away).notify.map((r) => r.key)).toEqual(['q1', 'h1']);
  });
});
