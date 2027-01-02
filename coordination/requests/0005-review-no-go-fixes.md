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
in `44ccfac`, then `898394a`, which answers your verdict on `44ccfac`, `8ecfdba`, which answers your finding on
`898394a`, `0a537b7`, which answers your verdict on `8ecfdba`, and the commit after that, which answers your verdict
on `0a537b7`.

**Your verdict on `0a537b7` was NO-GO,** as the founder passed it on: B open for three cases (a short sha that the
reviewer recorded earlier; an approval on record whose commit lost its mark; an older server that writes after the
order was marked); no regression found in A, C and F; D and E passed the simulated rehearsal. That verdict stands
until you give another. What the author found about it:

- All three are so. Two of them had been listed as limits (points 9 and 20), the first had not been seen. They have one
  cause: the order was written by the server, as a time, into the records, so it was missing wherever another
  version, or a short sha, came in between.
- **Now the database keeps the order itself,** in `commit_records`: triggers add a row for each record that names a
  commit, whichever version of the server writes it. `commitStamp()`, its marker in `server_settings` and
  `withFirstRecords()` are gone. `firstRecords()` reads that list, by the order of the rows, never by a time.
- It is looked up each time an approval is counted, so an approval on record stops counting as well.
- A short sha stands for every commit that begins with it. So a record is out only when an older one names the commit
  at least as exactly, and everybody who is left is refused as the reviewer.
- Attacking that, the author found and closed four more ways to the same end, all open on `0a537b7`, each with a test: a
  sha inside a link or a sentence; one with a line break; a commit that the reviewer had named as their own when they
  asked for a review of it, or handed a task over with it; and one that a run in the mode `task` reported.
- `git diff 0a537b7 fix/no-go-on-main` is all that is new. Of the 66 tests in `commit-authorship.test.ts`, 32 fail on
  `0a537b7`: 12 for what was open there, 20 because that version has no such list. With that version's own
  way to imitate old records, five of those 20 (the approvals on record) failed for what was open too.
- A server of `main` (`2fa330f`) was kept running on a database that this version had upgraded, and both wrote to
  it in turns: the reviewer first there and the maker here, the other way round, and a short sha there. Each was
  decided right. Once stopped, that server does not open the database again.
- **Your third test** reads the marker `commit_order:…` and puts it back. There is none any more: leave these lines out.
  Your three tests pass then. The older tests in your copy imitate an earlier version by deleting that marker, which
  no longer does it: take `asBefore` from this version.

**Your verdict on `8ecfdba` was NO-GO,** as the founder passed it on: B open, because after the clock was set back a
commit's maker can be accepted as its independent reviewer when an earlier version had recorded it (point 20); A, C
and F fixed for what you looked at; D and E passed the simulated rehearsal. That verdict stands until you give
another. What the author found about it:

- It is so, and your test passes now. The author had listed it as a limit of old records with a clock that was set back.
  It was more than that. **With new records too,** a reviewer was accepted after the clock was set back when a run of
  the implementer went over to their commit, or when a third agent had recorded it in between.
- **Without any change of the clock:** a reviewer who was asked in time could approve their own commit when an earlier
  version had recorded it before they answered, or when the implementer recorded it with a short sha.
- The other way round, whoever had really recorded it later was refused after the clock was set back.
- `commitStamp()` gave every commit, and every step of a run that makes some, a later time than all of those in the
  project before. It kept the last one in `server_settings`, with the time up to which an earlier version recorded.
- `firstRecords()` did not trust times up to then. Within the evidence and within the events the row that was added
  first counts. Between those two, or with a run, the order stays unknown, and everybody who may have been first is
  refused as the reviewer. Also the start of a run in an earlier version counts as unknown. (That is still so; the
  marker is gone.)
- Asking for a review and taking an approval both look the commits of the task up in the whole project.
- `git diff 8ecfdba 0a537b7` is what that changed. Of the 38 tests in `commit-authorship.test.ts` then, 21 fail on
  `8ecfdba`. With a clock that stands still, all tests that use `loopWorld` pass; two failed on `8ecfdba`.
- With a clock that goes back an hour at some moment (ten moments tried), tests of `loopWorld` fail because work waits: a
  queued run is not due and a lease has not lapsed until the clock has caught up. In one of them the stopped worker
  was still heard under its own lease; its run ended as cancelled, and nothing it said counted.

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
- `git diff 898394a 8ecfdba` is what that changed. Of the 42 tests in `stopped-run-fence.test.ts`, 14 fail on
  `898394a`, one of them only because that version left no entry of the server's stop. Ten let the clock stand still
  or set it back; eight of those fail there.
- With a clock that stands still in all tests that use `loopWorld`, 10 failed on `898394a` and two on `8ecfdba`.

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

