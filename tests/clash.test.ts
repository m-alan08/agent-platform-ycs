/**
 * What two chats' branches do to each other. Every case is a real repository; the ones that must stay
 * quiet matter as much as the ones that are found.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Clash, clashLine, clashesBetween } from '../packages/client/src/runtime';

let dir: string;
let step = 0;
const g = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
/** Null: the file goes. */
type Files = Record<string, string | null>;
function commit(files: Files) {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) g('rm', '-q', path);
    else {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }
  g('add', '-A');
  g('commit', '-qm', `Step ${++step}`, '--allow-empty');
}
const branch = (name: string, files: Files, from = 'main') => {
  g('checkout', '-q', '-b', name, from);
  commit(files);
  g('checkout', '-q', 'main');
};
const lines = (n: number, change: Record<number, string> = {}) =>
  Array.from({ length: n }, (_, i) => change[i + 1] ?? `line number ${i + 1} of this file`).join(
    '\n',
  ) + '\n';

const PRICE = `export function priceOf(cart) {\n  return cart.items.length * 2;\n}\n`;
const BASE: Files = {
  'src/long.ts': lines(60),
  'src/price.ts': `${PRICE}\nexport const TAX_RATE_DEFAULT = 0.2;\n`,
  'src/shop.ts': `import { priceOf } from './price';\nexport const totalOf = (c) => priceOf(c);\n`,
  'src/api.ts': `export function serve(app) {\n  app.get('/v1/users/list', listUsers);\n}\n`,
  'db/0001_start.sql': 'create table users (id int);\n',
  'package.json': `${JSON.stringify({ name: 'shop', dependencies: { zod: '4.0.0', left: '1.0.0' } }, null, 2)}\n`,
  'pnpm-lock.yaml': lines(30),
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-clash-'));
  g('init', '-q', '-b', 'main');
  commit(BASE);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const between = (trunk = 'main') => clashesBetween(dir, { trunk, a: 'a', b: 'b' });
const short = (all: Clash[]) => all.map((c) => [c.kind, c.path, c.other, c.name].filter(Boolean));
async function found(a: Files, b: Files) {
  branch('a', a);
  branch('b', b);
  return short(await between());
}

describe('what git itself cannot merge', () => {
  it('is found by git alone, whatever program its person merges such files with', async () => {
    const ran = join(dir, '.git', 'ran');
    commit({
      '.gitattributes': 'src/*.ts merge=Own.One filter=lines\n*.png merge=Own.One\n',
      'a.png': 'a\0a',
    });
    branch('a', { 'src/long.ts': lines(60, { 10: 'one way to do it' }), 'a.png': 'b\0b' });
    branch('b', { 'src/long.ts': lines(60, { 10: 'another way to do it' }), 'a.png': 'c\0c' });
    branch('c', { 'src/long.ts': lines(60, { 40: 'far from the other' }) });
    // What everybody has went on as well.
    commit({ 'src/long.ts': lines(60, { 55: 'far from both' }) });
    g('config', 'merge.Own.One.driver', `touch '${ran}'; exit 0`);
    g('config', 'merge.renormalize', 'true');
    for (const k of ['clean', 'smudge']) g('config', `filter.lines.${k}`, `touch '${ran}'; cat`);
    expect(short(await between())).toEqual([
      ['lines', 'a.png'],
      ['lines', 'src/long.ts'],
    ]);
    expect(short(await clashesBetween(dir, { trunk: 'main', a: 'a', b: 'c' }))).toEqual([
      ['same_file', 'src/long.ts'],
    ]);
    expect(existsSync(ran)).toBe(false);
  });

  it('the same lines', async () => {
    expect(
      await found(
        { 'src/long.ts': lines(60, { 10: 'one way to do it' }) },
        { 'src/long.ts': lines(60, { 10: 'another way to do it' }) },
      ),
    ).toEqual([['lines', 'src/long.ts']]);
  });
  it('a file that one changed and the other one removed', async () => {
    expect(
      await found({ 'src/long.ts': lines(60, { 10: 'better' }) }, { 'src/long.ts': null }),
    ).toEqual([['removed_file', 'src/long.ts']]);
  });
  it('a new file of the same name', async () => {
    expect(
      await found({ 'src/date.ts': 'export const x = 1;\n' }, { 'src/date.ts': 'let y = 2;\n' }),
    ).toEqual([['same_new_file', 'src/date.ts']]);
  });
  it('says so when it has another name by now', async () => {
    expect(
      await found(
        { 'src/long.ts': null, 'src/renamed.ts': lines(60, { 10: 'one way to do it' }) },
        { 'src/long.ts': lines(60, { 10: 'another way to do it' }) },
      ),
    ).toEqual([['lines', 'src/renamed.ts', 'src/long.ts']]);
  });
});

describe('what merges by itself and is a clash all the same', () => {
  it('the same work done twice, in the same file', async () => {
    const fix = { 'src/long.ts': lines(60, { 10: 'the very same repair of it' }) };
    expect(await found(fix, fix)).toEqual([['same_change', 'src/long.ts']]);
  });
  it('the same new file under two names', async () => {
    const text = `export const twoDigits = (n: number) => String(n).padStart(2, '0');\n`;
    expect(await found({ 'src/pad.ts': text }, { 'lib/pad.ts': text })).toEqual([
      ['same_change', 'src/pad.ts', 'lib/pad.ts'],
    ]);
  });
  it('the same helper written twice, each in its own way', async () => {
    expect(
      await found(
        {
          'src/a/date.ts': `export function formatDate(d: Date) {\n  return d.toISOString();\n}\n`,
        },
        {
          'src/b/when.ts': `export const formatDate = (x) => new Intl.DateTimeFormat().format(x);\n`,
        },
      ),
    ).toEqual([['same_name', 'src/a/date.ts', 'src/b/when.ts', 'formatDate']]);
  });
  it('a function that one renamed and the other one began to use', async () => {
    const renamed = {
      'src/price.ts': BASE['src/price.ts']!.replace('priceOf', 'costOf'),
      'src/shop.ts': BASE['src/shop.ts']!.replaceAll('priceOf', 'costOf'),
    };
    const uses = { 'src/bill.ts': `import { priceOf } from './price';\nsend(priceOf(cart));\n` };
    expect(await found(renamed, uses)).toEqual([
      ['gone_name', 'src/price.ts', 'src/bill.ts', 'priceOf'],
    ]);
  });
  it('and the other way round', async () => {
    const uses = { 'src/bill.ts': `import { priceOf } from './price';\nsend(priceOf(cart));\n` };
    const renamed = { 'src/price.ts': BASE['src/price.ts']!.replace('priceOf', 'costOf') };
    expect(await found(uses, renamed)).toEqual([
      ['gone_name', 'src/bill.ts', 'src/price.ts', 'priceOf'],
    ]);
  });
  it('a function that needs something more now', async () => {
    const more = {
      'src/price.ts': BASE['src/price.ts']!.replace('priceOf(cart)', 'priceOf(cart, currency)'),
    };
    const uses = { 'src/bill.ts': `import { priceOf } from './price';\nsend(priceOf(cart));\n` };
    expect(await found(more, uses)).toEqual([
      ['changed_name', 'src/price.ts', 'src/bill.ts', 'priceOf'],
    ]);
  });
  it('an address of the server that is gone', async () => {
    expect(
      await found(
        { 'src/api.ts': BASE['src/api.ts']!.replace('/v1/users/list', '/v2/people') },
        { 'web/users.ts': `const all = await fetch('/v1/users/list');\n` },
      ),
    ).toEqual([['gone_name', 'src/api.ts', 'web/users.ts', '/v1/users/list']]);
  });
  // What a real AI did when it was told to move an address: the old one says "not found".
  it('an address that still answers, but something else', async () => {
    expect(
      await found(
        {
          'src/api.ts': BASE['src/api.ts']!.replace(
            `app.get('/v1/users/list', listUsers);`,
            `app.get('/v2/people', listUsers);\n  app.all('/v1/users/list', notFound);`,
          ),
        },
        { 'web/users.ts': `const all = await fetch('/v1/users/list');\n` },
      ),
    ).toEqual([['changed_name', 'src/api.ts', 'web/users.ts', '/v1/users/list']]);
  });
  it('a setting that is gone', async () => {
    expect(
      await found(
        { 'src/price.ts': PRICE },
        { 'src/tax.ts': `import { TAX_RATE_DEFAULT } from './price';\nuse(TAX_RATE_DEFAULT);\n` },
      ),
    ).toEqual([['gone_name', 'src/price.ts', 'src/tax.ts', 'TAX_RATE_DEFAULT']]);
  });
  it('two database steps with one number', async () => {
    expect(
      await found(
        { 'db/0002_add_email.sql': 'alter table users add email text;\n' },
        { 'db/0002_add_phone.sql': 'alter table users add phone text;\n' },
      ),
    ).toEqual([['same_number', 'db/0002_add_email.sql', 'db/0002_add_phone.sql', '0002']]);
  });
  it('two database steps after the same one', async () => {
    const step = (id: string) => `revision = '${id}'\ndown_revision = 'abc123'\n`;
    expect(
      await found({ 'alembic/f1_email.py': step('f1') }, { 'alembic/e9_phone.py': step('e9') }),
    ).toEqual([['same_number', 'alembic/f1_email.py', 'alembic/e9_phone.py', 'abc123']]);
  });
  it('two versions of one package, and only that', async () => {
    const pkg = (d: object) => `${JSON.stringify({ name: 'shop', dependencies: d }, null, 2)}\n`;
    const all = await found(
      { 'package.json': pkg({ zod: '4.1.0', left: '1.0.0' }), 'pnpm-lock.yaml': lines(31) },
      { 'package.json': pkg({ zod: '4.2.0', left: '1.0.0' }), 'pnpm-lock.yaml': lines(32) },
    );
    expect(all).toContainEqual(['dependency', 'package.json', 'zod']);
    expect(all.flat()).not.toContain('pnpm-lock.yaml');
  });
  it('names that differ in capital letters only', async () => {
    // Written past the disk, which on a Mac would keep one of the two.
    branch('a', { 'ui/Button.tsx': 'export const one = <button>one of them</button>;\n' });
    branch('b', { 'ui/button.tsx': 'export const two = <button>another one</button>;\n' });
    expect(short(await between())).toEqual([['letter_case', 'ui/Button.tsx', 'ui/button.tsx']]);
  });
  it('a file that one moved and the other one changed', async () => {
    expect(
      await found(
        { 'src/long.ts': null, 'lib/long.ts': lines(60) },
        { 'src/long.ts': lines(60, { 10: 'better' }) },
      ),
    ).toEqual([['moved_file', 'lib/long.ts', 'src/long.ts']]);
  });
  it('one file in two far places is only worth a look', async () => {
    branch('a', { 'src/long.ts': lines(60, { 5: 'near the beginning' }) });
    branch('b', { 'src/long.ts': lines(60, { 55: 'near the end' }) });
    expect(await between()).toEqual([{ kind: 'same_file', path: 'src/long.ts', sure: false }]);
  });
});

describe('stays quiet', () => {
  it('for work that has nothing to do with each other', async () => {
    expect(
      await found(
        { 'src/one.ts': `export const colorOfButton = 'red';\n` },
        { 'src/two.ts': `export const sizeOfWindow = 3;\n` },
      ),
    ).toEqual([]);
  });
  it('when one goes on from the other', async () => {
    branch('a', { 'src/long.ts': lines(60, { 10: 'first' }) });
    branch('b', { 'src/long.ts': lines(60, { 10: 'second' }) }, 'a');
    expect(await between()).toEqual([]);
  });
  it('when one is merged, also squashed into one commit', async () => {
    branch('a', { 'src/long.ts': lines(60, { 10: 'first' }) });
    g('merge', '-q', '--squash', 'a');
    commit({});
    commit({ 'README.md': 'later\n' });
    branch('b', { 'src/long.ts': lines(60, { 10: 'second' }) });
    expect(await between()).toEqual([]);
  });
  it('about what only one of them and the trunk disagree on', async () => {
    branch('a', { 'src/long.ts': lines(60, { 10: 'first' }) });
    commit({ 'src/long.ts': lines(60, { 10: 'the trunk went on' }) });
    branch('b', { 'src/other.ts': `export const nothingToDoWithIt = 1;\n` });
    expect(await between()).toEqual([]);
  });
  it('about files that programs make', async () => {
    expect(
      await found(
        { 'pnpm-lock.yaml': lines(30, { 3: 'x' }) },
        { 'pnpm-lock.yaml': lines(30, { 3: 'y' }) },
      ),
    ).toEqual([]);
  });
  it('about names that everybody uses', async () => {
    expect(
      await found(
        { 'src/one.ts': `export const config = 1;\nexport function main() {}\n` },
        { 'src/two.ts': `export const config = 2;\nexport function main() {}\n` },
      ),
    ).toEqual([]);
  });
  it('about names that are only known in their own file', async () => {
    const f = (n: number) => `interface Customer {\n  id: ${n};\n}\n`;
    expect(await found({ 'src/one.ts': f(1) }, { 'src/two.ts': f(2) })).toEqual([]);
  });
  it('about the same helper in two tests', async () => {
    const f = (n: number) => `const makeWorld = () => ${n};\n`;
    expect(await found({ 'tests/a.test.ts': f(1) }, { 'tests/b.test.ts': f(2) })).toEqual([]);
  });
  it('when a function was only moved together with everything that uses it', async () => {
    expect(
      await found(
        { 'src/price.ts': null, 'src/money/price.ts': BASE['src/price.ts']! },
        { 'src/two.ts': `export const sizeOfWindow = 3;\n` },
      ),
    ).toEqual([]);
  });
  it('when both tidied something away', async () => {
    expect(await found({ 'src/api.ts': null }, { 'src/api.ts': null })).toEqual([]);
  });
  it('without changes, and without a common beginning', async () => {
    branch('a', {});
    g('checkout', '-q', '--orphan', 'b');
    commit({ 'src/long.ts': 'something else\n' });
    g('checkout', '-q', 'main');
    expect(await between()).toEqual([]);
  });
});

describe('files with unusual names or contents', () => {
  it('spaces, other letters, and what is no text', async () => {
    expect(
      await found(
        { 'a b/größe.ts': 'one\n', 'x.bin': '\0\x01one' },
        { 'a b/größe.ts': 'two\n', 'x.bin': '\0\x01two' },
      ),
    ).toEqual([
      ['same_new_file', 'a b/größe.ts'],
      ['same_new_file', 'x.bin'],
    ]);
  });
  it('a name that could be an option is refused, not run', async () => {
    branch('a', {});
    await expect(
      clashesBetween(dir, { trunk: 'main', a: 'a', b: '--output=/tmp/x' }),
    ).rejects.toThrow();
  });
});

it('every kind has a sentence', () => {
  for (const kind of ['lines', 'same_name', 'gone_name', 'same_number'] as const)
    expect(clashLine({ kind, path: 'x', other: 'y', name: 'n', sure: true })).toMatch(/^.+\.$/);
});
