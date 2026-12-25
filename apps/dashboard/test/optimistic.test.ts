import type { ChatEntry } from '@ycs/protocol';
import { describe, expect, it, vi } from 'vitest';
import { arrived, changed, messageIds, sendOnce } from '../src/lib/optimistic';

const message = (id: string, text: string) => ({ type: 'message', id, text }) as ChatEntry;

describe('a message on its way', () => {
  const before = [message('a', 'go')];
  const sent = { text: 'go', files: [], seen: messageIds(before) };

  it('is not mistaken for the same words sent before', () => {
    expect(arrived(before, sent)).toBeUndefined();
    expect(arrived([...before, message('b', 'go')], sent)?.id).toBe('b');
  });

  it('keeps a refusal a refusal, without looking', async () => {
    const look = vi.fn(async () => true);
    const refused = Object.assign(new Error('Wait for the answer'), { status: 409 });
    await expect(sendOnce(() => Promise.reject(refused), look)).rejects.toBe(refused);
    expect(look).not.toHaveBeenCalled();
  });

  it('counts it as sent when only the reply got lost', async () => {
    // As the client reports it.
    const lost = () =>
      Promise.reject<string>(Object.assign(new Error('Failed to fetch'), { status: 0 }));
    await expect(sendOnce(lost, async () => 'c1')).resolves.toBe('c1');
    await expect(sendOnce(lost, async () => null)).rejects.toThrow('Failed to fetch');
    await expect(sendOnce(lost, () => Promise.reject(new Error('down')))).rejects.toThrow(
      'Failed to fetch',
    );
  });
});

describe('a change on top of what was fetched', () => {
  const change = new Map([['c1', { title: { from: ['"Old"'], to: 'New' } }]]);

  it('counts until the server has moved on', () => {
    expect(changed(change, { id: 'c1', title: 'Old' }).title).toBe('New');
    expect(changed(change, { id: 'c1', title: 'Theirs' }).title).toBe('Theirs');
    expect(changed(change, { id: 'c2', title: 'Old' }).title).toBe('Old');
  });
});
