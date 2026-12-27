'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { itemCount } = require('../src/pricing');

test('itemCount adds up the quantities', () => {
  const items = [
    { unitCents: 1250, qty: 2 },
    { unitCents: 500, qty: 1 },
    { unitCents: 0, qty: 4 },
  ];
  assert.strictEqual(itemCount(items), 7);
  assert.strictEqual(itemCount([{ unitCents: 100, qty: 3 }]), 3);
});

test('an order without items has 0', () => {
  assert.strictEqual(itemCount([]), 0);
});
