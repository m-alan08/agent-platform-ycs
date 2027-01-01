/**
 * Before a new message goes to an AI whose five-hour window is nearly used up, another of the
 * person's AIs with room answers it, and the chat says so. Only readings count, a named AI is
 * respected, and an answer under way is left alone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatDetail } from '../packages/protocol/src';
import { HOUR, MINUTE, type TwoAis, twoAis } from './fixtures/two-ais';

let x: TwoAis;
afterEach(() => x?.close());

const switches = (d: ChatDetail) => d.entries.filter((e) => e.type === 'switch');
const answerer = (d: ChatDetail) => d.chat.status.agentId;

describe('an AI that is nearly used up', () => {
  it('a new message in its chat goes to the other AI, and the chat says why', async () => {
    x = await twoAis();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id);
    await x.answer(x.codex.id); // its computer is on too
    await x.reads(x.claude.id, 85);
    await x.reads(x.codex.id, 20);

    const after = await x.say(chat.id, 'And now the tests');
    expect(answerer(after)).toBe(x.codex.id);
    expect(switches(after)).toMatchObject([
      { fromName: 'Claude', toName: 'Codex', nearly: true, limit: false },
    ]);
    // Nothing was handed over as at a limit, and the other one stays on it.
    await x.answer(x.codex.id);
    expect(answerer(await x.say(chat.id, 'Thanks'))).toBe(x.codex.id);
  });

  it('a new chat starts with the other AI, and says which one was passed over', async () => {
    x = await twoAis();
    // Without readings the server would take this one first.
    const first = await x.start('Which one');
    const usual = first.chat.status.agentId!;
    const other = usual === x.claude.id ? x.codex : x.claude;
    const names = { [x.claude.id]: 'Claude', [x.codex.id]: 'Codex' };
    // Both computers are on; the usual one asked last, so it is still the first choice.
    await x.answer(other.id);
    await x.answer(usual);
    expect((await x.start('Still that one')).chat.status.agentId).toBe(usual);
    await x.answer(usual);
    await x.answer(other.id);
    await x.reads(other.id, 10);
    await x.reads(usual, 90);
    const d = await x.start('Go');
    expect(answerer(d)).toBe(other.id);
    expect(switches(d)).toMatchObject([
      { fromName: names[usual], toName: names[other.id], nearly: true, limit: false },
    ]);
  });

  it('the AI that the person named answers, however full it is', async () => {
    x = await twoAis();
    await x.reads(x.claude.id, 90);
    await x.reads(x.codex.id, 10);
    const d = await x.start('Go', { agentId: x.claude.id });
    expect(answerer(d)).toBe(x.claude.id);
    expect(switches(d)).toEqual([]);
    await x.answer(x.claude.id);
    const again = await x.say(d.chat.id, 'Once more', { agentId: x.claude.id });
    expect(answerer(again)).toBe(x.claude.id);
    expect(switches(again)).toEqual([]);
  });

  it('nothing moves without a reading, below the mark, or minutes before the reset', async () => {
    x = await twoAis();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id);
    // No reading of either.
    expect(answerer(await x.say(chat.id, 'One'))).toBe(x.claude.id);
    await x.answer(x.claude.id);
    // Below the mark.
    await x.reads(x.claude.id, 79);
    expect(answerer(await x.say(chat.id, 'Two'))).toBe(x.claude.id);
    await x.answer(x.claude.id);
    // Nearly used up, but the window resets in five minutes.
    x.advance(2 * HOUR);
    await x.reads(x.claude.id, 90, 2 * HOUR + 5 * MINUTE);
    const d = await x.say(chat.id, 'Three');
    expect(answerer(d)).toBe(x.claude.id);
    expect(switches(d)).toEqual([]);
  });

  it('it answers itself when the other one is nearly used up too, or at its limit', async () => {
    x = await twoAis();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id);
    await x.reads(x.claude.id, 85);
    await x.reads(x.codex.id, 92);
    expect(answerer(await x.say(chat.id, 'One'))).toBe(x.claude.id);
    await x.answer(x.claude.id);
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(4 * HOUR) });
    expect(answerer(await x.say(chat.id, 'Two'))).toBe(x.claude.id);
  });

  it('an answer under way stays with its AI when a reading comes in', async () => {
    x = await twoAis();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.reads(x.codex.id, 10);
    await x.reads(x.claude.id, 90);
    const d = await x.client.getChat(chat.id);
    expect(answerer(d)).toBe(x.claude.id);
    expect(await x.runs()).toHaveLength(1);
    expect(await x.answer(x.claude.id)).toContain('Go');
  });
});