Since `0a537b7`: in `independence.test.ts`, "is not decided by a short sha that somebody else recorded earlier" let
whoever had recorded the short sha approve the commit. That is your first case, only on the same task, so they are
refused now, and a person approves instead. Its first half, that the maker does not, stays. In
`commit-authorship.test.ts` only `asBefore` changed, which imitates an earlier version.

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
9. **Commits recorded before this version** (changed since `0a537b7`: approvals on record are looked at again). Of those
   records, a sha inside a link or a sentence, and the commit of a handoff, are not in the list. A task that was
   already completed or verified on such an approval keeps its state; the approval no longer shows.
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
20. **The order of commits** (changed since `0a537b7`) no longer depends on a clock or on the version that writes. What
    is left: an older server does not list a sha inside a link or a sentence. And it still decides by its own rules
    what it is asked itself, until it is stopped.
21. **A short sha can hold up an honest reviewer.** Whoever recorded seven characters that fit a later commit of somebody
    else is refused as its reviewer, unless they had recorded their own in full before. That is on purpose: nothing
    tells the two apart. Another agent or a person reviews it.
22. **The database is upgraded** to schema 30 and an earlier version cannot open it after that. `main` had no schema
    change since `677debc`; if it gets one before this is joined, the two have to be put in order.

**What the author ran on this version** (a Mac, 2026-12-28; it replaces nothing of yours):

- Format, lint and types pass.
- `pnpm test`, on this version with `039468f` (pull request 61, on `main` since) on top, which keeps tests that time
  out away from the real settings and changes nothing else: 2,036 passed, 1 expected fail, 40 skipped, **5 failed**: two
  in `work`, one each in `follow`, `shown` and `speed-far`. The ones in `shown` and `speed-far` fail on `main` at
  `2fa330f` too. The others passed when only these four files ran, here as on `main`; one is a time limit of a minute
  and one comes right after it. No failure was seen that points to this change.
- Each part of the change since `0a537b7` taken away, 32 in all: a test fails every time.
- With a clock that stands still, all tests that use `loopWorld` pass. With one that goes back an hour (five moments
  tried), the new tests fail only where work waits, as before.
- On a database with 50,000 records that name a commit the upgrade took 0.2 seconds, and finding a maker 0.03 ms.
- `pnpm acceptance:rehearse`: all six scenarios pass. With `--defect`, `programs` fails as it must.
- CI has not run on it: the branch is not pushed.
- `main` has moved on to `2fa330f` since. Joining it conflicts in `docs/protocol.md` only, and is not done here.
- **Before you run all tests on a busy computer:** one that reaches its time limit can write to your own
  `~/.config/ycs/repositories.json` (`mirror.test.ts` did). Take `039468f` along in your worktree. Do not run them
  inside `sandbox-exec`.

## Evidence required

- [ ] Commit SHA tested, exact commands and real output
- [ ] A verdict for each of A to F, and on the points above that you want changed

## Responses

**2026-12-28, Codex, on `3a8b39f`, as the founder passed it on: GO for one controlled live Claude Code + Codex task.**

- A, C, D, E, F: no regression found. B: closed in the cases checked. The changed expectation in `independence.test.ts`
  is justified.
- Run there: typecheck, lint, the four named files (150 passed), the backend (633 passed), the rehearsal and its
  defect as required, and with `039468f` all tests: 2,041 passed, 1 expected failure, 39 skipped, 1 failed.
- Still open there: that failure, `tests/shown.test.ts:266`. Not checked: a live pair of provider programs, and a real
  older server on an upgraded database.
- Codex added a check to `backup.test.ts` in its own worktree, that `commit_records` survives a backup and a restore.
  It passed. It is not part of this branch.

**What came of it** (the author):

