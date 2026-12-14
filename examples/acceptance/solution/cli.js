#!/usr/bin/env node
'use strict';
const { readFileSync } = require('node:fs');
const { total } = require('./pricing');
const { parseDiscount } = require('./discounts');

const fmt = (cents) => (cents / 100).toFixed(2);
const USAGE = 'usage: order-total <order.json> [--discount <code>]\n';

/** order-total <order.json> [--discount <code>]. Returns the exit status. */
function main(argv, out = process.stdout, err = process.stderr) {
  const args = [...argv];
  let discount = null;
  const at = args.indexOf('--discount');
  if (at >= 0) {
    const code = args[at + 1];
    args.splice(at, 2);
    try {
      discount = parseDiscount(code ?? '');
    } catch (e) {
      err.write(`${e.message}\n`);
      return 2;
    }
  }
  const file = args[0];
  if (!file) {
    err.write(USAGE);
    return 2;
  }
  const t = total(JSON.parse(readFileSync(file, 'utf8')), discount);
  out.write(`subtotal ${fmt(t.subtotalCents)}\n`);
  if (t.discountCents) out.write(`discount -${fmt(t.discountCents)}\n`);
  out.write(`tax ${fmt(t.taxCents)}\ntotal ${fmt(t.totalCents)}\n`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main };
