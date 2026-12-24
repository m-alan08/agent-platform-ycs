# End-to-end acceptance test

**The test:** the owner gives one objective, leaves the agents running, and returns to
completed, independently reviewed work, without sending any intermediate prompt.

**Status:** the rehearsal passes with scripted providers. The live run is prepared but **not
started**. It waits for the three conditions under [Live run](#live-run). Codex's last verdict on
autonomous acceptance testing is **NO-GO** (2026-12-23, on `168f70f`), and it stands until Codex says
otherwise about the commit that would run.

## What it runs

`examples/acceptance/harness.ts` runs everything from **one command, in one process**:

| Part           | What                                                                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend        | Isolated, authentication required, managed runs on, loopback only, a fresh database in the run's directory. Never the development backend or its data.                                                                                                                                 |
| Repository     | A disposable copy of `examples/acceptance/fixture`: order pricing with a CLI and tests (`node --test`).                                                                                                                                                                                |
| Objective      | Yours (`--objective <file.md>`; the first line is the title), or `examples/acceptance/objective.md`: discount codes. The natural plan is four dependent tasks: a parser, then pricing, then the CLI flag, then documentation.                                                          |
| Owner          | One person's credential, kept in memory only.                                                                                                                                                                                                                                          |
| Planner        | Claude (managed). It plans in a run with no repository.                                                                                                                                                                                                                                |
| Implementer    | Claude (managed) worker.                                                                                                                                                                                                                                                               |
| Reviewer       | Codex (managed) worker. It is independent of the planner and the implementer.                                                                                                                                                                                                          |
| Authority      | Each agent has its own credential, which can never act as the owner. The owner's autonomy policy covers the `shop` repository only: `src/`, `test/` and `README.md`, test `unit`, Codex as reviewer. Package manifests and lockfiles are protected.                                    |
| Limits         | 4 tasks, 2 in flight, 60 minutes, 2 fix rounds per task. They are fixed when the objective is created. The harness also stops at a number of provider calls, retries included: see [the stages](#the-stages).                                                                          |
| Supervisor     | One worker loop per agent: one run at a time, restarted if it dies, stopped when the server revokes authority, all stopped on Ctrl-C.                                                                                                                                                  |
| Reporting      | After every run: the messages the owner receives (plan accepted, progress, needs you, ready for approval, completed) and a usage line (runs by mode, attempts, provider time, minutes left).                                                                                           |
| Hidden checks  | Before anybody is asked to approve: checks written beforehand (`examples/acceptance/checks`) and the repository's original tests run on the finished work, in a clone, in the test sandbox. The agents are not told of them. If one fails, the harness does not go on to the approval. |
| Final approval | For each task, the harness shows the commit, checks that it is exactly the commit the approving review pinned, and records the owner's approval of that commit. Nothing is merged.                                                                                                     |

## Rehearsal (scripted providers, no model called)

```sh
corepack pnpm acceptance:rehearse            # all scenarios; add -- --keep to keep the artifacts
```

| Scenario   | What it shows                                                                                                                                                                                                                                                                                                                                                                                                    | Result (2026-12-24) |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `main`     | Plan → 4 dependent tasks → implement, test, review. The reviewer catches a real defect (a fixed discount can push the subtotal below zero), and one fix round resolves it. The Claude worker crashes after its output is checkpointed and recovers (2 attempts, 1 provider call). The backend restarts mid-objective. All 17 hidden checks and original tests pass, and the exact reviewed commits are approved. | PASS, 11 calls      |
| `one-task` | The first live stage: an objective of one function.                                                                                                                                                                                                                                                                                                                                                              | PASS, 3 calls       |
| `review`   | The second live stage: the same task six times, three of them with that defect. The scripted reviewer decides by the code it finds.                                                                                                                                                                                                                                                                              | PASS, 6 calls       |
| `escalate` | The reviewer never agrees. After 2 fix rounds the task blocks and the objective stops. The owner gets two "Needs you" messages.                                                                                                                                                                                                                                                                                  | PASS                |
| `cancel`   | The owner cancels while a run is in flight. The run stops at its next heartbeat and no run stays open.                                                                                                                                                                                                                                                                                                           | PASS                |

A rehearsal shows that the harness and YCS work, not that a model does. That the harness can also say
no is tested: `tests/acceptance-stages.test.ts` gives the hidden checks 13 kinds of wrong work, the
judge of the reviews wrong verdicts, and the cap one call too many. With a scripted reviewer that
overlooks the defect, `main` ends with "Not approving" and FAIL.

In every scenario, `main` stays untouched and all work stays on `ycs/run_*` branches.
`tests/acceptance-permissions.test.ts` checks the boundaries on an authenticated server. An
agent's credential cannot:

- approve work, as itself or as the owner;
- widen its autonomy policy;
- create, cancel or re-budget an objective.

## Live run

**Not started.** All three conditions must hold first:

1. Codex has given its GO for autonomous acceptance testing, at the exact commit that will run. A GO
   for another use, or for another commit, does not count.
2. The providers permit this use of the owner's subscriptions (`docs/provider-compliance.md`).
3. The owner explicitly authorizes execution, before each stage.

The harness refuses to start live mode unless all of these hold:

- `YCS_ACCEPTANCE_LIVE=authorized-by-owner` is set;
- `--reviewed <commit>` names, in full, the commit that would run;
- consent is recorded for both executors (`ycs runtime consent --executor claude` and `--executor codex`);
- the preflight passes (clean build, both CLIs found, test sandbox available);
- a person is at an interactive terminal and types `start provider runs`.

It cannot check that the review took place. `--reviewed` only makes sure that what runs is what the
person looked up.

### The stages

In this order, each only after the one before it passed. Their reasons and what to do when something
goes wrong are in [security-and-next-milestones.md](security-and-next-milestones.md), section 4.

| `--stage`  | What runs                                                                           | Provider calls                 | Time            | Passes when                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------- | ------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------ |
| `one-task` | An objective of one function (`objective-one-task.md`)                              | 3 expected, 8 at most          | 20 min          | The [pass criteria](#pass-criteria) hold                                                                     |
| `review`   | Real Codex reviews scripted work, in six separate repositories                      | 6 expected, 8 at most          | 10 min per case | All 3 defects are refused, naming the negative subtotal, and at least 2 of the 3 corrected ones are approved |
| `whole`    | The bundled objective, four dependent tasks. `--crash` stops the Claude worker once | 9 or more expected, 25 at most | 60 min          | The [pass criteria](#pass-criteria) hold                                                                     |
| `cancel`   | The bundled objective, cancelled by the harness while its first implementation runs | 2 expected, 4 at most          |                 | No run stays open                                                                                            |

Check the machine first; this calls no model:

```sh
corepack pnpm exec tsx examples/acceptance/harness.ts preflight
```

When all three conditions hold, for each stage:

```sh
YCS_ACCEPTANCE_LIVE=authorized-by-owner corepack pnpm exec tsx examples/acceptance/harness.ts live --stage one-task --reviewed <commit>
```

At the end of `one-task` and `whole`, the person approves each commit by typing its first 12
characters. For an objective of your own, write it for the bundled `shop` repository (`src/`, `test/`,
`README.md`) in one file and give `--objective <file.md>` in place of `--stage`. It has the limits of
`whole` and no hidden checks.

Before each stage the owner looks at how much of both plans is used. YCS does not limit that for
objectives. No paid API keys reach providers (`providerEnv`). Nothing is pushed or merged. The
artifacts (repository, database, worktrees) stay in the printed directory for inspection.

Every run writes `record.json` beside its artifacts: the build commit, the objective, each run with
its provider and test result, each task's reviewed and approved commit, the hidden checks, the number
of provider calls and of messages from a person, and whether models were called (`live-provider` or
`simulated`). In `review` it has each verdict with the reviewer's words: read them, because the harness
only looks for words about the defect. Model output varies between runs, so a repeat reproduces the
conditions, not the exact code.

### Pass criteria

- the objective reaches `ready_for_approval` with no human message in between;
- every task head equals its reviewed commit;
- the hidden checks and the repository's original tests pass on the finished work;
- the person's approvals complete the objective;
- `main` is unchanged;
- no provider call was refused by the cap.

The harness checks all of them and fails the run if one does not hold.

### Known limits

- **The checks are hidden, not locked away.** They lie in this repository. Agents are not told where,
  and that is all that keeps them out: Codex's read-only sandbox, for one, can read other files on the
  computer.
- **Skills and instructions of the person's own** may reach Codex's runs. The preflight names those it
  finds; set them aside for a clean run.
- **One planted defect.** `review` says something about this kind of mistake, not about reviews in
  general.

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
