/**
 * The same first message to two of a person's AIs: a chat for each with its own branch, linked as a
 * set, "Keep this one", and no overlap notice between the chats of one set.
 */
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO, type TwoAis, twoAis } from './fixtures/two-ais';

let x: TwoAis;
afterEach(() => x?.close());

const git = (...args: string[]) => execFileSync('git', args, { cwd: x.repo, encoding: 'utf8' });
/** The branch with the changes of a chat's newest answer. */
async function branchOf(chatId: string): Promise<string> {
  const last = (await x.client.getChat(chatId)).entries.findLast((e) => e.type === 'answer');
  return (last?.type === 'answer' && last.changes?.branch) || '';
}

const TEXT = 'Add a discount code to the cart total';
const OWN = "What the person's other chats in the same place are about";

describe('the same message to two AIs', () => {
  it('each AI gets its own chat, task and working copy, and each chat shows the set', async () => {
    x = await twoAis();
    const d = await x.start(TEXT, { agentId: x.claude.id, alsoAgentIds: [x.codex.id] });
    expect(d.set).toMatchObject([
      { chatId: d.chat.id, agentName: 'Claude', state: 'queued' },
      { agentName: 'Codex', state: 'queued' },
    ]);
    const [, second] = d.set!;
    const other = await x.client.getChat(second!.chatId);
    expect(other.chat).toMatchObject({ setId: d.chat.id, ownerId: x.adam.id, title: d.chat.title });
    expect(other.set).toEqual(d.set);
    expect(other.chat.taskId).not.toBe(d.chat.taskId);
    expect(other.entries.filter((e) => e.type === 'message')).toMatchObject([{ text: TEXT }]);

    const runs = await x.runs();
    expect(runs.map((r) => r.agent.id).sort()).toEqual([x.claude.id, x.codex.id].sort());
    expect(new Set(runs.map((r) => r.chatId)).size).toBe(2);

    // Each answers in its own chat, on its own branch.
    await x.answer(x.claude.id, {
      ok: { reply: 'By Claude', writeFile: { path: 'a.txt', content: 'claude\n' } },
    });
    await x.answer(x.codex.id, {
      ok: { reply: 'By Codex', writeFile: { path: 'a.txt', content: 'codex\n' } },
    });
    const a = await x.client.getChat(d.chat.id);
    const [mine, its] = [await branchOf(d.chat.id), await branchOf(second!.chatId)];
    expect(mine).not.toBe(its);
    expect(git('show', `${mine}:a.txt`)).toBe('claude\n');
    expect(git('show', `${its}:a.txt`)).toBe('codex\n');
    expect(a.set!.map((m) => m.state)).toEqual(['done', 'done']);
  });

  it('keeping one marks the others as not kept, and deletes nothing', async () => {
    x = await twoAis();
    const d = await x.start(TEXT, { agentId: x.claude.id, alsoAgentIds: [x.codex.id] });
    const second = d.set![1]!.chatId;
    await x.answer(x.claude.id, {
      ok: { reply: 'By Claude', writeFile: { path: 'a.txt', content: 'claude\n' } },
    });
    await x.answer(x.codex.id, {
      ok: { reply: 'By Codex', writeFile: { path: 'a.txt', content: 'codex\n' } },
    });
    const branches = async () => [await branchOf(d.chat.id), await branchOf(second)];
    const before = await branches();

    const kept = await x.client.keepChat(second, { as: x.adam });
    expect(kept.chat.kept).toBe(true);
    expect(kept.set!.map((m) => m.kept)).toEqual([false, true]);
    const left = await x.client.getChat(d.chat.id);
    expect(left.chat.kept).toBe(false);
    // Still readable, with its answer and its branch.
    expect(left.entries.some((e) => e.type === 'answer')).toBe(true);
    expect(await branches()).toEqual(before);
    expect(git('show', `${before[0]}:a.txt`)).toBe('claude\n');
    expect(git('show', `${before[1]}:a.txt`)).toBe('codex\n');
    expect((await x.client.listChats()).map((c) => c.id)).toContain(d.chat.id);
    // They may change their mind.
    const back = await x.client.keepChat(d.chat.id, { as: x.adam });
    expect(back.set!.map((m) => m.kept)).toEqual([true, false]);
  });

  it('only its person keeps one, and only a chat of a set', async () => {
    x = await twoAis();
    const d = await x.start(TEXT, { agentId: x.claude.id, alsoAgentIds: [x.codex.id] });
    await expect(x.client.keepChat(d.chat.id, { as: x.maya })).rejects.toMatchObject({
      status: 403,
    });
    const alone = await x.start('Something else entirely', { agentId: x.claude.id });
    expect(alone.set).toBeUndefined();
    await expect(x.client.keepChat(alone.chat.id, { as: x.adam })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('refuses an AI twice, an AI of somebody else, and several AIs without a repository', async () => {
    x = await twoAis();
    const start = (more: object) =>
      x.client.startChat({ as: x.adam, project: 'shop', text: TEXT, ...more });
    await expect(
      start({ repository: REPO, agentId: x.claude.id, alsoAgentIds: [x.claude.id] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      start({ repository: REPO, agentId: x.claude.id, alsoAgentIds: [x.mayaBot.id] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(start({ agentId: x.claude.id, alsoAgentIds: [x.codex.id] })).rejects.toMatchObject(
      { status: 400 },
    );
    await expect(start({ repository: REPO, alsoAgentIds: [x.codex.id] })).rejects.toMatchObject({
      status: 400,
    });
    // Nothing was begun by any of them.
    expect(await x.runs()).toEqual([]);
    expect(await x.client.listChats()).toEqual([]);
  });
});

describe('overlaps and a set', () => {
  it('the chats of one set are not told of each other', async () => {
    x = await twoAis();
    await x.start(TEXT, { agentId: x.claude.id, alsoAgentIds: [x.codex.id] });
    const first = await x.answer(x.claude.id);
    expect(first).toContain(TEXT);
    expect(first).not.toContain(OWN);
    const second = await x.answer(x.codex.id);
    expect(second).not.toContain(OWN);
  });

  it('two chats of the person that are no set are told of each other, as before', async () => {
    x = await twoAis();
    await x.start(TEXT, { agentId: x.claude.id });
    await x.start(TEXT, { agentId: x.codex.id });
    await x.answer(x.claude.id);
    expect(await x.answer(x.codex.id)).toContain(OWN);
  });

  it("a teammate's chat on the same thing still meets every chat of the set", async () => {
    x = await twoAis();
    const d = await x.start(TEXT, { agentId: x.claude.id, alsoAgentIds: [x.codex.id] });
    const hers = await x.client.startChat({
      ...{ as: x.maya, project: 'shop', repository: REPO, text: TEXT },
    });
    const mine = await x.client.getChat(d.chat.id);
    expect(mine.overlaps).toMatchObject([{ chatId: hers.chat.id, ownerName: 'maya' }]);
    const other = await x.client.getChat(d.set![1]!.chatId);
    expect(other.overlaps).toMatchObject([{ chatId: hers.chat.id, ownerName: 'maya' }]);
    const theirs = (await x.client.getChat(hers.chat.id)).overlaps!;
    expect(theirs.map((o) => o.chatId).sort()).toEqual(d.set!.map((m) => m.chatId).sort());
  });
});
