'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { main } = require('../src/cli');

const sink = () => {
  const s = { text: '', write: (t) => (s.text += t) };
  return s;
};
const orderFile = () => {
  const f = join(mkdtempSync(join(tmpdir(), 'order-')), 'order.json');
  writeFileSync(
    f,
    JSON.stringify({
      items: [
        { unitCents: 1250, qty: 2 },
        { unitCents: 500, qty: 1 },
      ],
    }),
  );
  return f;
};

test('prints subtotal, tax and total', () => {
  const out = sink();
  assert.strictEqual(main([orderFile()], out, sink()), 0);
  assert.strictEqual(out.text, 'subtotal 30.00\ntax 2.40\ntotal 32.40\n');
});

test('usage error without a file', () => {
  const err = sink();
  assert.strictEqual(main([], sink(), err), 2);
  assert.match(err.text, /usage/);
});
