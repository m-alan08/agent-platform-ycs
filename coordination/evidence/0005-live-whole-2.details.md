# The second run of `whole`, with `--crash`, 2026-12-29: what the record does not hold

By the author, from the run's own database, repository and files, and from the owner's terminal. The run stays on the
owner's Mac, outside git, in `data/acceptance/2026-12-29-whole-crash-pass`. The record is in `0005-live-whole-2.record.json`.

## When (UTC of 2026-12-30, from the history of each run)

| Run                 | By     | Began        | Ended        | Seconds | Result                                        |
| ------------------- | ------ | ------------ | ------------ | ------- | --------------------------------------------- |
| Plan                | Claude | 01:09:34.433 | 01:10:05.867 | 31.4    | Two tasks, one after the other                |
| Task 1              | Claude | 01:10:05.889 | 01:10:50.100 | 44.2    | `30bc756`, saved. Then the worker was stopped |
| Task 1, 2nd attempt |        | 01:11:01.120 | 01:11:01.161 | 0.04    | Handed over what was saved                    |
| Its review          | Codex  | 01:11:04.550 | 01:11:18.159 | 13.6    | Approved                                      |
| Task 2              | Claude | 01:11:21.220 | 01:12:05.152 | 43.9    | `21fdccc`                                     |
| Its review          | Codex  | 01:12:08.280 | 01:12:25.719 | 17.4    | Changes requested                             |
| Task 2, the fix     | Claude | 01:12:30.218 | 01:12:55.563 | 25.3    | `5ed3e6f`                                     |
| Its review          | Codex  | 01:12:55.823 | 01:13:06.545 | 10.7    | Approved                                      |

The objective was created at 01:09:34.416, so the work was ready after 3 minutes 32 seconds. The owner's approvals are from
01:23:50 and 01:24:06, each for the commit that the last review had pinned.

## The stop on purpose

- It came when Claude's answer, the commit and the result of its tests were saved, and nothing of it was handed over yet.
- The run's history says `reclaimed after an expired lease`, by `claude-worker-1`, 11 seconds after that.
- Claude was started once for this run. There is one commit, one test run and one review of it.
- The run kept the id of its Claude session, as did all others.
- It does not show what happens when a worker is stopped while Claude is at work, or between the commit and its tests.

## The starts

`provider-calls` has ten, numbered 1 to 10 without a gap: one of `claude` for the plan, three for the work, and two of
`codex` for each of the three reviews, the first of them to try its lock.

## Messages

The database has 17: 10 from the two agents and 7 from the system. None is from a person.

## The finished work, checked by the author

All of it on `5ed3e6f`, after the run:

- The commits follow each other: `24e4d77` (`main`, not moved), `30bc756`, `21fdccc`, `5ed3e6f`. The files changed are
  `README.md` and files in `src/` and `test/`. No test that was there before was changed.
- The files that the hidden checks ran are those of `5ed3e6f`, byte for byte. Run again directly, all 17 pass.
- The same 937 calls as for the first run. This program prints the amount of a discount with a minus sign, `discount -3.00`,
  and the first one without. The objective does not say which. The sign is there in all 901 calls that print a discount;
  apart from it, none was wrong. On an order of nothing it prints `-0.00`.

## What the fix round was about, and what it says about the first run

Codex found that `--discount SAVE99 --discount SAVE10` was accepted, although the first code is invalid. Now `--discount` may
be given once only.

**The work that was approved in the first run, `0463e4a`, has the same fault.** The author tried it: status 0, and the order at
the price of `SAVE10`. Neither its reviews nor the hidden checks nor the author's 937 calls had seen it.

## Seen, and not kept anywhere

- **No process left.** One to a few minutes after the end, `ps` found none that names the run's folder, and none of the ten
  process numbers was in use. The record has none either.
- **The owner's skills.** After the end, `~/.agents/skills` was still set aside, as it had been since the first run.
- **The load.** Other work of the owner's kept most of the Mac's processor busy before the run.
