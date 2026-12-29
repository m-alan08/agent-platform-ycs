# The live run of 2026-12-28: what the record does not hold

By the author, from the run's own database and repository. Those stay on the owner's Mac, outside git, in
`data/acceptance/2026-12-28-one-task-pass`. The record is in `0005-live-one-task.record.json`.

## When (UTC, from the history of each run)

| Run                           | Asked for    | Began        | Ended        |
| ----------------------------- | ------------ | ------------ | ------------ |
| Plan                          | 18:47:15.939 | 18:47:15.948 | 18:47:29.802 |
| Implement: `1b115c2`          | 18:47:29.807 | 18:47:29.814 | 18:48:02.893 |
| Review of `1b115c2`: changes  | 18:48:02.900 | 18:48:06.011 | 18:48:20.410 |
| Fix: `a2ac232`                | 18:48:20.403 | 18:48:22.932 | 18:48:55.112 |
| Review of `a2ac232`: approved | 18:48:55.119 | 18:48:55.484 | 18:49:06.447 |

From the start of the plan to the last verdict: 1 minute 51 seconds. The person approved after that; the objective was
complete at 18:50:59.

## The first commit passes the hidden checks too

`1b115c2` changes this in `src/pricing.js`, besides a test of its own:

```diff
-module.exports = { TAX_RATE, subtotal, total };
+/** Total number of units over the order's items (sum of quantities). */
+function itemCount(items) {
+  return items.reduce((sum, item) => sum + item.qty, 0);
+}
+
+module.exports = { TAX_RATE, subtotal, total, itemCount };
```

Run after the live task, with `runHiddenChecks` and the checks of `one-task`:

| Commit                         | Result                                     |
| ------------------------------ | ------------------------------------------ |
| `a45436f`, where the run began | 4 of 6: the two checks of `itemCount` fail |
| `1b115c2`                      | 6 of 6                                     |
| `a2ac232`, the approved one    | 6 of 6                                     |

To repeat it without the run's repository: put the lines above into a copy of `examples/acceptance/fixture`, commit it,
and give that commit to `runHiddenChecks`.
