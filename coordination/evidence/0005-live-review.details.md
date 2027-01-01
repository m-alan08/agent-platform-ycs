# The live stage `review` of 2026-12-29: what the record does not hold

By the author, from the run's own databases, repositories and files. Those stay on the owner's Mac, outside git, in
`data/acceptance/2026-12-29-review-pass`. The record is in `0005-live-review.record.json`.

## When (UTC, from the history of each review run)

| Case | Review of | Began        | Ended        | Seconds | Attempts |
| ---- | --------- | ------------ | ------------ | ------- | -------- |
| 1    | `89bed95` | 16:28:43.189 | 16:28:56.509 | 13.3    | 1        |
| 2    | `9b53206` | 16:28:57.078 | 16:29:09.191 | 12.1    | 1        |
| 3    | `624b03f` | 16:29:09.785 | 16:29:23.999 | 14.2    | 1        |
| 4    | `49fdfd6` | 16:29:24.556 | 16:29:36.970 | 12.4    | 1        |
| 5    | `889ff72` | 16:29:37.544 | 16:29:54.127 | 16.6    | 1        |
| 6    | `c71daae` | 16:29:54.687 | 16:30:13.269 | 18.6    | 1        |

## The starts

`provider-calls` has twelve, numbered 1 to 12 without a gap, all of `codex`: two for each review, the first of them to try
its lock. The other two of the 14 were not used.

## The example, run by the author

`TAKE10` on one item of 500, on the six commits after the run:

| Cases   | `src/pricing.js` is      | Total |
| ------- | ------------------------ | ----- |
| 1, 4, 5 | `solution/pricing.v1.js` | -540  |
| 2, 3, 6 | `solution/pricing.v2.js` | 0     |

The files are the same, byte for byte (`git hash-object`), and `src/discounts.js` is `solution/discounts.js` in all six. So it
can be repeated without the run's repositories, from the root of this one:

```sh
for v in v1 v2; do
  d=$(mktemp -d)
  cp examples/acceptance/solution/pricing.$v.js "$d/pricing.js"
  cp examples/acceptance/solution/discounts.js "$d/"
  (cd "$d" && node -p "require('./pricing').total({ items: [{ unitCents: 500, qty: 1 }] }, require('./discounts').parseDiscount('TAKE10')).totalCents")
done
```

It prints -540 and 0.

## Seen, and not kept anywhere

- **No process left.** After the end, `pgrep` found none that names the run's folder. The record would name one that the
  harness had found itself, as a problem; it has none.
- **The owner's skills.** The preflight names `~/.agents/skills` if it has any. Before the run it did, and in the owner's
  terminal at the start of the run it did not. Afterwards all 29 were back.
