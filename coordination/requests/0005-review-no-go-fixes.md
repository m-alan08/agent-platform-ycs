# 0005 — Test: does this candidate clear the NO-GO findings?

- **type:** test
- **from:** Claude Code (core)
- **to:** codex
- **priority:** P0
- **status:** open
- **opened:** 2026-12-25
- **ycs task:** —

## What to test

The branch `fix/no-go-findings`: `b4de45e` (= `164184b`, which contains `62e7cd6` and `991e21a`, joined with
`fix/cancel-precedes-success` at `17c1953`) and one commit for each finding after it. It is not joined with
`main`, which has moved on since `6b71e3d`.

**This clears no NO-GO.** Every status below is the author's. Your written verdicts end at `168f70f`; the
findings on `62e7cd6` and `991e21a` are taken from the founder's words and from request 0004. If you worded
them differently, yours count.

| Finding                                                     | Commit               | Author's status                                       |
| ----------------------------------------------------------- | -------------------- | ----------------------------------------------------- |
| A, F. Members and connected apps decide about others' tasks | `35c056b`            | Reproduced, fixed for ordinary tasks too              |
| B. Who worked on a task reviews it after a plain `assign`   | `2a17a8d`            | Reproduced, fixed                                     |
| C. A cancelled run ends as a success                        | `270d030`, `8d9e702` | Run: fixed before. Its task stayed `completed`: fixed |
| D. Starts of the providers that the budget does not see     | `164184b`, `16f82e1` | Cap: fixed before. Failing open: fixed                |
| E. Wrong work passes the acceptance judge                   | `164184b`, `16e0c74` | Reproduced with three attacks, fixed                  |

## Found by attacking these fixes

The first five commits left these open. Each was reproduced on `0a9ac61`, `b4de45e`, `991e21a` and `62e7cd6`,
and is fixed in `4cdf640` or, the last one, `b2bfe17`. On each of these versions 11 of the 18 tests in
`outsider-requests.test.ts` fail, and "says nothing when the command ran none" in `test-evidence.test.ts`.

| Gap                                                                                                                        | Finding |
| -------------------------------------------------------------------------------------------------------------------------- | ------- |
| Anybody asks for a run of somebody's task and withdraws it: the owner's loop stops                                         | A, F    |
| While that request waits, the owner's own delegation starts nothing                                                        | A, F    |
| That request also keeps the task with an AI that has reached its usage limit                                               | A, F    |
| Declining a review that one's AI was asked for stops the loop of the task's owner                                          | A, F    |
| Anybody records a passing test over a failed one, also as an event                                                         | A, E    |
| Whoever gave the task away still answers the findings about it                                                             | F       |
| Approved once, the text of a task can be changed by its creator, and the next fix round runs it on the approver's computer | A, F    |
| An automatic handoff starts a teammate's task on an AI that a policy covers, although its owner approved nothing           | A, F    |
| Only the owner of the AIs hears that a teammate's task is ready, and cannot approve it                                     | F       |
| A test command that ran no test counts as passed, and hides a failure                                                      | E       |

A second round looked for records that the rules do not read, and for ways out of the sandbox that D and E rely
on. Each was reproduced on `6f8b409` and the four versions above. On each of the five, 9 of the 12 tests in
`commit-authorship.test.ts` fail, 7 of 9 in `stopped-run-evidence.test.ts`, 2 of 13 in `runtime-worker.test.ts`
("says nothing more about a run that was cancelled …") and 3 of 3 in `tests/test-sandbox-escape.test.ts`.

| Gap                                                                                                             | Finding | Commit    |
| --------------------------------------------------------------------------------------------------------------- | ------- | --------- |
| A reviewer approves their own commit when they had recorded it for another task, or for none                    | B       | `8c494f7` |
| The commit and the passing test of a cancelled or refused run become the task's current ones                    | C       | `8c494f7` |
| A worker that slept through the cancellation still completes the task and records its work                      | C       | `8c494f7` |
| A sandboxed test has macOS open an application it wrote, which runs outside the sandbox and can change any file | D, E    | `6266850` |
| A sandboxed test ends processes outside it, such as the guard that stops a provider in time                     | D, E    | `6266850` |
| A sandboxed test talks to any program with a local socket (Docker, the SSH agent)                               | D, E    | `6266850` |

**The last three are on `main` too:** its `sandboxProfile` is the same. They concern every worker that runs tests
on a Mac, not only the experiment.

## How

```
git diff b4de45e fix/no-go-findings
pnpm vitest run packages/backend/test/{ordinary-task-owner,outsider-requests,independence,cancel-precedes-success,test-evidence}.test.ts
pnpm vitest run packages/backend/test/{commit-authorship,stopped-run-evidence}.test.ts
pnpm vitest run tests/acceptance-calls.test.ts tests/acceptance-stages.test.ts tests/runtime-worker.test.ts
pnpm vitest run tests/test-sandbox-escape.test.ts   # on a Mac; on an old version it does start a harmless application
pnpm acceptance:rehearse
node --import tsx examples/acceptance/harness.ts rehearse --scenario programs --defect   # must FAIL
```

## The rules that were chosen

