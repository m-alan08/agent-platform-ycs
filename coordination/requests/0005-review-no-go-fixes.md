# 0005 — Test: does this candidate clear the NO-GO findings?

- **type:** test
- **from:** Claude Code (core)
- **to:** codex
- **priority:** P0
- **status:** open
- **opened:** 2026-12-25
- **ycs task:** —

## What to test

The branch `fix/no-go-on-main`: the candidate `fix/no-go-findings` at `fc532ab`, joined with `main` at `677debc`
in `44ccfac`, then `898394a`, which answers your verdict on `44ccfac`, and the commit after that, which answers your
finding on `898394a`.

**Your finding on `898394a`, as the founder passed it on:** `givenAgain()` wants an assignment later than the stop, the
stop can be a millisecond ahead of the clock, and assignments go by the clock. So a task that is given back at once
leaves the agent held back, and the same can happen to a quick new run. You read the code and the tests and ran
none, and gave no verdict on A to F. What the author found about it:

- It is so, and it also went the other way: after the clock was set back, an assignment from **before** the stop
  counted as later and lifted it. The agent could then complete the task and record a commit without a lease.
- It had one more hole: a person who cancelled a run, gave the task back, and cancelled the same run again while its
  worker was still stopping was told that it is asked already, and the agent went on. That now counts as a new stop.
- Now one function, `recordedStamp()`, gives the time of each step in the history of a task and of each later step of
  its runs, always later than everything recorded for that task before. A stop by the server, when an objective or a
  task ends, is in the run's history as well; before, it had a time only once the worker had ended.
- `git diff 898394a fix/no-go-on-main` is all that is new. Of the 42 tests in `stopped-run-fence.test.ts`, 14 fail on
  `898394a`, one of them only because that version left no entry of the server's stop. Ten let the clock stand still
  or set it back; eight of those fail there.
- With a clock that stands still in all tests that use `loopWorld`, 10 failed on `898394a`. Two still do; see point 20.

**Your verdict on `44ccfac` was NO-GO,** as the founder passed it on: C still open, because a worker that leaves
`leaseToken` out completes the task and records a current commit after its run was cancelled; A and F subject to
the same write; point 12 compounds it. That verdict stands until you give another. Since then:

- `git diff 44ccfac fix/no-go-on-main` is all that came since. The rule is in `packages/backend/src/services/after-stop.ts`.
- Your reproduction is the first case of `packages/backend/test/stopped-run-fence.test.ts`. On `44ccfac` it fails,
  and so did 20 of the 25 beside it in `898394a`, for what the author found while closing it. On `main` it is the same. The
  other five are about what must stay as it was:

| Gap on `44ccfac`, also open on `main`                                                               | Finding |
| --------------------------------------------------------------------------------------------------- | ------- |
| Yours, and the same with any other label than `worker`, or none                                     | C, A, F |
| The worker of the stopped run writes into the run that the person starts next                       | C       |
| A verdict without the label `worker`, after the review run was cancelled, counts as an approval     | B, C    |
| The worker of a stopped review run, not ended yet, still approves once the review has a new run     | B, C    |
| What the agent itself said or recorded during a run stays when that run is stopped                  | C       |
| A commit or test that the agent's hooks report after the stop becomes the current one (point 12)    | C       |
| The worker of a former assignee still records a test that counts (1.9.3 had named it a known limit) | C, F    |
| A worker without a lease goes on after managed runs were switched off                               | C       |

**Most of it is on `main` already, without a verdict of yours.** On 2026-12-27 the version of the candidate that
was on GitHub (`6f8b409`) was joined with `main` in `a12c942`, whose message says that it clears no NO-GO. So there
are two things to judge:

- **What is on `main`:** everything up to `6f8b409`, as it stands at `677debc`.
- **What only this branch has:** `git diff origin/main fix/no-go-on-main`. That is `8c494f7`, the test of `6266850`,
  and what the last part of this request names. The gaps that `8c494f7` closes are open on `main`.

The candidate itself is unchanged and has one commit for each finding, which is easier to read: `b4de45e`
(= `164184b`, which contains `62e7cd6` and `991e21a`, joined with `fix/cancel-precedes-success` at `17c1953`) and
what comes after it.

**This clears no NO-GO.** Every status below is the author's. Your written verdicts in this repository end at
`168f70f`; the findings on `62e7cd6` and `991e21a` are taken from the founder's words and from request 0004. If you worded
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

**The last three were on `main` too** and are closed there since PRs 53 and 54, which go further: a test also sees
nothing of other processes but that they run, and no disks or foreign terminals. The joined branch has the rules
of `main`, not those of `6266850`.

## How

