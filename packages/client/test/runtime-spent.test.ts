/** What runs used, kept on this computer until the server has it. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpentHere } from '../src/runtime/spent';

let dir: string;
beforeEach(() => void (dir = join(mkdtempSync(join(tmpdir(), 'ycs-spent-')), 'spent')));
afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

const files = () => readdirSync(dir);
/** A server that takes everything, or what `answer` says. */
const server = (answer: (runId: string) => void = () => {}) => {
  const heard: Array<[string, number | undefined]> = [];
  return {
    heard,
    send: (runId: string, it: { usage: { tokens?: number } }) => {
      answer(runId);
      heard.push([runId, it.usage.tokens]);
      return Promise.resolve();
    },
  };
};
const AWAY = new Error('away');
const isAway = (e: unknown) => e === AWAY;

describe('what a run used, kept on this computer', () => {
  it('is told by the next worker of the same agent, once', async () => {
    new SpentHere(dir, 'agt_a').attempt('run_1', 'token-1').keep({ tokens: 7 });
    const s = server();
    await new SpentHere(dir, 'agt_b').tell(s.send, isAway);
    expect(s.heard).toEqual([]);
    const next = new SpentHere(dir, 'agt_a');
    await next.tell(s.send, isAway);
    await next.tell(s.send, isAway);
    expect(s.heard).toEqual([['run_1', 7]]);
    expect(files()).toEqual([]);
  });

  it('holds no lease, and is for this person only', () => {
    new SpentHere(dir, 'agt_a').attempt('run_1', 'token-1').keep({ tokens: 7 });
    const [name] = files();
    expect(name + readFileSync(join(dir, name!), 'utf8')).not.toContain('token-1');
    expect(statSync(join(dir, name!)).mode & 0o777).toBe(0o600);
  });

  it('is left to the answer under way here, and told when that lost its run', async () => {
    const here = new SpentHere(dir, 'agt_a');
    const attempt = here.attempt('run_1', 'token-1');
    attempt.keep({ tokens: 7 });
    const s = server();
    await here.tell(s.send, isAway);
    expect(s.heard).toEqual([]);
    attempt.over();
    await here.tell(s.send, isAway);
    expect(s.heard).toEqual([['run_1', 7]]);
  });

  it('is there for the next attempt, each on top of the ones before', () => {
    const at = (token: string) => new SpentHere(dir, 'agt_a').attempt('run_1', token);
    expect(at('token-1').before()).toBeUndefined();
    at('token-1').keep({ tokens: 7, steps: 1 });
    at('token-2').keep({ tokens: 9 });
    new SpentHere(dir, 'agt_a').attempt('run_2', 'token-3').keep({ tokens: 100 });
    expect(at('token-4').before()).toEqual({ tokens: 9, steps: 1 });
  });

  it('stays while the server is away, and is told later', async () => {
    const here = new SpentHere(dir, 'agt_a');
    for (const run of ['run_1', 'run_2']) {
      const attempt = here.attempt(run, 'token');
      attempt.keep({ tokens: 7 });
      attempt.over();
    }
    let tries = 0;
    const away = server(() => {
      tries++;
      throw AWAY;
    });
    await here.tell(away.send, isAway);
    expect(tries).toBe(1); // nobody answers the other one either
    expect(files()).toHaveLength(2);
    const back = server();
    await here.tell(back.send, isAway);
    expect(back.heard.map(([run]) => run).sort()).toEqual(['run_1', 'run_2']);
    expect(files()).toEqual([]);
  });

  it('that the server does not take stays, is not sent over and over, and holds up no other', async () => {
    const here = new SpentHere(dir, 'agt_a');
    for (const run of ['run_1', 'run_2']) {
      const attempt = here.attempt(run, 'token');
      attempt.keep({ tokens: 7 });
      attempt.over();
    }
    let refused = 0;
    const s = server((run) => {
      if (run !== 'run_1') return;
      refused++;
      throw new Error('404');
    });
    await here.tell(s.send, isAway);
    await here.tell(s.send, isAway);
    expect(refused).toBe(1);
    expect(s.heard).toEqual([['run_2', 7]]);
    // The next attempt still has it, and the next worker asks once more.
    expect(new SpentHere(dir, 'agt_a').attempt('run_1', 'token-2').before()).toEqual({ tokens: 7 });
    await new SpentHere(dir, 'agt_a').tell(s.send, isAway);
    expect(refused).toBe(2);
  });

  it('is not lost when another worker writes down more as this one tells it', async () => {
    const other = new SpentHere(dir, 'agt_a').attempt('run_1', 'token-1');
    other.keep({ tokens: 7 });
    const s = server(() => s.heard.length || other.keep({ tokens: 9 }));
    const here = new SpentHere(dir, 'agt_a');
    await here.tell(s.send, isAway);
    await here.tell(s.send, isAway);
    expect(s.heard).toEqual([
      ['run_1', 7],
      ['run_1', 9],
    ]);
    expect(files()).toEqual([]);
  });

  it('goes after a month in which no server took it', () => {
    const here = new SpentHere(dir, 'agt_a');
    here.tidy(); // nothing was ever kept
    for (const run of ['run_1', 'run_2']) here.attempt(run, 'token').keep({ tokens: 7 });
    const old = files().find((n) => n.includes('run_1'))!;
    const then = new Date(Date.now() - 31 * 24 * 3_600_000);
    utimesSync(join(dir, old), then, then);
    here.tidy();
    expect(files()).toEqual([files().find((n) => n.includes('run_2'))]);
  });
});
