'use strict';

/**
 * Parse a discount code: SAVE<n> is n percent off (1-50), TAKE<n> is n whole units off (1-100).
 * Case-insensitive. Throws on anything else.
 */
function parseDiscount(code) {
  const m = /^(SAVE|TAKE)(\d{1,3})$/.exec(String(code).trim().toUpperCase());
  if (!m) throw new Error(`invalid discount code: ${code}`);
  const n = Number(m[2]);
  if (m[1] === 'SAVE') {
    if (n < 1 || n > 50) throw new Error(`SAVE codes are 1 to 50 percent: ${code}`);
    return { kind: 'percent', percent: n };
  }
  if (n < 1 || n > 100) throw new Error(`TAKE codes are 1 to 100 units: ${code}`);
  return { kind: 'fixed', cents: n * 100 };
}

/** The discount on a subtotal, in cents (not yet capped at the subtotal). */
function discountCents(subtotalCents, discount) {
  if (!discount) return 0;
  return discount.kind === 'percent'
    ? Math.round((subtotalCents * discount.percent) / 100)
    : discount.cents;
}

module.exports = { parseDiscount, discountCents };
