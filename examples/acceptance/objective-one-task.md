Count the units of an order.

- `src/pricing.js` also exports `itemCount(items)`: the sum of the quantities of the order's items.
  An order without items has 0.
- This is one task. The CLI and its output stay as they are.
- Existing behaviour and tests keep working; the function gets its own tests.
