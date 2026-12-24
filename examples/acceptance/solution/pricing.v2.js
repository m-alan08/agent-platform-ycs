'use strict';
const { discountCents } = require('./discounts');

/** Sales tax applied to the subtotal. */
const TAX_RATE = 0.08;

/** Sum of unit price × quantity over the order's items, in cents. */
function subtotal(items) {
  return items.reduce((sum, item) => sum + item.unitCents * item.qty, 0);
}

/**
 * Subtotal, tax and total of an order, in cents, and the discount if there is one. Tax applies after
 * the discount.
 */
function total(order, discount = null) {
  const sub = subtotal(order.items);
  // The discount never exceeds the subtotal: the discounted subtotal stays at zero or above.
  const off = Math.min(sub, discountCents(sub, discount));
  const taxable = sub - off;
  const tax = Math.round(taxable * TAX_RATE);
  const sums = { subtotalCents: sub, taxCents: tax, totalCents: taxable + tax };
  return discount ? { ...sums, discountCents: off } : sums;
}

module.exports = { TAX_RATE, subtotal, total };
