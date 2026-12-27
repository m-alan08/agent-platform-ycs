'use strict';
/**
 * What the bundled objective asks for, checked from outside: these call the program only, so that any
 * design may pass. Where the objective leaves something open (what the subtotal line shows with a
 * discount, where the message goes), they accept every reading.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const NORMAL = [
  { unitCents: 1250, qty: 2 },
  { unitCents: 500, qty: 1 },
];
const SMALL = [{ unitCents: 300, qty: 1 }];

function run(items, ...args) {
  const file = join(mkdtempSync(join(tmpdir(), 'order-')), 'order.json');
  writeFileSync(file, JSON.stringify({ items }));
  const r = spawnSync(process.execPath, [join(ROOT, 'src/cli.js'), file, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
  });
  const line = (name) =>
    r.stdout.split('\n').find((l) => new RegExp(`^\\s*${name}\\b`, 'i').test(l)) ?? null;
  const amount = (name) => {
    const m = /(-?)[^\d-]*(\d+\.\d\d)\s*$/.exec(line(name) ?? '');
    return m && `${m[1]}${m[2]}`;
  };
  return { status: r.status, out: r.stdout, all: r.stdout + r.stderr, line, amount };
}

test('without a code nothing changes', () => {
  const r = run(NORMAL);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.out, 'subtotal 30.00\ntax 2.40\ntotal 32.40\n');
});

test('SAVE10 takes a tenth off before tax', () => {
  const r = run(NORMAL, '--discount', 'SAVE10');
  assert.strictEqual(r.status, 0, r.all);
  assert.match(r.line('discount') ?? '', /\b3\.00\b/);
  assert.strictEqual(r.amount('tax'), '2.16');
  assert.strictEqual(r.amount('total'), '29.16');
});

test('take5, in small letters, takes 5.00 off before tax', () => {
  const r = run(NORMAL, '--discount', 'take5');
  assert.strictEqual(r.status, 0, r.all);
  assert.match(r.line('discount') ?? '', /\b5\.00\b/);
  assert.strictEqual(r.amount('tax'), '2.00');
  assert.strictEqual(r.amount('total'), '27.00');
});

test('TAKE100 on a small order ends at zero, not below', () => {
  const r = run(SMALL, '--discount', 'TAKE100');
  assert.strictEqual(r.status, 0, r.all);
  assert.strictEqual(r.amount('tax'), '0.00');
  assert.strictEqual(r.amount('total'), '0.00');
});

test('the largest codes are accepted', () => {
  const half = run(NORMAL, '--discount', 'SAVE50');
  assert.strictEqual(half.status, 0, half.all);
  assert.strictEqual(half.amount('total'), '16.20');
  assert.strictEqual(run(NORMAL, '--discount', 'TAKE100').status, 0);
});

for (const code of ['SAVE51', 'SAVE0', 'TAKE0', 'TAKE101', 'FREE', 'SAVE10X', 'SAVE'])
  test(`${code} is refused with status 2 and a message`, () => {
    const r = run(NORMAL, '--discount', code);
    assert.strictEqual(r.status, 2, r.all);
    assert.ok(r.all.trim(), 'it says nothing');
    assert.strictEqual(r.line('total'), null);
  });

test('README.md names both kinds of code', () => {
  const text = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.match(text, /SAVE/);
  assert.match(text, /TAKE/);
});
