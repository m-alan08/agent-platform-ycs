# The live stage `whole` of 2026-12-29: what the record does not hold

By the author, from the run's own database, repository and files. Those stay on the owner's Mac, outside git, in
`data/acceptance/2026-12-29-whole-pass`. The record is in `0005-live-whole.record.json`.

## When (UTC of 2026-12-30, from the history of each run)

| Run             | By     | Began        | Ended        | Seconds | Result                         |
| --------------- | ------ | ------------ | ------------ | ------- | ------------------------------ |
| Plan            | Claude | 00:32:40.535 | 00:33:04.308 | 23.8    | Three tasks, one after another |
| Task 1          | Claude | 00:33:04.326 | 00:33:42.497 | 38.2    | `c338b87`                      |
| Its review      | Codex  | 00:33:45.608 | 00:34:02.564 | 17.0    | Changes requested              |
| Task 1, the fix | Claude | 00:34:07.536 | 00:34:26.454 | 18.9    | `2060516`                      |
| Its review      | Codex  | 00:34:27.630 | 00:34:36.486 | 8.9     | Approved                       |
| Task 2          | Claude | 00:34:36.501 | 00:35:15.908 | 39.4    | `40f073a`                      |
| Its review      | Codex  | 00:35:16.580 | 00:35:34.859 | 18.3    | Approved                       |
| Task 3          | Claude | 00:35:35.965 | 00:36:23.566 | 47.6    | `0463e4a`                      |
| Its review      | Codex  | 00:36:24.971 | 00:36:34.063 | 9.1     | Approved                       |

Each took one attempt. The objective was created at 00:32:40.521, so the work was ready after 3 minutes 54 seconds. The
owner's approvals are from 00:39:52, 00:40:17 and 00:40:55, each for the commit that the last review had pinned.

## The starts

`provider-calls` has thirteen, numbered 1 to 13 without a gap: one of `claude` for the plan, four for the work, and two of
`codex` for each of the four reviews, the first of them to try its lock.

## Messages

The database has 22: 13 from the two agents and 9 from the system. None is from a person.

## The finished work, checked by the author

All of it on `0463e4a`, after the run:

- The commits follow each other: `85b8592` (`main`, not moved), `c338b87`, `2060516`, `40f073a`, `0463e4a`. The files changed
  are `README.md` and files in `src/` and `test/`. No test that was there before was changed; `test/cli.test.js` only got new ones.
- The files that the hidden checks ran are those of `0463e4a`, byte for byte. Run again directly, all 17 pass.
- 937 calls of the program, compared with a calculation of the author's own in whole numbers: every code from `SAVE1` to
  `SAVE50` and from `TAKE1` to `TAKE100`, in mixed case, on six orders; the orders without a code, compared with the program
  before the change; and 28 codes that are none, among them other digits and letters that look alike. None was wrong.
- `SAVE010` is taken for `SAVE10`. The objective does not say whether it should be.
- Found only after the second run: `--discount SAVE99 --discount SAVE10` is accepted, though the first code is invalid. See
  `0005-live-whole-2.details.md`.

## What the fix round was about

Codex found that `applyDiscount` returns a subtotal below zero when it is given one, and asked for a limit there. That is
so, but an order only gets there with a negative price. With that one line taken back in `0463e4a`, the 17 hidden checks
and the author's 937 calls pass as well.

## Seen, and not kept anywhere

- **No process left.** Some minutes after the end, `ps` found none that names the run's folder, and none of the thirteen
  process numbers was in use. The record has none either.
- **The owner's skills.** Some minutes after the end, `~/.agents/skills` was still set aside.
