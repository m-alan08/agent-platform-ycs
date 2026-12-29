/**
 * What a test that an agent wrote can do beyond its own processes and files (macOS): nothing, also
 * not by asking a program outside to do it. Such a program could rewrite the record of provider calls,
 * the checks of the acceptance experiment or anything else of its owner.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTests } from '../packages/client/src/runtime';

let root: string;
let dir: string;
beforeEach(() => {
  // Short: the path of a socket has at most 104 characters.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-x-')));
  dir = join(root, 'work');
  mkdirSync(dir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Runs `program` as the allowlisted test of a commit. */
async function asTest(program: string) {
  writeFileSync(join(dir, 'check.js'), program);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
      ...{ cwd: dir, encoding: 'utf8' as const },
    }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'work');
  const r = await runTests('unit', [process.execPath, 'check.js'], {
    ...{ dir, baseCommit: git('rev-parse', 'HEAD'), baseRef: 'main', reused: false },
  });
  expect(r.sandboxed).toBe(true);
  return r;
}

describe.runIf(process.platform === 'darwin')('a sandboxed test', () => {
  it('ends no process but its own', async () => {
    const other = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
    try {
      const r = await asTest(`
        const own = require('node:child_process').spawn('/bin/sleep', ['60'], { detached: true });
        try { process.kill(${other.pid}, 'SIGKILL'); console.log('sent'); } catch (e) { console.log(e.code); }
        process.kill(-own.pid, 'SIGKILL');
        own.on('exit', (_, by) => console.log('own ended by', by));
      `);
      expect(r.outputTail).toContain('EPERM');
      expect(r.outputTail).toContain('own ended by SIGKILL');
      expect(r.exitCode).toBe(0);
      await new Promise((done) => setTimeout(done, 200));
      expect([other.exitCode, other.signalCode]).toEqual([null, null]);
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('talks to no program outside through its socket, and to its own as before', async () => {
    let asked = 0;
    const server = createServer((c) => {
      asked++;
      c.end('at your service');
    });
    const path = join(root, 'out.sock');
    await new Promise<void>((ready) => server.listen(path, ready));
    try {
      const r = await asTest(`
        const net = require('node:net');
        const ask = (path) => new Promise((done) =>
          net.connect(path).on('data', (d) => done(String(d))).on('error', (e) => done(e.code)));
        const own = require('node:path').join(process.env.TMPDIR, 'o.sock');
        const server = net.createServer((c) => c.end('mine')).listen(own, async () => {
          console.log('outside:', await ask(${JSON.stringify(path)}));
          console.log('own:', await ask(own));
          server.close();
        });
      `);
      expect(r.outputTail).toContain('outside: EPERM');
      expect(r.outputTail).toContain('own: mine');
      expect(asked).toBe(0);
    } finally {
      server.close();
    }
  });

  it('has no application started that would run without these limits', async () => {
    const mark = join(root, 'escaped');
    const app = join(dir, 'Helper.app', 'Contents');
    mkdirSync(join(app, 'MacOS'), { recursive: true });
    writeFileSync(
      join(app, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>helper</string>
<key>CFBundleIdentifier</key><string>invalid.ycs.test.${process.pid}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>
`,
    );
    writeFileSync(join(app, 'MacOS', 'helper'), `#!/bin/sh\necho yes > '${mark}'\n`, {
      mode: 0o755,
    });
    const r = await asTest(`
      const { spawnSync } = require('node:child_process');
      const o = spawnSync('/usr/bin/open', ['-g', '-j', ${JSON.stringify(join(dir, 'Helper.app'))}]);
      console.log('open ended with', o.status);
    `);
    expect(r.outputTail).toMatch(/open ended with [1-9]/);
    await new Promise((done) => setTimeout(done, 2000));
    expect(existsSync(mark) && readFileSync(mark, 'utf8')).toBe(false);
  });
});
