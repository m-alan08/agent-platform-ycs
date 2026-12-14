#!/usr/bin/env node
'use strict';
const { readFileSync } = require('node:fs');
const { total } = require('./pricing');

const fmt = (cents) => (cents / 100).toFixed(2);

/** order-total <order.json>: print subtotal, tax and total. Returns the exit status. */
function main(argv, out = process.stdout, err = process.stderr) {
  const file = argv[0];
  if (!file) {
    err.write('usage: order-total <order.json>\n');
    return 2;
  }
  const order = JSON.parse(readFileSync(file, 'utf8'));
  const t = total(order);
  out.write(
    `subtotal ${fmt(t.subtotalCents)}\ntax ${fmt(t.taxCents)}\ntotal ${fmt(t.totalCents)}\n`,
  );
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main };