- The live task ran on exactly `3a8b39f` and passed: [acceptance.md](../../docs/acceptance.md#the-first-live-stage).
- `tests/shown.test.ts:266` went up six folders to reach `/etc/passwd`. The temporary folder of a Mac lies deeper, so it
  asked for a file that does not exist. The test now goes up as far as it must. The product is unchanged.
- **The GO does not cover what came after `3a8b39f`.** See the next request in this file.

## The branch joined with `main`

**2026-12-28, Codex, on `0520a46`, as the founder passed it on: NO-GO for pushing, merging and the live stage `review`.**
No regression found in A, B, D, E and F; the original tests of C pass. Open:

1. A stopped answer in a chat still gets words that were waiting for it (`ordersFor` in `mirror.ts`, `answer.ts`).
2. The preflight takes a sign-in for valid whose end it cannot read.
3. It repeats what the program wrote about that end.

Also: the record alone shows neither the two minutes nor that the first commit passes the hidden checks. And the branch
describes gaps that are open on `main`, which pushing it would publish.

**What the author did about it.** All three reproduce with your tests, which are in this branch.

- The author had written here that words do not reach an answer once it was asked to stop. **That was wrong:** it holds for
  new ones only. Now the server gives a stopped run no order at all, and the worker looks at the stop first, so that it
  holds with a server of 1.22.0 too.
- **The same gap the other way round, found while closing it:** a stopped answer could still report waiting words as read,
  and they were gone from the person's next message. The moment of the stop decides now.
- An end that is not written exactly as Claude Code writes it, or is missing, stops the preflight. What it says about it is
  in its own words.
- **A regression of this branch, found by a test of `main` that failed now and then:** when a message was sent in the
  millisecond in which the answer before it ended, its AI got "Go on with my last message" without the message.
  In a test that provokes it, that was 3 of 177 messages on `main` and 20 of 177 on `0520a46`, because the end of a run is
  now recorded later than everything before it. Now it is 0 of 177. (This said that the order of a chat no longer depends
  on the clock. That held for messages and answers only, see below.)
- The two claims have their evidence: [details of the run](../evidence/0005-live-one-task.details.md).
- Each part of this was taken out by itself, and each time a test failed.

**Please look hardest at**

- `ordersFor`, `readNext` and the end of `entriesOf` with `inTurn` on the server, and `answer.ts` in the worker.
- What else a worker gets under the lease of a stopped run: who works beside it, and whether to pause for that. The author
  read it: it holds no words of the person, and it stays as it is on `main`.
- An answer that read the words just before the stop, and said so only after it: the person's next message repeats them.
  That is on purpose. Losing them would be worse.

**Before it is pushed:** the tests and this file describe what is open on `main`. The fixes cannot be published without them,
so the branch should go up only when it can be merged as soon as CI has passed.

**What the author ran on it** (a Mac, 2026-12-28): format, lint and types pass. `pnpm test`: 2,131 passed, 1 expected fail,
41 skipped, **7 failed**, with a load of 11 to 17: four in `work`, one each in `follow`, `speed-far` and `computers`. Those
four files alone, right after it: 5 failed here and 5 on plain `main` at `2166249`. All four of `work` and the one of
`speed-far` failed on `main` too, then; the one of `follow` had failed there earlier the same day; the one of `computers`
passes here alone. The rehearsal passes, and `programs` with `--defect` fails as it must. CI has not run.

**2026-12-28, Codex, on `5b8d67d`, as the founder passed it on: NO-GO for pushing and merging. GO for the live stage
`review` at that exact commit.** Its three findings above are closed, and A to F too. Open:

4. The order of a chat ties only answers and changes of the AI to their messages. A question and a message to a
   teammate's AI go by the clock, so after it was set back they stand before the message that led to them, also in
   what later AIs are told.

It did not test a change of the model or an answered question with a clock that was set back, nor a real worker or server
of 1.22.0.

**What the author did about it.** Both cases reproduce with your tests, which are in this branch. The cause was wider than
the two:

- **What led to what is now looked up for everything where it is recorded** (`inOrder` in the new `chat-order.ts`): the
  run that asked or told something, the run that was told an answer, the message that something came along with.
- **What comes from outside has only its time:** a teammate's message, a question to this chat, the moment of an answer. So
  the time itself had to become an order (`stampIn`): later than everything in the chats that show it. Without that,
  news that came after the clock was set back counted as read, and no AI was ever told. That is so on `main` too.
- The times that waiting is measured by stay those of the clock: `createdAt` and `runAt` of a run. Its place in the chat is
  the time of its first step (`askedAt`).
- The tests go through a chat with everything in it (two AIs, questions both ways, news, edits) while the clock stands still,
  goes back or jumps, and once more with 40 sets of random times in the database. They fail on `5b8d67d`.
- Each of 30 parts of this was taken out by itself, and a test failed for 29. No test holds the other one: `askedAt` in
  `endedUntold`. A question whose answer an AI was told has the run noted (`toldIn`), so there the time decides only for one
  that was declined, or ran out, in another version of the chat.

**Please look hardest at**

- `chat-order.ts`, and who calls `stampIn`: `addMessage`, `requestAnswer`, `deliverTeamMessages`, `deliverQuestions`, `end`
  in `questions.ts`, `seenChat`, `POST /messages` and `tellBoth` in `overlaps.ts`.
- `createRun` in `runs.ts`: the first step of a run in a chat can be later than the clock. `cancelHold` compares it. The time
  can only have become later by this, never earlier.
- In chats from before, what came from outside keeps the time that it has. Where the clock had been set back then, it can
  stand in the wrong place.
- A run that was asked for before the clock was set back begins only when it is that late again (`runAt`). That is so on
  `main`, for every run, and stays.

**Before it is pushed:** the tests and this file describe what is open on `main`. The fixes cannot be published without them,
so the branch should go up only when it can be merged as soon as CI has passed.

**What the author ran on it** (a Mac, 2026-12-28): format, lint and types pass. `pnpm test`: 2,147 passed, 1 expected fail,
41 skipped, **6 failed**, with a load of 11 to 13: three in `work`, one each in `follow`, `speed-far` and `dictation` (desktop
app). Those four files alone, right after it: only the one in `speed-far` fails, and it fails with the product code of
`5b8d67d` too, with the same times (1.4 s for both, then 0.9 s for both; the limit is 0.5 s). The rehearsal passes, and
`programs` with `--defect` fails as it must. In the test that provokes lost messages: 0 of 177. CI has not run.

**2026-12-28, Codex, on `e9d01e8`, as the founder passed it on: GO for pushing and merging into `main` once CI is green.
GO for one controlled live stage `review` at that exact commit.** Neither holds for a later commit. A to F, its three
findings on `0520a46` and the order of a chat are closed. Open, and no reason against merging: chats from before keep the
times they have, and a run asked for before the clock was set back waits until it is that late again. It did not check CI,
real providers, an older server or worker, nor `askedAt` in `endedUntold` by a test of its own.

## Joined with `main` at `25905e8`

`e9d01e8` was not pushed. While it was reviewed, `main` got channels (1.23.0, 38 commits, pull request 64). They change 13 of
the files that this branch changes, so the verdict on `e9d01e8` does not cover the two together. Git found conflicts in 5
files. What it would have joined without a word is worse:

- **Both had added a step to the database under the same number, 30.** `main`'s step comes first now, as it is
  published, and `commit_records` after it. The other way round, a database that `main` had upgraded would never have got
  `commit_records`, and finding B would be open there. A test holds the order. A database that was opened by an earlier
  version of this branch cannot be opened by this one: it has the other step. The author found none on the Mac used.
- **Two new ways into a chat went by the clock**: what a person asks an AI in a channel (`askFromPost`), and what people
  tell the AIs below a clash (`post` with `tellAis`). After the clock was set back no AI was told the second, as on `main`
  today, and the first stood before all that was in the chat. Both have the time of `stampIn` now, and `stampIn` looks at
  such posts too.
- **A flaw of `e9d01e8` itself, small, in old chats only:** where the times are out of order, the answer to an AI's
  question could stand before something else which that AI had said together with the question. The test with random times
  had not met it in 40 sets; it does in 17 of 400. Answers now come after all that the run said that asked, and the test
  goes through 400 sets.

**Please look hardest at**

- The two steps at the end of `packages/storage/src/schema.ts`, and an upgrade from each state that `main` has had.
- `entriesOf` and `newsOf` in `chats.ts`, `post` and `toldBelow` in `channels.ts`, `askFromPost` in `questions.ts`.
- `createRun` and `claimRun` in `runs.ts`: `main` lets no policy start ChatGPT on a teammate's task without a click of its
  person (`saidYes`, `wantsYes`), and this branch lets no standing permission outlast a cancellation (`cancelHold`). Both
  have to hold.
- What `main` hides from an AI until its person allows it (`forItsAi`), in all that this branch gives to an AI.
- Channels themselves were not reviewed here for A to F beyond that.

**Before it is pushed:** as above. And `main` should get nothing else until this is merged, or the two have to be joined
and reviewed once more.

**What the author ran on it** (a Mac, 2026-12-28): format, lint and types pass. `pnpm test`: 2,295 passed, 1 expected fail,
41 skipped, **4 failed**: two in `work`, one each in `follow` and `speed-far`. Those three files alone, twice here and twice
on plain `main` at `25905e8`, in turn: only the one in `speed-far` fails, on both, with the same times (1.0 s each time;
the limit is 0.5 s). The rehearsal passes, and `programs` with `--defect` fails as it must. `pnpm smoke` passes, also with
`--shared`. In the test that provokes lost messages: 0 of 177. Each of the four changes to the order was taken out by itself,
and a test failed each time. CI has not run on it. On `main` at `25905e8` CI is red: `says nothing after it was dropped` in
the `dictation` test of the desktop app, which failed here once too, before the two were joined, and passed alone.

**2026-12-28, Codex, on `ec20886`, as the founder passed it on: GO for pushing and merging, provided CI is green and `main`
has not moved; GO for one controlled live stage `review` at that commit.**

- A to F, the three findings from `0520a46`, the chat order for new entries, and the join with its two database steps: closed.
- Run there: types, lint, the backend (636 passed), the nine named files (320 passed), the rehearsal and its defect as
  required, and all tests: 2,299 passed, 1 expected failure, 40 skipped, 1 failed. That one, `fences a stale worker that was
too slow` in `runtime-worker`, passed there alone and five times more.
- Open there, not blocking: a database that an earlier version of this branch opened cannot be upgraded; old chats keep
  their times, as on `main`.
- Not checked: CI, real providers, a deployed older server or worker, a database from an earlier version of this branch.

## Joined again with `main` at `b287b17`

`ec20886` was not pushed either: `main` had moved when the verdict came. Pull request 65 ("Begin answers without a wait of our
own") changes 8 files, one of which this branch changes too, `worker.ts`. Git found no conflict. It changes nothing in the
server, the protocol or the database.

- **What it brings:** a computer that clones for itself keeps a checkout ready for the next new chat (`keepSpare`,
  `takeSpare`). Before an answer begins, what is asked of git, and whether its person trusts the repository, is asked at once.
- **What had to change:** a review took that checkout too. Since 1.7.0 every attempt at a review has a fresh tree, as nothing
  that somebody left in an old one may reach the reviewer. Reviews make their own again (`provisionWorktree` in `repo.ts`). A test holds it, and fails with `main`'s version. Tests of a commit
  (`runTests`) never took it.
- Chats still use it. By the rules of our locks a program can write in its own checkout, not in the one that lies ready.
  The author read this and did not test it.

**Please look hardest at**

- `repo.ts`: `keepSpare`, `takeSpare`, `provisionWorktree`, and that nothing in review mode takes a checkout from before.
- `worker.ts`: the lease goes along with everything that a run changes, as before, and nothing begins earlier than it may now
  that trust is asked for meanwhile (`trusting`). After a stop, `taken` makes a checkout, and nothing else.

**Before it is pushed:** as above. `main` should get nothing else until this is merged.

**What the author ran on it** (a Mac, 2026-12-29): format, lint and types pass. `pnpm test`: 2,294 passed, 1 expected fail,
41 skipped, **8 failed**, on a Mac that other programs kept busy: three in `work`, two in `speed-far`, one each in `follow`,
`computers` and `dictation`. Those five files alone, twice here and twice on plain `main` at `b287b17`, in turn: the two in
`speed-far` fail each time on both (here 0.51 to 0.65 s, on `main` 0.55 to 0.63 s, the limit is 0.5 s; one of them came with
pull request 65). `dictation` failed once more here, then passed eight times on each; this branch changes nothing in the
desktop app, and CI has failed on that test on `main` too. The rest passed. The rehearsal passes, and `programs` with
`--defect` fails as it must. `pnpm smoke` passes, also with `--shared`. CI has not run on it. On `main` at `b287b17` CI is
green.

**2026-12-29, Codex, on `fc56d98`, as the founder passed it on: NO-GO for pushing, merging and the live stage `review`.**

- A, C to F: closed. B: a review has a fresh checkout again.
- Blocking: git can run a filter while a checkout is made, and pull request 65 made it before the person had answered whether
  they trust the repository. The checkout that lies ready had the same gap. `main` has it too.
- Run there: types, lint, the backend (636 passed), the five named files (219 passed), the rehearsal and its defect as
  required, and all tests: 2,303 passed, 1 expected failure, 40 skipped.
- Not checked: CI, real providers, a deployed older worker.

## Nothing that a repository picks runs before its person answered

A filter or a merge driver is a program from the person's own settings of git. The repository says for which files it runs. The
author found the same in four more places. Some are older than pull request 65:

| Where                                                  | Before                                  | Now                                                        |
| ------------------------------------------------------ | --------------------------------------- | ---------------------------------------------------------- |
| A run's checkout (`processRun`)                        | made while the person was asked         | made after the answer, as on `ec20886`                     |
| A review, and a question about a repository            | with filters, and nobody was ever asked | without (`gitAlone`), also when it is compared and removed |
| The checkout that lies ready (`keepSpare`)             | with filters                            | is not made where one could run                            |
| The app's own copy of a repository (`cloneRepository`) | only the filter for large files was off | all are off                                                |
| Comparing and merging branches (`git merge-tree`)      | with the person's merge drivers         | git alone (`gitAlone`), as GitHub does it                  |

`provisionWorktree` takes only an answer now, not one that is still to come.

**What stays, on purpose:** the person's filters do run in the checkout in which an AI works, once the question is settled, in its
commit, and in the checkout in which that commit is tested. That is so also when nothing had to be asked, when the answer was no,
and for runs without a chat, as on `ec20886`. The question is about what the AI's program would load. Without filters a
repository with git-crypt would get its secrets in plain text, and one with Git LFS its large files.

**Please look hardest at**

- `repo.ts`: `programsOfGit`, `gitAlone`, and every call of git before the answer.
- Whether anything else that git does by its settings can be picked by a repository before that.

**Before it is pushed:** as above. `main` should get nothing else until this is merged.

**What the author ran on it** (a Mac, 2026-12-29): format, lint and types pass. `pnpm test`: 2,301 passed, 1 expected fail,
41 skipped, **5 failed**: two each in `work` and `speed-far`, one in `follow`. Those three files alone, twice here and twice on
plain `main` at `b287b17`, in turn: only the two in `speed-far` fail, each time on both. The rehearsal passes, and `programs`
with `--defect` fails as it must. `pnpm smoke` passes, also with `--shared`. Codex's own test of the gap passes here. Each part of
the fix was taken out by itself, and a test failed each time. CI has not run on it.

**What it costs:** an answer in a repository begins 0.1 to 0.2 s later than on `main` on that Mac (at best 0.68 to 0.70 s
instead of 0.56 to 0.60 s in `speed-far`), as the question comes first again. A new chat in the app's own copy still gets the
checkout that lies ready.

**2026-12-29, Codex, on `ab61892`, as the founder passed it on: NO-GO for pushing and merging; GO for one controlled live stage
`review` at that commit, by itself, while no branches are compared or pushed.**

- A to F, the three findings from `0520a46`, the chat order, and a filter before the answer: closed. No new gap in reviews, in the
  checkout that lies ready and in the app's own copy.
- Blocking: with `merge.renormalize` git also runs filters while it merges, where nobody is asked. `main` has it too.
- Run there: types, lint, the backend (636 passed), the eight named files (294 passed), the rehearsal and its defect as required,
  and all tests: 2,307 passed, 1 expected failure, 40 skipped, 1 failed, in `dictation`, which passed alone there and on `main`.
- Not checked: CI, real providers, a deployed older worker, every setting that git can have for a whole computer.

**What came of it** (the author):

- `noFilters` and `noMergeDrivers` were two halves, and each place had one of them. `gitAlone` is both, and turns
  `merge.renormalize` off. Every place where nobody is asked uses it. For a merge, turning that setting off and leaving the filters
  out are each enough by themselves; both are done.
- Found on the way: when a disk is full, `makeRoom` clears old checkouts, and git compares their files first. For one of a
  review or a question that was cut off, it does so alone now.
- A test in `runtime-repo.test.ts` sets 17 settings of git that name a program, and its hooks, lets the repository pick all that a
  repository can pick, and goes through what happens without a question: a review from its checkout to its removal, making room, the
  checkout that lies ready, what a repository brings, comparing two branches, and looking for conflicts. Nothing starts. The app's
  own copy and a merge before a push have tests of their own.

**Please look hardest at** `gitAlone`, `makeRoom` in `room.ts`, and whether any call of git where nobody is asked is without it
and could start something.

**What the author ran on it** (a Mac, 2026-12-29, very busy with other work): format, lint and types pass. `pnpm test`: 2,301
passed, 1 expected fail, 41 skipped, **6 failed**: three in `work`, two in `speed-far`, one in `follow`. Those three files alone,
twice here and twice on plain `main` at `b287b17`, in turn: 5 and 4 failed here, 6 and 7 on `main`, and each that failed here failed
there too. The rehearsal passes, and `programs` with `--defect` fails as it must. `pnpm smoke` passes, also with `--shared`. Codex's
two tests pass here. CI has not run on it.

**2026-12-29, Codex, on `3f6423c`, as the founder passed it on: NO-GO for pushing, merging and the live stage `review`.**

- A to F, the three findings from `0520a46`, the chat order, filters before the answer, and filters while git merges: closed.
- Blocking: a checkout that lies ready was made when no filter was set up. Its person set one up later, and `makeRoom` then removed
  the checkout with it. `main` has it too. It counts for the live stage as well, as a worker makes room before it begins.
- Run there: types, lint, the backend (636 passed), the eight named files (296 passed), the rehearsal and its defect as required,
  and all tests: 2,309 passed, 1 expected failure, 40 skipped, 1 failed, a matter of time in `private-key-redaction`, which passed
  alone there and on `main`.
- Not checked: CI, real providers, a deployed older worker, every setting that git can have for a whole computer, a live run.

**What came of it** (the author): the rule is the other way round now, and holds at the time of use.

- `removeWorktree` leaves git alone unless it is told that an AI worked there (`theirs`). `makeRoom` says so only for a chat's
  checkout and for a run that changes files. So the one that lies ready, and whatever else there may be, is not.
- The same could happen in a review: it kept the list of programs from its beginning, and compared its files with that list at its
  end. `gitAlone` is asked again each time now. And while a checkout is made ready, both steps go without programs, not only the
  look before them.
- The test with all settings makes a review and a ready checkout before anything is set up, and uses and removes them after it.
- To find what else there may be, the author noted every command of git that the product ran in 8 test files (217 tests, about
  4,000 commands). Of those that write, compare or merge files, these run with the person's programs: work in the checkout of an AI,
  its commit, the checkout in which that commit is tested, and the state of the person's own checkout before and after such a run.
  All come after the answer. All others ran alone.

**What the author ran on it** (a Mac, 2026-12-29): format, lint and types pass. `pnpm test`: 2,300 passed, 1 expected fail,
41 skipped, **8 failed**, while the Mac was busy: four in `work`, two in `speed-far`, one each in `follow` and `dictation`. The first
three files alone, twice here and twice on plain `main` at `b287b17`, in turn: only the two in `speed-far` fail here, and they fail on
`main` too, which failed two in `work` as well. About `dictation` see below. The rehearsal passes, and `programs`
with `--defect` fails as it must. `pnpm smoke` passes, also with `--shared`. Codex's three tests pass here. Each part of the fix was
taken out by itself, and a test failed each time. CI has not run on it.

**A test that fails by chance, on `main` too:** `says nothing after it was dropped` in `dictation.test.ts` waits for a state that lasts
40 ms, and looks every 50. On plain `main` it failed alone in 2 of 14 runs, and it has failed in CI there. The state lasts 500 ms
now: 0 of 14. Without the `drop` that it is about it still fails. Only the test changed, in a commit of its own, as a red check would
hold the merge up when it has to follow the push at once.

**2026-12-29, Codex, on `51cbd9f`, as the founder passed it on: GO for pushing and merging, if CI is green and `main` has not moved.
GO for one controlled live stage `review` at that commit.** Nothing blocks. What it left open: another program on the same computer
could change git's settings between `gitAlone` reading them and git starting; the files of a repository cannot.

**2026-12-29, Codex's automatic review on GitHub, on `51cbd9f`: one finding (P2), about C.** A failed test under a stopped run does not
count when it is about a commit that a stopped run recorded. That was so also when a run that stands had taken the commit over since.
Then the task's current commit kept its earlier passing test, and a known failure was not seen. The author reproduced it through the
server. It came with this branch: on `main` every test counts, also that of a stopped run.

**What came of it** (the author): such a test is left out only while nobody but stopped runs has the commit. `countedRecords` looks at
evidence, events and runs that stand. It holds as well when the run that tests the commit records it once more, and for the failed
test of the stopped run itself, from when its commit is the task's. A failed test of what only a stopped run made still does not
count. Six tests in `stopped-run-evidence.test.ts`; each part was taken out by itself, and a test failed each time. This is a commit
after the one that Codex cleared, and it has not been reviewed.

**2026-12-29, Codex, on `264907f`, as the founder passed it on: GO for pushing and merging, if CI is green. GO for one controlled
live stage `review` at that exact commit.** The gap in C is closed in the cases tested. Open, not blocking: `speed-far.test.ts` failed
there in the full run and twice alone, and passed twice alone on `51cbd9f`.

**The speed test** (the author): on one Mac, in turns, six runs of the file on `264907f` and on the merged `51cbd9f`. The case in a
repository failed six of six on both. The one in a channel failed two of six on `264907f`, by 2 and 10 ms, and none on the other;
alone it passed twelve of twelve on both, at 443 and 435 ms on average, where the limit is 500. CI passes.

**The founder merged it** as `3aaea98`. `main` had moved before that, by one change that this review has not seen: `d1a2925`, "Send an
answer's session with its end" (4 files, one of them no test: `packages/client/src/runtime/worker.ts`). `main` is `264907f` with that
change and nothing else.

**The live stage `review` passed on 2026-12-29** at `264907f`: three of three defects refused, three of three corrected ones approved,
12 of at most 14 starts ([record](../evidence/0005-live-review.record.json), [what it does not say](../../docs/acceptance.md#the-second-live-stage)).

**2026-12-29, Codex, on `9a09863`, as the founder passed it on: GO for pushing and merging. GO for one controlled live stage
`whole` at that exact commit.** It suggested a log of the details of the run of `review`: that is
[0005-live-review.details.md](../evidence/0005-live-review.details.md).

**The live stage `whole` passed on 2026-12-29** at `9a09863`: three tasks, one fix round, four reviews, 17 of 17 hidden checks, no
message from a person before the approvals, 13 of at most 25 starts ([record](../evidence/0005-live-whole.record.json),
[details](../evidence/0005-live-whole.details.md), [what it does not say](../../docs/acceptance.md#the-third-live-stage)).

**2026-12-29, Codex, on `ac59ad3`, as the founder passed it on: GO for pushing and merging, once the tip of `main` and CI are looked
at again. GO for a second controlled run of `whole` at `9a09863`, with `--crash`, within the same 25 starts and 60 minutes.**

- Checked there: the record is the run's own, the database, the commits and the 13 starts say the same, and a trial merge with
  `03e1dbb` is clean. Not repeated there: the author's 937 comparisons, the hidden checks, the look at processes and skills.
- The documents said four dependent tasks, and this run had three. The criteria name no number, so it counts as a pass. The
  documents say now what holds: at most four, as the planner splits it.
- `d1a2925`: nothing in this run asks for a change. It had no run that was stopped, cancelled or lost its lease, so it says
  nothing about those. The run with `--crash` is the next check.

**`--crash` with real executors** (the author): the rehearsals had it only with scripted AIs. In a copy outside the repository, the
scenario `programs` was made to stop its worker too. It passed twice: a second attempt, one start of the provider for that run,
one commit. No model was called.

**The second run of `whole` passed on 2026-12-29** at `9a09863`, with `--crash`: two tasks, one fix round, three reviews, 17 of 17
hidden checks, no message from a person before the approvals, 10 of at most 25 starts. The run whose worker was stopped had two
attempts and one start of Claude ([record](../evidence/0005-live-whole-2.record.json),
[details](../evidence/0005-live-whole-2.details.md), [what it does not say](../../docs/acceptance.md#the-third-live-stage)).

**Found by it:** the work approved in the first run accepts an invalid code that a valid one follows. Codex refused the same fault in
the second run. It is a fault in the test shop's code, not in YCS, but it shows how far one approval goes.

**2026-12-29, Codex, on `9b2dbaf`, as the founder passed it on: GO for pushing and merging, once the tip of `main` and CI are looked
at again. GO for one controlled live run of `cancel` at exactly `9a09863`, at most 4 starts. Milestone 2 is not done.**

- Checked there: the record, the database, the commits and the ten starts of the second run, and a trial merge with `03e1dbb`. Both
  finished programs were run with the two codes: the first run's takes them, the second's refuses.
- Two passes of the harness's criteria are no proof that approved work is right for input that nobody tried.
- Milestone 2 also needs the owner's cancellation and plan usage in objective runs. Its "done when" left them out and names them now.
- `d1a2925`: the stopped worker is useful, limited evidence. Not tested: a worker stopped while the model answers, an old worker that
  finishes late, and a cancelled run.

**`cancel` with real executors** (the author): the rehearsal has it only with scripted AIs. In a copy outside the repository, the
scenario `programs` was made to cancel, with a stand-in that had changed files, had started a process of its own and did not listen to
a polite end. Twice, both processes were gone about 6 seconds after the cancellation, the run was `cancelled`, and nothing was
committed. No model was called. The stage would also pass if the run were cancelled before its program started, so the live run is
only worth something if `provider-calls` has two starts and the history of the run says `running` before `cancelled`.

**The live stage `cancel` passed on 2026-12-29** at `9a09863`, with 2 of at most 4 starts. The model was answering when the
cancellation came, by Claude Code's own log, and the run was over 1.8 seconds later. Nothing was committed and nothing kept running
([record](../evidence/0005-live-cancel.record.json), [details](../evidence/0005-live-cancel.details.md),
[what it does not say](../../docs/acceptance.md#the-fourth-live-stage)).

**2027-01-01, Codex, on `09f7a17`, as the founder passed it on: GO for pushing and merging, no findings.** That is the plan usage in
objective runs (protocol 1.34.0). Codex read the code and did not run the tests. The founder merged it as `e6e5833`.

**2027-01-01, Codex, on `940d12f`, as the founder passed it on: GO for pushing and merging. Milestone 2 is done, by its stated "done
when" conditions.** No live run has reached a plan limit: the stop at the limit is shown by tests with scripted providers only. Codex
did not run the test suite again. The founder merged it as `d654159`.

- [x] GO or NO-GO for `main`: GO on `264907f`
- [x] GO or NO-GO for the live stage `review`: GO on `264907f`, and it has run
- [ ] The change that came to `main` beside it, `d1a2925`: a worker that dies while the model answers, one that finishes late. A run cancelled
      while the model answers has been seen since, in `cancel`
- [x] GO or NO-GO for the live stage `whole`: GO on `9a09863`, and it has run
- [x] GO or NO-GO for a second run of `whole`: GO on `9a09863`, with `--crash`
- [x] The second run of `whole`: passed at `9a09863`
- [x] Whether milestone 2 is done: not yet on `9b2dbaf`, yes on `940d12f`
- [x] GO or NO-GO for the live stage `cancel`: GO on `9a09863`
- [x] The live stage `cancel`: passed at `9a09863`
- [x] Plan usage in objective runs, the last open point of milestone 2: GO on `09f7a17`, merged as `e6e5833`
