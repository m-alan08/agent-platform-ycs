/** `ycs start`: what runs, that it is started again, and what macOS is given. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closedAtLogin, keepRunning, localAis, loginItem } from '../packages/client/src/start';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'ycs-start-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const API = 'http://127.0.0.1:4317/v1';
const save = (name: string, session: unknown) =>
  writeFileSync(join(dir, name), typeof session === 'string' ? session : JSON.stringify(session));

describe('the AIs of this computer', () => {
  it('are those registered for this server, each once', () => {
    save('a.json', { provider: 'claude-code', apiUrl: API, agentId: 'a' });
    save('again.json', { provider: 'claude-code', apiUrl: API, agentId: 'a' });
    save('b.json', { provider: 'codex', apiUrl: API, agentId: 'b' });
    save('other-server.json', { provider: 'codex', apiUrl: 'https://x.example/v1', agentId: 'c' });
    save('no-worker.json', { provider: 'other', apiUrl: API, agentId: 'd' });
    save('z-grok.json', { provider: 'other', app: 'grok', apiUrl: API, agentId: 'e' });
    save('z-cursor.json', { provider: 'other', app: 'cursor', apiUrl: API, agentId: 'f' });
    save('damaged.json', '{');
    save('notes.txt', 'x');
    expect(localAis(API, dir).map((ai) => [ai.executor, ai.session.agentId])).toEqual([
      ['claude', 'a'],
      ['codex', 'b'],
      ['cursor', 'f'],
      ['grok', 'e'],
    ]);
    expect(localAis(API, join(dir, 'missing'))).toEqual([]);
  });
});

describe('keeping it running', () => {
  const part = (name: string, code: string) => ({ name, args: ['-e', code], cwd: dir });
  const count = (file: string) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').length : 0;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
    expect(ok()).toBe(true);
  };

  it('starts again what stops, leaves the rest alone, and stops all at the end', async () => {
    const ac = new AbortController();
    const log: string[] = [];
    const add = (f: string) => `require('fs').appendFileSync('${f}', 'x');`;
    const over = keepRunning(
      [
        part('dies', add('dies') + 'process.exit(3)'),
        part(
          'stays',
          add('stays') +
            `process.on('SIGTERM',()=>{${add('ended')}process.exit()});setInterval(()=>{},1e3)`,
        ),
      ],
      { signal: ac.signal, log: (l) => log.push(l), firstWaitMs: 10 },
    );
    await until(() => count('dies') >= 3 && count('stays') === 1);
    ac.abort();
    await over;
    expect([count('stays'), count('ended')]).toEqual([1, 1]);
    expect(log[0]).toBe('dies stopped (3); starting it again');
    const died = count('dies');
    await new Promise((r) => setTimeout(r, 150));
    expect(count('dies')).toBe(died);
  });

  it('waits while somebody else already runs it', async () => {
    const ac = new AbortController();
    let free = false;
    const over = keepRunning(
      [
        {
          ...part('server', `require('fs').appendFileSync('server', 'x');setInterval(()=>{},1e3)`),
          when: () => Promise.resolve(free),
        },
      ],
      { signal: ac.signal, log: () => {}, lookMs: 10 },
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(count('server')).toBe(0);
    free = true;
    await until(() => count('server') === 1);
    ac.abort();
    await over;
  });
});

describe('starting with the Mac', () => {
  it('names full paths, and no text can break out of the file', () => {
    const item = loginItem({ node: '/n/node', root: '/Users/a/R&D <x>', path: '/a:/b', log: '/l' });
    expect(item).toContain(
      '<array><string>/n/node</string><string>/Users/a/R&amp;D &lt;x&gt;/packages/client/bin/ycs.mjs</string><string>start</string></array>',
    );
    expect(item).toContain('<key>PATH</key><string>/a:/b</string>');
    expect(item).toMatch(/<key>RunAtLoad<\/key><true\/>\s*<key>KeepAlive<\/key><true\/>/);
  });

  it('knows the folders macOS keeps closed', () => {
    expect(closedAtLogin('/Users/a/Documents/agentycs', '/Users/a')).toBe(true);
    expect(closedAtLogin('/Users/a/Desktop', '/Users/a')).toBe(true);
    expect(closedAtLogin('/Users/a/agentycs', '/Users/a')).toBe(false);
    expect(closedAtLogin('/Users/a/Documents2/agentycs', '/Users/a')).toBe(false);
  });
});
