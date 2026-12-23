import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-admin-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const admin = (db: string, ...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', join(__dirname, '..', 'src', 'admin.ts'), ...args],
      { env: { ...process.env, YCS_ISOLATED: '1', YCS_DB: db } },
      (e, stdout, stderr) => resolve({ code: e ? Number(e.code ?? 1) : 0, out: stdout + stderr }),
    );
  });

it('does not create a database where there is none, except for init', async () => {
  const wrong = join(dir, 'wrong-path.sqlite');
  const r = await admin(wrong, 'members');
  expect(r.code).toBe(1);
  expect(r.out).toContain('no database');
  expect(existsSync(wrong)).toBe(false);
});

it('refuses a mistyped role, lifetime or command', async () => {
  const db = join(dir, 'a.sqlite');
  expect((await admin(db, 'init', '--workspace', 'w', '--owner', 'alan')).code).toBe(0);
  const role = await admin(db, 'invite', '--role', 'ownr');
  expect(role).toMatchObject({ code: 1 });
  expect(role.out).toContain('--role must be member, manager or owner');
  for (const hours of ['abc', '-5', '0']) {
    const r = await admin(db, 'invite', `--hours=${hours}`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('--hours must be');
    expect(r.out).not.toContain('    at ');
  }
  expect((await admin(db, 'membres')).code).toBe(1);
  expect((await admin(db, 'invite', '--role', 'owner', '--hours', '1')).out).toContain('(owner)');
});
