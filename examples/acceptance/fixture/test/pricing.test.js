'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { subtotal, total } = require('../src/pricing');

const order = {
  items: [
    { unitCents: 1250, qty: 2 },
    { unitCents: 500, qty: 1 },
  ],
};

test('subtotal sums unit price × quantity', () => {
  assert.strictEqual(subtotal(order.items), 3000);
});

test('total adds 8% tax', () => {
  assert.deepStrictEqual(total(order), { subtotalCents: 3000, taxCents: 240, totalCents: 3240 });
});
