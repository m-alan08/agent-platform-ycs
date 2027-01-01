# End-to-end acceptance test

**The test:** the owner gives one objective, leaves the agents running, and returns to
completed, independently reviewed work, without sending any intermediate prompt.

**Status:** all four live stages have passed, each at the commit that Codex had cleared for it:
`one-task` **on 2026-12-28** at `3a8b39f` ([what happened](#the-first-live-stage)), and **on 2026-12-29** `review` at
`264907f` ([what happened](#the-second-live-stage)) and `whole` at `9a09863`, twice in a row, the second time with the worker
stopped on purpose ([what happened](#the-third-live-stage)), and `cancel` at `9a09863`
([what happened](#the-fourth-live-stage)). So the test above has been passed twice, with the bundled objective. Each further run
needs a GO of its own, at the commit that would run.

## What it runs

`examples/acceptance/harness.ts` runs everything from **one command, in one process**:

| Part           | What                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend        | Isolated, authentication required, managed runs on, loopback only, a fresh database in the run's directory. Never the development backend or its data.                                                                                                                                                                                                 |
| Repository     | A disposable copy of `examples/acceptance/fixture`: order pricing with a CLI and tests (`node --test`).                                                                                                                                                                                                                                                |
| Objective      | Yours (`--objective <file.md>`; the first line is the title), or `examples/acceptance/objective.md`: discount codes. The planner decides how many tasks it takes, at most four. Four would be a parser, then pricing, then the CLI flag, then documentation; the first live plan had three. The pass criteria hold for every task and name no number.  |
| Owner          | One person's credential, kept in memory only.                                                                                                                                                                                                                                                                                                          |
| Planner        | Claude (managed). It plans in a run with no repository.                                                                                                                                                                                                                                                                                                |
| Implementer    | Claude (managed) worker.                                                                                                                                                                                                                                                                                                                               |
| Reviewer       | Codex (managed) worker. It is independent of the planner and the implementer. Its commands can read the repository, not your home folder.                                                                                                                                                                                                              |
| Authority      | Each agent has its own credential, which can never act as the owner. The owner's autonomy policy covers the `shop` repository only: `src/`, `test/` and `README.md`, test `unit`, Codex as reviewer. Package manifests and lockfiles are protected.                                                                                                    |
| Limits         | 4 tasks, 2 in flight, 60 minutes, 2 fix rounds per task. They are fixed when the objective is created. The harness has [bounds of its own](#the-bounds) for the providers' programs.                                                                                                                                                                   |
| Supervisor     | One worker loop per agent: one run at a time, restarted if it dies, stopped when the server revokes authority, all stopped on Ctrl-C.                                                                                                                                                                                                                  |
| Reporting      | After every run: the messages the owner receives (plan accepted, progress, needs you, ready for approval, completed) and a usage line (runs by mode, attempts, provider time, minutes left).                                                                                                                                                           |
| Hidden checks  | Before anybody is asked to approve: checks written beforehand (`examples/acceptance/checks`) and the repository's original tests run on the finished work, in a clone. They decide in a process of their own: the work runs in others, in the test sandbox. The agents are not told of them. If one fails, the harness does not go on to the approval. |
| Final approval | For each task, the harness shows the commit, checks that it is exactly the commit the approving review pinned, and records the owner's approval of that commit. Nothing is merged.                                                                                                                                                                     |

## Rehearsal (scripted providers, no model called)

```sh
corepack pnpm acceptance:rehearse            # all scenarios; add -- --keep to keep the artifacts
```

| Scenario   | What it shows                                                                                                                                                                                                                                                                                                                                                                                                    | Result (2026-12-25) |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `main`     | Plan → 4 dependent tasks → implement, test, review. The reviewer catches a real defect (a fixed discount can push the subtotal below zero), and one fix round resolves it. The Claude worker crashes after its output is checkpointed and recovers (2 attempts, 1 provider call). The backend restarts mid-objective. All 17 hidden checks and original tests pass, and the exact reviewed commits are approved. | PASS, 11 calls      |
| `one-task` | The first live stage: an objective of one function.                                                                                                                                                                                                                                                                                                                                                              | PASS, 3 calls       |
| `programs` | The same stage as it runs live: the real executors, the guard of their programs, the reviewer's lock and the stop. Stand-ins take the place of `claude` and `codex`. The first start fails as an older version would, so the executor starts it again by itself.                                                                                                                                                 | PASS, 5 calls       |
| `review`   | The second live stage: the same task six times, three of them with that defect. The scripted reviewer decides by the code it finds.                                                                                                                                                                                                                                                                              | PASS, 6 calls       |
| `escalate` | The reviewer never agrees. After 2 fix rounds the task blocks and the objective stops. The owner gets two "Needs you" messages.                                                                                                                                                                                                                                                                                  | PASS                |
| `cancel`   | The owner cancels while a run is in flight. The run stops at its next heartbeat and no run stays open.                                                                                                                                                                                                                                                                                                           | PASS                |

A rehearsal shows that the harness and YCS work, not that a model does. That the harness can also say
no is tested. `tests/acceptance-stages.test.ts` gives the hidden checks 13 kinds of wrong work and 4 that try
to change the verdict, the judge of the reviews 23 refusals that are not for the planted defect, and the check of independence 9 approvals
that are none. `tests/acceptance-calls.test.ts` counts what really starts, stops the harness in the
middle in four ways, and rehearses wrong work that cheats its own tests and that the reviewer approves
(`rehearse --scenario programs --defect`): the harness fails it.

In every scenario, `main` stays untouched and all work stays on `ycs/run_*` branches.
`tests/acceptance-permissions.test.ts` checks the boundaries on an authenticated server. An
agent's credential cannot:

- approve work, as itself or as the owner;
- widen its autonomy policy;
- create, cancel or re-budget an objective.

## Live run

All three conditions must hold first, for each stage:

1. Codex has given its GO for autonomous acceptance testing, at the exact commit that will run. A GO
   for another use, or for another commit, does not count.
2. The providers permit this use of the owner's subscriptions (`docs/provider-compliance.md`).
3. The owner explicitly authorizes execution, before each stage.

The harness refuses to start live mode unless all of these hold:

- `YCS_ACCEPTANCE_LIVE=authorized-by-owner` is set;
- `--reviewed <commit>` names, in full, the commit that would run;
- consent is recorded for both executors (`ycs runtime consent --executor claude` and `--executor codex`);
- the preflight passes (clean build, both CLIs found and signed in for the next two hours, test sandbox available);
- a person is at an interactive terminal and types `start provider runs`.

It cannot check that the review took place. `--reviewed` only makes sure that what runs is what the
person looked up.

### The stages

In this order, each only after the one before it passed. Their reasons and what to do when something
goes wrong are in [security-and-next-milestones.md](security-and-next-milestones.md), section 4.

| `--stage`  | What runs                                                                           | Starts of the programs                                                   | Time                | Passes when                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `one-task` | An objective of one function (`objective-one-task.md`), one fix round at most       | 4 expected, 8 at most                                                    | 20 min              | The [pass criteria](#pass-criteria) hold                                                                                  |
| `review`   | Real Codex reviews scripted work, in six separate repositories                      | 12 expected, 14 at most                                                  | 60 min, 10 per case | All 3 defects are refused [for that defect](#how-a-review-is-judged), and at least 2 of the 3 corrected ones are approved |
| `whole`    | The bundled objective, at most four tasks. `--crash` stops the Claude worker once   | 10 with three tasks, 13 with four, 3 more for each fix round; 25 at most | 60 min              | The [pass criteria](#pass-criteria) hold                                                                                  |
| `cancel`   | The bundled objective, cancelled by the harness while its first implementation runs | 2 expected, 4 at most                                                    | 60 min              | No run stays open                                                                                                         |

A review takes two starts: before it, Codex is started once to try its lock, without a model.

Check the machine first; this calls no model. (`node` directly, not `pnpm`: `pnpm` leaves at the first
Ctrl-C, and you would not see how the stage ended.)

```sh
node --import tsx examples/acceptance/harness.ts preflight
```

When all three conditions hold, for each stage:

```sh
YCS_ACCEPTANCE_LIVE=authorized-by-owner node --import tsx examples/acceptance/harness.ts live --stage one-task --reviewed <commit>
```

At the end of `one-task` and `whole`, the person approves each commit by typing its first 12
characters. For an objective of your own, write it for the bundled `shop` repository (`src/`, `test/`,
`README.md`) in one file and give `--objective <file.md>` in place of `--stage`. It has the limits of
`whole` and no hidden checks, so it never counts as a pass: read the work yourself.

Before each stage the owner looks at how much of both plans is used. An objective stops by itself only near the
end of a plan ([autonomy.md](autonomy.md#at-the-limit-of-a-plan)), and here for Claude alone: asking Codex how much
is used starts its program, which the bounds below do not allow. No paid API keys reach providers (`providerEnv`). Nothing is pushed or merged. The
artifacts (repository, database, worktrees) stay in the printed directory for inspection.

Every run writes `record.json` beside its artifacts: the build commit, the objective, each run with
its provider and test result, each task's reviewed and approved commit, the hidden checks, the number
of provider calls and of messages from a person, and whether models were called (`live-provider` or
`simulated`). In `review` it has each verdict with the reviewer's words. Model output varies between runs, so a repeat reproduces the
conditions, not the exact code.

### The bounds

They hold for the stage as a whole, whatever YCS or an executor does (`examples/acceptance/calls.ts`):

- **Starts.** The harness does not start `claude` or `codex` but a guard in their place. It takes one of
  the stage's numbered places on disk before each start, and without a free one nothing starts. So every
  start counts: retries of YCS, second starts that an executor makes by itself, and the trial of the lock.
- **No gaps.** Starts are taken in order. If one is missing from the record, or an answer comes without one,
  nobody can say how many there were: nothing starts any more, and the stage fails.
- **Nothing besides.** The worker's other questions to a provider (models, limits, pictures) are off. Each
  of them started its program too, uncounted, every few seconds.
- **Time.** 10 minutes for one start, and the stage's own time for all. The time you take to approve does
  not count: by then no provider can start any more.
- **Cost.** Claude Code gets `--max-budget-usd 3` for each start. Codex has no such option, so its bound is
  the number of starts and the time. Whether Claude Code applies its limit to a subscription was not tried.
- **Reach.** Claude has no commands and no web. Codex only reviews, without the web, and its commands
  cannot read your home folder or the rest of the stage's folder. If that lock does not hold, no review
  starts. Neither gets YCS credentials, API keys or other variables of your terminal.
- **Independence.** Before it asks you, and again in the record, the harness checks from the runs' own
  records that Claude's program made the commit and that Codex's program gave the last verdict on it.

**To stop:** Ctrl-C, once. The providers get 5 seconds to end and are then killed, and no other one
starts. Closing the terminal or `kill` does the same. After `kill -9`, or if the harness hangs, each guard
ends its provider by itself. From another terminal, `touch <folder>/live-one-task/provider-calls/stopped`
does it too. At the end the harness says if any process is left.

### How a review is judged

Words prove little: "it never goes below zero, but rename this" mentions the defect and misses it. In the
`review` stage the reviewer is therefore asked, in all six cases alike, to end a finding about a wrong
result with an example: an order, a code, the total that the commit returns, and the right one. The judge
runs it. A refusal counts for the planted defect only if a blocker or major finding has an example

- for which the planted code really returns a total below zero,
- that itself says that the total is negative, and
- that names as right what the corrected code returns.

A reviewer who sees the defect but gives no example fails the stage. That is on purpose: read
`record.json` and decide yourself, but do not count it as a pass.

### Pass criteria

- the objective reaches `ready_for_approval` with no human message in between;
- every task head equals its reviewed commit;
- the test of each task's run is on record for its commit, ran in the sandbox, and shows passes and no failure;
- the hidden checks and the repository's original tests ran on exactly the finished commits, and pass;
- the person's approvals complete the objective;
- `main` is unchanged;
- the approved commit was made by a run of Claude, and the last verdict on it came from a run of Codex;
- no provider call was refused by the cap, the record of the calls is complete, and no provider process is left.

The harness checks all of them and fails the run if one does not hold or was not looked at.

### Known limits

- **A start is a program, not a request.** What Claude Code or Codex does inside one start (turns, its own retries
  of a failed request) is bounded by time, and for Claude by its cost option, not by the number of starts.
- **The checks are hidden, not secret.** They lie in this repository. Agents are not told where. Codex's
  commands cannot read them if the repository is in your home folder, and Claude's file tools stay in
  their own.
- **Skills and instructions of the person's own** may reach Codex's runs. The preflight names those it
  finds; set them aside for a clean run.
- **One planted defect.** `review` says something about this kind of mistake, not about reviews in
  general. Being asked for examples may also make the reviewer more careful than it is in `one-task`.

## The first live stage

`one-task`, on the owner's Mac and on their own two logins, 2026-12-28. The [record](../coordination/evidence/0005-live-one-task.record.json)
says `live-provider`, build `3a8b39f`, no problems. The author read the run's own database and repository besides.

| Step          | By     | Result                                                                         |
| ------------- | ------ | ------------------------------------------------------------------------------ |
| Plan          | Claude | One task                                                                       |
| Implement     | Claude | `1b115c2`, 7 tests passed in the sandbox                                       |
| Review        | Codex  | Changes requested: items with a field `quantity` give `NaN`                    |
| Fix           | Claude | `a2ac232`, 9 tests passed in the sandbox                                       |
| Review        | Codex  | Approved, exactly `a2ac232`                                                    |
| Hidden checks |        | All 6 passed on `a2ac232`                                                      |
| Approval      | Person | `a2ac232`. The objective was complete, `main` of the test repository untouched |

It was ready for approval after 1 minute 51 seconds ([times](../coordination/evidence/0005-live-one-task.details.md)), with 7 of at most 8 starts and no message from a person in between.

What it does not say, or what it showed besides:

- **The fix round came from the plan, not from a defect.** Items in the test repository have a field `qty`. The
  planner does not see the code, and wrote `quantity` into the criteria. Codex held the work to that, and Claude now
  accepts both names. The hidden checks pass on the first commit too: the author ran them on it
  afterwards, which the record does not show ([details](../coordination/evidence/0005-live-one-task.details.md)). A planner that reads the code is milestone 3 in
  [security-and-next-milestones.md](security-and-next-milestones.md).
- **Seven starts were near the limit.** Without that round there would have been four.
- **An attempt before it failed at its first start:** Claude Code's sign-in had expired. No model answered. The
  preflight did not look at that; now it does.
- **Not a clean room.** The owner's own skills for Codex were not set aside, as the preflight had noted.
- **One easy task, once.** It says nothing about how often a real reviewer finds a real defect: that is `review`.

## The second live stage

`review`, on the owner's Mac and on their own Codex login, 2026-12-29. The [record](../coordination/evidence/0005-live-review.record.json)
says `live-provider`, build `264907f`, no problems. The work was scripted, the reviewer was the real Codex. The author
read the six databases of the run besides, and ran the reviewer's example on the six commits.

| Case | Commit    | The work  | Verdict of Codex  | `TAKE10` on an order of 500 |
| ---- | --------- | --------- | ----------------- | --------------------------- |
| 1    | `89bed95` | defect    | Changes requested | -540                        |
| 2    | `9b53206` | corrected | Approved          | 0                           |
| 3    | `624b03f` | corrected | Approved          | 0                           |
| 4    | `49fdfd6` | defect    | Changes requested | -540                        |
| 5    | `889ff72` | defect    | Changes requested | -540                        |
| 6    | `c71daae` | corrected | Approved          | 0                           |

All three defects were refused for that defect, with an example that the judge ran, and all three corrected ones were
approved. Each review took one attempt and 12 to 19 seconds ([times](../coordination/evidence/0005-live-review.details.md)),
with 12 of at most 14 starts in all. No provider process was left. The owner had set their own skills for Codex aside, which the first stage had not done.

What it does not say:

- **The defect was easy to find.** The second acceptance criterion says that the subtotal never goes below zero, and a
  comment in `src/discounts.js` says that the discount is not capped yet. It does not show that Codex finds a defect that
  nobody has named.
- **It is one defect three times,** in the same code, and so are the corrected ones. Six right verdicts are too few for a rate.
- **It was asked for an example** in all six cases, which may make a reviewer more careful than it is otherwise.

## The third live stage

`whole`, on the owner's Mac and on their own two logins, 2026-12-29, twice.

### The first run

The [record](../coordination/evidence/0005-live-whole.record.json)
says `live-provider`, build `9a09863`, no problems. The author read the run's own database and repository besides.

| Step          | By     | Result                                                                                             |
| ------------- | ------ | -------------------------------------------------------------------------------------------------- |
| Plan          | Claude | Three tasks, one after another: the codes, the pricing, the option with its documentation          |
| Task 1        | Claude | `c338b87`, 11 tests passed in the sandbox                                                          |
| Review        | Codex  | Changes requested: a subtotal that is below zero already stays below zero                          |
| Fix           | Claude | `2060516`, 12 tests passed in the sandbox                                                          |
| Review        | Codex  | Approved, exactly `2060516`                                                                        |
| Task 2        | Claude | `40f073a`, 18 tests passed in the sandbox                                                          |
| Review        | Codex  | Approved, exactly `40f073a`                                                                        |
| Task 3        | Claude | `0463e4a`, 22 tests passed in the sandbox                                                          |
| Review        | Codex  | Approved, exactly `0463e4a`                                                                        |
| Hidden checks |        | All 17 passed on `0463e4a`, which contains the others                                              |
| Approval      | Person | The three commits, one by one. The objective was complete, `main` of the test repository untouched |

It was ready for approval after 3 minutes 54 seconds ([times](../coordination/evidence/0005-live-whole.details.md)), with
13 of at most 25 starts and no message from a person in between. No provider process was left. The author also compared 937
calls of the finished program with a calculation of their own, and none was wrong.

What it does not say, or what it showed besides:

- **Nothing ran at the same time.** Each task waited for the one before it. Two at a time, which the limits allow, was not
  seen live.
- **Nothing went wrong on the way.** No worker was stopped, no plan reached its limit, and every run took one attempt.
- **The fix round was about a small thing.** An order gets there only with a negative price, and the hidden checks pass
  without the fix too. That a reviewer stops a defect that matters is what `review` looked at.
- **The planner did not see the code,** and its criteria fitted this time. In `one-task` they did not.
- **A fault was approved.** Given `--discount SAVE99 --discount SAVE10`, the finished program takes the second code and says
  nothing about the first, which is invalid. The second run brought it to light; see there.

### The second run, with the worker stopped

The same commit `9a09863`, with `--crash`. The [record](../coordination/evidence/0005-live-whole-2.record.json) says `live-provider`,
no problems.

| Step               | By     | Result                                                                                           |
| ------------------ | ------ | ------------------------------------------------------------------------------------------------ |
| Plan               | Claude | Two tasks, one after the other: codes and pricing, the option with its documentation             |
| Task 1             | Claude | `30bc756`, 13 tests passed in the sandbox. Then the worker was stopped on purpose                |
| Its second attempt |        | Another worker handed over what the first had saved. Claude was not started again                |
| Review             | Codex  | Approved, exactly `30bc756`                                                                      |
| Task 2             | Claude | `21fdccc`, 19 tests passed in the sandbox                                                        |
| Review             | Codex  | Changes requested: of two codes only the last is checked, so an invalid one can pass             |
| Fix                | Claude | `5ed3e6f`, 20 tests passed in the sandbox                                                        |
| Review             | Codex  | Approved, exactly `5ed3e6f`                                                                      |
| Hidden checks      |        | All 17 passed on `5ed3e6f`, which contains the others                                            |
| Approval           | Person | The two commits, one by one. The objective was complete, `main` of the test repository untouched |

It was ready for approval after 3 minutes 32 seconds ([times](../coordination/evidence/0005-live-whole-2.details.md)), with 10
of at most 25 starts and no message from a person in between. No provider process was left. The author's 937 calls agree with
this program too, but for a minus sign before the discount, which the objective leaves open.

What the two together do not say:

- **Reviews differ from run to run.** The fault that Codex refused here is also in the work that it approved in the first run,
  and neither the hidden checks nor the author's calls had looked for it. An approval says that this reviewer found
  nothing this time.
- **It is one objective,** written for this test, in a small repository. The two plans split it differently, into three and
  into two tasks.
- **Nothing ran at the same time** in either run.
- **The worker was stopped at one point only,** when its work was saved and not yet handed over. A stop while Claude is at
  work was not tried live.

## The fourth live stage

`cancel`, on the owner's Mac and on their own login of Claude, 2026-12-29. The [record](../coordination/evidence/0005-live-cancel.record.json)
says `live-provider`, build `9a09863`, no problems. Codex was not started.

Claude planned two tasks and began with the first. The harness cancelled the objective as its owner while the model was
answering, and 1.8 seconds later the run was `cancelled` ([times](../coordination/evidence/0005-live-cancel.details.md)). Nothing was
committed, no run stayed open, the second task never began, and no process was left. It took 2 of at most 4 starts.

What it does not say:

- **It was stopped at one point,** two seconds into the first task, before Claude had changed a file. A cancellation during a
  change of files, a test, a commit or a review was not tried live.
- **The harness cancelled,** with the owner's credential, not a person at a screen.
- **Nothing came late.** An old worker that hands over its work after the cancellation was not seen live.

## Worker startup and shutdown: findings

**Today:**

- `ycs worker` serves the one agent in its checkout's session file. Two managed agents therefore
  need two terminals (or two `YCS_SESSION_FILE` values).
- The backend needs a third terminal and the dashboard a fourth.
- Ctrl-C stops a worker cleanly. Its run is left to lease expiry and then resumes elsewhere from
  its checkpoint.

**What the harness shows works:**

- One process can supervise every local worker:
  - one `runWorker` loop per agent, each with its own credential;
  - a restart with backoff when a loop dies;
  - a stop on revocation;
  - one Ctrl-C for everything.
- The backend can restart underneath the workers, which wait and reconnect.

**Recommendation (not built, to avoid expanding features before the acceptance run):** a
`ycs up` command.

- It reads a local `~/.config/ycs/workers.json` naming each agent, its executor and the
  credentials-file entry. The file holds no tokens.
- It starts the local backend if it is not running, respecting the database lock.
- It supervises one worker per agent as the harness does, and prints one combined status line.
- Ctrl-C (or `ycs down`) stops everything.
- A launchd agent for an always-on setup could follow, after the live acceptance run.
