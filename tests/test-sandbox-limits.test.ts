/**
 * The macOS profile for tests that an agent wrote: which rules it has, in an order that makes them
 * count, and that ordinary tests still run under them. The rules are read on every system, since CI
 * runs the tests on Linux.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTests, sandboxProfile } from '../packages/client/src/runtime';

describe('the rules for a sandboxed test', () => {
  const rules = sandboxProfile('/w/tree', '/w/tmp', ['/w/node']).split('\n');
  /** Every rule about `what` or a part of it, in order: the last one that fits decides. */
  const about = (...what: string[]) =>
    rules.filter((r) => what.includes(/^\((?:allow|deny) ([^ )]+)/.exec(r)?.[1] ?? ''));

  it('allow what they name, and close everything else of its kind', () => {
    expect(rules.slice(0, 2)).toEqual(['(version 1)', '(allow default)']);
    expect(about('mach-lookup', 'mach*')).toEqual([
      '(deny mach-lookup)',
      '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.notification_center") (global-name "com.apple.logd"))',
    ]);
    expect(about('network*', 'network-outbound')).toEqual([
      '(deny network*)',
      '(allow network* (local unix))',
      '(deny network-outbound (remote unix-socket))',
      '(allow network-outbound (remote unix-socket (subpath "/w/tree")) (remote unix-socket (subpath "/w/tmp")))',
    ]);
    expect(about('signal')).toEqual(['(deny signal)', '(allow signal (target same-sandbox))']);
  });

  it('keep the arguments and environment of other programs from it', () => {
    // Either of these alone leaves them readable.
    expect(rules.filter((r) => r.includes('process-info'))).toEqual([
      '(deny process-info*)',
      '(allow process-info* (target same-sandbox))',
    ]);
    expect(rules.filter((r) => r.includes('sysctl'))).toEqual([
      '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    ]);
  });

  it('open the devices that programs need, and no disk or terminal', () => {
    const reads = rules.filter((r) => r.startsWith('(allow file-read* '));
    const devices = reads.flatMap(
      (r) => r.match(/\((?:literal|subpath|regex) [^)]*\/dev[^)]*\)/g) ?? [],
    );
    expect(devices).toEqual([
      '(literal "/dev")',
      '(subpath "/dev/fd")',
      ...['null', 'zero', 'random', 'urandom', 'tty', 'stdin', 'stdout', 'stderr'].map(
        (d) => `(literal "/dev/${d}")`,
      ),
      ...['dtracehelper', 'autofs_nowait'].map((d) => `(literal "/dev/${d}")`),
    ]);
  });

  it.each(['lsopen', 'appleevent-send', 'job-creation', 'mach-register'])(
    'close %s without exception',
    (what) => expect(about(what)).toEqual([`(deny ${what})`]),
  );

  it('open nothing again further down', () => {
    const allowed = rules.filter((r) => r.startsWith('(allow ')).map((r) => r.split(/[ )]/)[1]);
    expect(new Set(allowed)).toEqual(
      new Set([
        ...['default', 'network*', 'network-outbound', 'mach-lookup', 'signal', 'process-info*'],
        ...['file-write*', 'file-read*', 'file-read-metadata'],
      ]),
    );
  });
});

describe.runIf(process.platform === 'darwin')('an ordinary test in the sandbox', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-limits-')));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs these files as the allowlisted test of a commit. */
  async function run(files: Record<string, string>, ...args: string[]) {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...a], {
        ...{ cwd: dir, encoding: 'utf8' as const },
      }).trim();
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'work');
    const r = await runTests('unit', [process.execPath, ...args], {
      ...{ dir, baseCommit: git('rev-parse', 'HEAD'), baseRef: 'main', reused: false },
    });
    expect(r.sandboxed).toBe(true);
    return r;
  }

  it('uses files, devices, threads, programs and sockets of its own', async () => {
    const r = await run(
      {
        'test/own.test.js': `
          const { test } = require('node:test');
          const assert = require('node:assert');
          const { execFileSync, spawn } = require('node:child_process');
          const { once } = require('node:events');
          const { readFileSync, writeFileSync } = require('node:fs');
          const net = require('node:net');
          const { join } = require('node:path');
          const { Worker } = require('node:worker_threads');
          const own = (name) => join(process.env.TMPDIR, name);
          test('files', () => {
            writeFileSync(own('a'), 'kept');
            assert.equal(readFileSync(own('a'), 'utf8'), 'kept');
          });
          test('devices', () => {
            const sh = 'head -c 4 /dev/urandom | wc -c; echo in | cat /dev/stdin <(echo sub) 2>/dev/null';
            const out = execFileSync('/bin/bash', ['-c', sh]).toString();
            assert.deepEqual(out.trim().split(/\\s+/), ['4', 'in', 'sub']);
          });
          test('a program', () => {
            assert.equal(execFileSync('/bin/sh', ['-c', 'echo ran']).toString(), 'ran\\n');
          });
          test('a thread', async () => {
            const w = new Worker('require("worker_threads").parentPort.postMessage(7)', { eval: true });
            assert.deepEqual(await once(w, 'message'), [7]);
          });
          test('ending its own program', async () => {
            const child = spawn('/bin/sleep', ['60']);
            child.kill();
            assert.deepEqual(await once(child, 'exit'), [null, 'SIGTERM']);
          });
          test('its own socket', async () => {
            const server = net.createServer((c) => c.end('hello')).listen(own('s'));
            await once(server, 'listening');
            assert.equal(String(await once(net.connect(own('s')), 'data')), 'hello');
            server.close();
          });
        `,
      },
      '--test',
    );
    expect(r).toMatchObject({ exitCode: 0, passed: 6, failed: 0 });
  });

  it('that fails is reported as failed', async () => {
    const r = await run(
      {
        'test/bad.test.js':
          "require('node:test').test('sum', () => require('node:assert').equal(1 + 1, 3));\n",
      },
      '--test',
    );
    expect(r).toMatchObject({ passed: 0, failed: 1 });
    expect(r.exitCode).not.toBe(0);
  });
});