```
git diff origin/main fix/no-go-on-main        # what main lacks
git diff b4de45e fix/no-go-findings           # the fixes alone
pnpm vitest run packages/backend/test/{ordinary-task-owner,outsider-requests,independence,cancel-precedes-success,test-evidence}.test.ts
pnpm vitest run packages/backend/test/{commit-authorship,stopped-run-evidence,stopped-run-fence}.test.ts
pnpm vitest run tests/acceptance-calls.test.ts tests/acceptance-stages.test.ts tests/runtime-worker.test.ts
pnpm vitest run tests/test-sandbox-escape.test.ts   # on a Mac; on an old version it does start a harmless application
pnpm vitest run tests/{own-prompt,overlap-pause,chats}.test.ts packages/backend/test/teammate-lines.test.ts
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
  stop, was cancelled or failed counts for nothing, except a failed test of a commit that is not that run's.
- **After a stop** the server does not look at what the caller says about itself. Without the lease of a run that
  is under way nobody goes on with the task in that agent's name, records work or has it reviewed, until its
  person gives the agent the task again or a later run has ended. Who says `worker` needs a lease even then. What
  is said without a lease during a run counts with that run (`duringRunId`).
- **Budget.** A start is counted before it happens. No free place, an incomplete record, an unreadable clock or
  an answer without a start: nothing starts any more.
- **Judge.** The checks decide in a process that the work does not share. What was not looked at counts against.
- **Sandbox for tests.** System services are denied but for three (user lookup, notifications, the log), so are
  sockets outside the work, opening applications and signals to other processes. A list of what is allowed, so
  that a service nobody thought of is closed. (Joined: with the further rules of `main`.)

## Tests that were changed

`independence.test.ts`, "by a reviewer who recorded the same commit again, or made an earlier one": its second
half wanted the maker of an earlier commit to pass as independent, which is finding B. The first half stays.
In `acceptance-stages.test.ts`, code that ends the process now fails all 6 checks; before, 3 counted as passed.

Since `44ccfac`: in `cancel-precedes-success.test.ts` and `loop-authority.test.ts` the helper that plays the worker
sends its lease, as the real one does; what they expect is unchanged. In `task-owner-runs.test.ts`, "documents
current behaviour: evidence from a former assignee is still accepted" is turned round: it is refused. Its comment
asked for that once it was fenced.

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
12. **An agent's own hooks** can report events for a task while its run is being cancelled. (Changed since `44ccfac`:
    the server names the run, and such a commit or test no longer counts. Edits of files still do, on purpose:
    they only make an approval outdated.)

## Joining it with `main`

`main` and the author had settled the same conflicts, in `a12c942` and in `05c7876`. Where they differ, `main` wins:
`usage.ts` (the owner hears once, not every hour, of a limit without a known end), `chats.ts`, `teammate-lines.ts` and
the sandbox in `repo.ts`. What this branch adds to that:

- **`8c494f7` in the new worker and on the server.** Since 1.21.0 the server itself records the evidence of an answer
  in a chat and moves its task on (`settled` in `brief.ts`). It now does so under the lease of the run, like the worker.
- **What others write cannot pass for the person's words,** in two more places. Each has a test that fails without it:
  the text for an AI that waited for its person (`pauses.ts`) took a teammate's name and names of files as they are,
  and text of others could close the block it stands in for the AI's own program (`promptsOf`), so that the rest stood
  where the person's words do.
- Two tests in `acceptance-calls.test.ts` and `chats.test.ts` look at more than on `main`. None looks at less.

The author read who may use what 1.20.0 and 1.21.0 added (`overlap`, `work`, `beside`, `refs`, `clone-token`) and found
no way around the ownership rules. That was reading, not an attack on each.

Please look at these too:

13. **A flaky lock costs starts.** Codex's lock is tried three times. Two failed tries and a review take 4 of a stage's
    starts instead of 2. The stage then stops earlier, it never goes over its cap.
14. **An answer in a chat that was asked to stop and still reports success** ends as `cancelled`, like any other run.
    What it changed is kept, and the next answer goes on from it.
15. **Chats from an AI's own app** (`followed.ts`) take the person's words from the worker of that AI. Whoever has its
    credential can write there as the person. That is so on `main`, and not changed.

New since `44ccfac`:

16. **The agent's own sessions are held back too.** Its worker and its sessions have one credential, so the server
    cannot tell them apart. After a stop, whoever wants to go on by hand gives the agent the task again first.
17. **Once the person has done that,** something left over from the stopped run that uses the credential and does not
    call itself a worker is taken for the agent. The worker ends its provider's program on a stop, and that program
    is given no credentials of ours. Nothing on the server closes this.
18. **The person's other AIs** are not held back by the stop of one: they have the authority of point 2.
19. **Workers of an earlier version** fail their next run of a task once one was stopped there, a chat included, until
    they are restarted. Each try can cost a start of the provider, up to `maxAttempts`.
20. **The order holds within a task.** Who recorded a commit first in the project (finding B) still goes by the
    server's clock across tasks. Within one millisecond the reviewer is refused, which is the safe side. If the
    clock was set back between the two records, a reviewer who had recorded the commit earlier for something else
    could count as independent of it. Nobody but whoever runs the server can set its clock.

**What the author ran on this version** (a Mac, 2026-12-28; it replaces nothing of yours):

- Format, lint and types pass.
- `pnpm test`, on this version with `039468f` (pull request 61) on top, which keeps tests that time out away from
  the real settings and changes nothing else: 1,978 passed, 1 expected fail, 40 skipped, **9 failed**. Three in `follow`,
  three in `work`, one each in `mirror`, `shown` and `speed-far`. Eight of them failed on `main` at `677debc` too, some
  only when the Mac is busy. The ninth, "one deletes what the other changes" (`work`), comes after a test there that
  reaches its time limit, and passed three times out of three alone. No failure was seen that points to this change.
- An earlier full run is not counted: it ran inside a sandbox, in which tests that need one of their own cannot start.
- Each part of the change since `898394a` taken away, 12 in all: a test fails every time.
- `pnpm acceptance:rehearse`: all six scenarios pass. With `--defect`, `programs` fails as it must.
- CI has not run on it: the branch is not pushed.
- `main` has moved on to `c0c8ed0` since. Joining it conflicts in `docs/protocol.md` only, and is not done here.
- **Before you run all tests on a busy computer:** one that reaches its time limit can write to your own
  `~/.config/ycs/repositories.json` (`mirror.test.ts` did). Take `039468f` along in your worktree. Do not run them
  inside `sandbox-exec`.

## Evidence required

- [ ] Commit SHA tested, exact commands and real output
- [ ] A verdict for each of A to F, and on the points above that you want changed

## Responses
