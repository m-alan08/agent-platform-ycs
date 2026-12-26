/** (1.17.0) Code for programs that have the internet themselves: run by us, in a lock without it. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeTool, canLockIn, runLocked } from '../packages/client/src/runtime';

const locks = await canLockIn();
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'ycs-code-test-'));
  for (const d of ['run/.git', 'out', 'files', 'other'])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'files', 'in'), 'in');
  writeFileSync(join(root, 'other', 'secret'), 'secret');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const place = () => ({
  lock: {
    read: [join(root, 'files')],
    write: [join(root, 'run'), join(root, 'out')],
    keep: [join(root, 'run', '.git')],
  },
  cwd: join(root, 'run'),
  root,
});

describe.skipIf(!locks)('a command (E20)', () => {
  it('reads and writes the chat’s folders, and nothing else', async () => {
    const ok = await runLocked('cat ../files/in; echo a > a; echo b > ../out/b; cat a', place());
    expect(ok).toEqual({ code: 0, output: 'ina\n' });
    expect(readFileSync(join(root, 'out', 'b'), 'utf8')).toBe('b\n');
    for (const bad of [
      `cat ${root}/other/secret`,
      'echo x > .git/x',
      'echo x > ../files/in',
      'test -n "$(ls -A ~root 2>/dev/null)"',
    ])
      expect((await runLocked(bad, place())).code, bad).not.toBe(0);
  });
  it.runIf(process.platform === 'darwin')('uses devices and a terminal of its own', async () => {
    const devices =
      'head -c 4 /dev/urandom | wc -c; echo in | cat /dev/stdin; echo out > /dev/null';
    const r = await runLocked(
      `${devices}; script -q /dev/null test -t 1 > /dev/null && echo tty`,
      place(),
    );
    expect(r.code, r.output).toBe(0);
    expect(r.output.trim().split(/\s+/)).toEqual(['4', 'in', 'tty']);
  });
  it('has no internet and not even this computer’s own servers', async () => {
    const net = `node -e "require('net').connect(PORT,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(7))"`;
    const tool = new CodeTool();
    const { mcp } = await tool.for(place());
    const r = await runLocked(net.replace('PORT', new URL(mcp.url).port), place());
    await tool.close();
    expect(r.code).toBe(7);
  });
  it('ends in time, with all that it started, and says only so much', async () => {
    const t = Date.now();
    const r = await runLocked('sleep 20 & sleep 20', place(), { seconds: 1 });
    expect(r).toEqual({ code: null, output: 'stopped after 1 s' });
    expect(Date.now() - t).toBeLessThan(8000);
    expect((await runLocked('yes', place(), { seconds: 1 })).output.length).toBeLessThan(31_000);
  });
});

describe('the tool that a program is given', () => {
  const call = (
    mcp: { url: string; headers: Array<{ name: string; value: string }> },
    body: object,
    more = {},
  ) =>
    fetch(mcp.url, {
      method: 'POST',
      headers: { ...Object.fromEntries(mcp.headers.map((h) => [h.name, h.value])), ...more },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
    });
  const run = {
    method: 'tools/call',
    params: { name: 'run_command', arguments: { command: 'echo hi > hi; cat hi' } },
  };

  it('answers only who has the key, and only while an answer runs', async () => {
    const tool = new CodeTool();
    const { mcp, during, after, end } = await tool.for(place());
    expect((await call({ ...mcp, headers: [] }, run)).status).toBe(401);
    expect((await call(mcp, run, { origin: 'https://evil.example' })).status).toBe(401);
    expect(await (await call(mcp, { method: 'tools/list' })).json()).toMatchObject({
      result: { tools: [{ name: 'run_command' }] },
    });
    expect(await (await call(mcp, run)).json()).toHaveProperty('error');
    expect(existsSync(join(root, 'run', 'hi'))).toBe(false);
    const ran: string[] = [];
    during({ signal: new AbortController().signal, onRun: (c) => ran.push(c) });
    if (locks)
      expect(await (await call(mcp, run)).json()).toMatchObject({
        result: { content: [{ text: 'hi\n\n[exit 0]' }], isError: false },
      });
    expect(ran).toEqual(locks ? ['echo hi > hi; cat hi'] : []);
    if (locks) {
      // What still runs when the answer has ended is stopped, and gone before the next one.
      const long = call(mcp, {
        ...run,
        params: {
          name: 'run_command',
          arguments: { command: 'sleep 1; sleep 20; echo late > late' },
        },
      });
      await vi.waitFor(() => expect(ran).toHaveLength(2));
      const t = Date.now();
      await after();
      expect(Date.now() - t).toBeLessThan(8000);
      expect(await (await long).text()).toContain('stopped');
    }
    await after();
    expect(await (await call(mcp, run)).json()).toHaveProperty('error');
    end();
    expect((await call(mcp, run)).status).toBe(401);
    await tool.close();
    await expect(call(mcp, run)).rejects.toThrow();
  });
});

describe.runIf(locks && process.platform === 'linux' && existsSync('/run'))('the lock', () => {
  it('has no sockets of programs outside', async () => {
    expect((await runLocked('ls -A /run', place())).output.trim()).toBe('');
  });
});
