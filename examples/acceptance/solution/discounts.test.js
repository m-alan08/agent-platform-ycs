'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { parseDiscount, discountCents } = require('../src/discounts');

test('parses SAVE and TAKE codes, case-insensitively', () => {
  assert.deepStrictEqual(parseDiscount('SAVE10'), { kind: 'percent', percent: 10 });
  assert.deepStrictEqual(parseDiscount('take5'), { kind: 'fixed', cents: 500 });
});

test('rejects unknown codes and out-of-range amounts', () => {
  for (const bad of ['', 'FREE', 'SAVE0', 'SAVE51', 'TAKE0', 'TAKE101', 'SAVE10X'])
    assert.throws(() => parseDiscount(bad), /SAVE|TAKE|invalid/);
});

test('computes the discount on a subtotal', () => {
  assert.strictEqual(discountCents(3000, parseDiscount('SAVE10')), 300);
  assert.strictEqual(discountCents(3000, parseDiscount('TAKE5')), 500);
  assert.strictEqual(discountCents(3000, null), 0);
});
