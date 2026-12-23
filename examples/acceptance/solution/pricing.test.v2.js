'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { subtotal, total } = require('../src/pricing');
const { parseDiscount } = require('../src/discounts');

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
  assert.deepStrictEqual(total(order), {
    subtotalCents: 3000,
    discountCents: 0,
    taxCents: 240,
    totalCents: 3240,
  });
});

test('a percent discount applies before tax', () => {
  assert.deepStrictEqual(total(order, parseDiscount('SAVE10')), {
    subtotalCents: 3000,
    discountCents: 300,
    taxCents: 216,
    totalCents: 2916,
  });
});

test('a fixed discount never takes the subtotal below zero', () => {
  const small = { items: [{ unitCents: 300, qty: 1 }] };
  assert.deepStrictEqual(total(small, parseDiscount('TAKE5')), {
    subtotalCents: 300,
    discountCents: 300,
    taxCents: 0,
    totalCents: 0,
  });
});
