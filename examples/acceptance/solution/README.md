# shop-pricing

Order pricing for a small shop.

```sh
order-total order.json
```

An order is `{ "items": [{ "unitCents": 1250, "qty": 2 }] }`. The tool prints the subtotal,
8% sales tax and the total.

## Discount codes

```sh
order-total order.json --discount SAVE10
```

- `SAVE<n>`: n percent off the subtotal, 1 to 50.
- `TAKE<n>`: n whole units off the subtotal, 1 to 100.

Codes are case-insensitive. The discount applies before tax and never takes the subtotal below
zero. An invalid code exits with status 2.
