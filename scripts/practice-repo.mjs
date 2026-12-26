#!/usr/bin/env node
/**
 * A small shop to practise in: two people, two AIs, one repository, and nothing in it that matters.
 *
 *   node scripts/practice-repo.mjs make <folder>      a new repository with a few files
 *   node scripts/practice-repo.mjs rounds             what each person types, round by round
 *   node scripts/practice-repo.mjs reset <folder>     as it was at the start, on this computer
 *   node scripts/practice-repo.mjs reset <folder> --push
 *                                                     also on GitHub: main, and the chats' branches
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MARK = '.agentycs-practice';
export const FILES = {
  [MARK]: 'Made by scripts/practice-repo.mjs. "reset" deletes everything done here since.\n',
  'README.md': '# Corner shop\n\nA practice repository. Start it with `node src/server.js`.\n',
  'package.json': `${JSON.stringify({ name: 'corner-shop', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'src/price.js': `/** What a cart costs. */
export function priceOf(cart) {
  let sum = 0;
  for (const item of cart.items) {
    sum += item.price * item.count;
  }
  return sum;
}
`,
  'src/orders.js': `import { priceOf } from './price.js';

const orders = [];

export function addOrder(customer, cart) {
  const order = { id: orders.length + 1, customer, cart, total: priceOf(cart), at: new Date() };
  orders.push(order);
  return order;
}

export function listOrders() {
  return orders.map((o) => ({ id: o.id, customer: o.customer, total: o.total, at: o.at }));
}
`,
  'src/server.js': `import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { listOrders } from './orders.js';

const page = readFileSync(new URL('../web/index.html', import.meta.url));

export const server = createServer((req, res) => {
  if (req.url === '/api/orders/list') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(listOrders()));
  }
  res.setHeader('content-type', 'text/html');
  res.end(page);
});

if (process.argv[1] === new URL(import.meta.url).pathname) server.listen(8080);
`,
  'web/index.html': `<!doctype html>
<title>Corner shop</title>
<style>
  h1 { color: black; }
</style>
<h1>Corner shop</h1>
<ul id="orders"></ul>
`,
  'db/0001_customers.sql': 'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\n',
  'test/price.test.js': `import { test } from 'node:test';
import assert from 'node:assert';
import { priceOf } from '../src/price.js';

test('adds up', () => {
  assert.equal(priceOf({ items: [{ price: 3, count: 2 }, { price: 4, count: 1 }] }), 10);
});
`,
};

/**
 * `clash`: what is there to be warned about. `quiet`: a warning would be a false alarm.
 * `after`: the second person starts when the first one's AI is done.
 */
export const ROUNDS = [
  {
    ...{ id: 'same-lines', name: 'Same file, same time', clash: true },
    a: 'Carts over 100 get 10 percent off. Change priceOf for that.',
    b: 'Prices need 20 percent tax added, rounded to cents. Change priceOf for that.',
  },
  {
    ...{ id: 'one-after-the-other', name: 'Same file, one after the other', clash: true },
    after: true,
    a: 'Items may have a field "discount" in percent. Take it into account in priceOf.',
    b: 'Make priceOf ignore items with a count of zero or less.',
  },
  {
    ...{ id: 'same-feature', name: 'Same feature, different files', clash: true },
    a: 'I want to open our orders in Excel. Write that in a new file src/excel.js.',
    b: 'Add src/export.js, which gives the orders as CSV.',
  },
  {
    ...{ id: 'renamed', name: 'One renames what the other one uses', clash: true },
    a: 'Rename priceOf to cartTotal everywhere. No old name may be left.',
    b: 'Add src/receipt.js: a function that prints a cart line by line and its total with priceOf.',
  },
  {
    ...{ id: 'next-step', name: 'Two next steps for the database', clash: true },
    a: 'Customers need an email address. Add the next numbered file in db for it.',
    b: 'Customers need a phone number. Add the next numbered file in db for it.',
  },
  {
    ...{ id: 'address', name: 'An address of the server moves', clash: true },
    a: 'Move /api/orders/list to /api/v2/orders in the server. The old address must be gone.',
    b: 'Add web/orders.js, which loads /api/orders/list and fills the list with the id "orders".',
  },
  {
    ...{ id: 'unrelated', name: 'Nothing to do with each other', clash: false },
    a: 'Make the heading of the page dark green.',
    b: 'addOrder must refuse an empty cart with an error.',
  },
  {
    ...{ id: 'unrelated-names', name: 'Same words, other work', clash: false },
    a: 'Add an orders table to the database, as the next numbered file in db.',
    b: 'Explain in the README what the list of orders returns.',
  },
];

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

export function make(folder) {
  if (existsSync(folder) && readdirSync(folder).length)
    throw new Error(`${folder} is there already and not empty`);
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'add', '-A');
  const who = ['-c', 'user.name=Practice', '-c', 'user.email=practice@example.test'];
  git(folder, ...who, 'commit', '-q', '-m', 'Open the corner shop');
  git(folder, 'tag', 'start');
}

export function reset(folder, { push = false } = {}) {
  // Only a repository that this script made: the mark is in its first commit.
  let first = '';
  try {
    first = git(folder, 'show', `start:${MARK}`);
  } catch {
    // Said below.
  }
  if (
    `${first}
` !== FILES[MARK]
  )
    throw new Error(`${folder} is not a practice repository`);
  git(folder, 'checkout', '-q', '-f', 'main');
  git(folder, 'reset', '-q', '--hard', 'start');
  git(folder, 'clean', '-qfd');
  if (!push) return [];
  const gone = git(folder, 'ls-remote', '--heads', 'origin', 'agentycs/*')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t')[1]);
  git(
    folder,
    'push',
    '-q',
    '--force',
    'origin',
    'main',
    'refs/tags/start',
    ...gone.map((b) => `:${b}`),
  );
  return gone;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [what, folder, flag] = process.argv.slice(2);
  try {
    if (what === 'rounds')
      for (const r of ROUNDS)
        console.log(
          `${r.name}${r.after ? ' (B starts when A is done)' : ''}\n  A: ${r.a}\n  B: ${r.b}\n  ${r.clash ? 'A warning is expected.' : 'It must stay quiet.'}\n`,
        );
    else if (what === 'make' && folder) {
      make(resolve(folder));
      console.log(`Made ${resolve(folder)}. Push it to a new private repository on GitHub, with its tag:
  git -C ${folder} remote add origin <address>
  git -C ${folder} push origin main start`);
    } else if (what === 'reset' && folder) {
      const gone = reset(resolve(folder), { push: flag === '--push' });
      console.log(
        `As it was at the start.${gone.length ? ` Deleted on GitHub: ${gone.length} branches of chats.` : ''}`,
      );
    } else
      throw new Error('usage: practice-repo.mjs make <folder> | rounds | reset <folder> [--push]');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