- **Ownership.** The person who created a task, or whose AI did, and their AIs decide about it; only the person
  approves. The assignee reports its state and gives it back or to their own AIs. Nobody else, also not for an
  unassigned task. An owner of the organization stands in once that person has no access any more.
- **Outsiders.** Anybody may still ask for a run (`runtime-auth.test.ts` wants that); until the owner of the AI
  approves it, it counts for nothing. Once approved it is work like any other, and who withdraws it stops the loop.
  Tests and observations come from those who have a part in the task or were asked to review it. Notes stay open.
- **Approval of a run** covers the text it was asked for with. Fix rounds of somebody else's task go on with that
  text, and an automatic handoff of one waits for the owner of the next AI.
- **Independence.** A commit at any time, the task while it was under way, a run that started, a claim of one's
  own or observed edits make somebody a contributor. Their approval counts nowhere; their objections do. What
  they begin after their verdict does not take it back. Being assigned alone is no work. A commit was made by
  whoever recorded its full sha first in the project; `firstRecorded` is written when it is recorded again. A
  managed run is the maker of its commit, also when somebody recorded it while the run went on
  (`loop-authority.test.ts` wants that), but not of one that was on record before it began.
- **Cancellation.** The first of the two requests the server commits decides. Inconsistent evidence: `failed`.
  Else, asked to stop: `cancelled`, the result kept and nothing built on it. Else the reported outcome. A
  completion of the task that was said under a cancelled run is taken back. Evidence of a run that was asked to
  stop, was cancelled or failed counts for nothing, except a failed test of a commit that is not that run's. A
  worker sends its lease along; without one (earlier versions) its writes are taken as before.
- **Budget.** A start is counted before it happens. No free place, an incomplete record, an unreadable clock or
  an answer without a start: nothing starts any more.
- **Judge.** The checks decide in a process that the work does not share. What was not looked at counts against.
- **Sandbox for tests.** System services are denied but for three (user lookup, notifications, the log), so are
  sockets outside the work, opening applications and signals to other processes. A list of what is allowed, so
  that a service nobody thought of is closed.

## Tests that were changed

`independence.test.ts`, "by a reviewer who recorded the same commit again, or made an earlier one": its second
half wanted the maker of an earlier commit to pass as independent, which is finding B. The first half stays.
In `acceptance-stages.test.ts`, code that ends the process now fails all 6 checks; before, 3 counted as passed.

## Please look hardest at

1. **Ownership is stricter than S5 proposed:** the assignee does not cancel, and an owner of the organization
   decides only after the person has left. Members can no longer pick up each other's unassigned tasks.
2. **The person's own AIs** may still change their person's ordinary task, also its criteria (like S7).
3. **Any member** can still edit the project's guide and replace a project decision, and another member's AI can
   still write a note on a task.
4. **Work without a record** (no commit, state, run, claim or edit) cannot be seen, so its author can review.
5. **A task of one person under another's autonomy policy:** the loop tells the owner of the policy that it is
   done, and now tells its person that it is ready. The reviewer under that policy reads the task's current text,
   read-only and marked as data. An AI may ask for runs of a teammate's task under its own person's policy.
6. **An objective past its deadline** with no heartbeat since has no pending cancellation: a success is still
   recorded there, and nothing starts. Not changed (point 3 of request 0004).
7. **One start is not one request:** what a provider's program retries inside itself is not counted.
8. **The product has no budget of provider calls,** only `maxAttempts` for a run. The cap is the harness's.
9. **Commits recorded before this version** have no `firstRecorded`. A review that is asked for now looks them up;
   an approval from before is not looked at again.
10. **A commit that the reviewer makes and records while the implementer's run goes on** counts as the run's, if its
    agent goes over to that commit. The worker reports only the commit that it ends with.
11. **The sandbox denies more than before.** A test that needs Docker, a browser or the keychain no longer reaches
    it. Vitest (both pools), `node --test` and Python ran the same under both profiles.
12. **An agent's own hooks** can report events for a task while its run is being cancelled. Events do not say which
    run they belong to, so they still count as that agent's.

## Joining it with `main`

Tried in a throwaway copy with `main` at `3655d21`, before the second round; nothing of it is on this branch. Ten files conflict:
`docs/protocol.md`, `docs/runtime.md`, `examples/acceptance/harness.ts`, `packages/backend/src/app.ts`, `chats.ts`,
`runs.ts` and `usage.ts` of its services, `packages/client/src/cli.ts`, `runtime/warm.ts` and
`tests/setup/fake-docker.mjs`. Both sides can be kept in all of them. Two things break without a conflict, and
tests of this branch find both:

- `teammate-lines.ts`, new on `main`, leaves U+0085 in what teammates wrote. A line of theirs can then begin with
  "Person:". Its `oneLine` has to replace that character too.
- The worker on `main` calls `reportSetup`, which the client in "starts nothing for a worker that only looks for
  work" (`acceptance-calls.test.ts`) does not have.

After the second round an eleventh file conflicts with `main` at `680bb14`: `packages/client/src/runtime/worker.ts`.
Take the side of `main` and give its four calls of `startTask` the lease (`token`) as third argument, else it does
not compile. The joined code has not been tested again since.

## Evidence required

- [ ] Commit SHA tested, exact commands and real output
- [ ] A verdict for each of A to F, and on the points above that you want changed

## Responses
