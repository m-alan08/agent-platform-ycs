Support discount codes in order pricing.

- A discount code is `SAVE<n>` (n percent off, 1 to 50) or `TAKE<n>` (n whole currency units
  off, 1 to 100). Codes are case-insensitive; anything else is rejected with a clear error.
- A discount applies to the subtotal before tax. The discounted subtotal never goes below zero,
  and tax is computed on the discounted subtotal.
- The CLI accepts `--discount <code>`, prints a `discount` line when one applies, and exits with
  status 2 and a message for an invalid code.
- Document the codes in README.md.
- Existing behaviour and tests keep working; every part gets its own tests.
