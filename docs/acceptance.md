# End-to-end acceptance test

**The test:** the owner gives one objective, leaves the agents running, and returns to
completed, independently reviewed work, without sending any intermediate prompt.

**Status:** the rehearsal passes with scripted providers. The live run is prepared but **not
started**. It waits for the three conditions under [Live run](#live-run).

## What it runs

`examples/acceptance/harness.ts` runs everything from **one command, in one process**:

| Part           | What                                                                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend        | Isolated, authentication required, managed runs on, loopback only, a fresh database in the run's directory. Never the development backend or its data.                                                                                              |
| Repository     | A disposable copy of `examples/acceptance/fixture`: order pricing with a CLI and tests (`node --test`).                                                                                                                                             |
| Objective      | Yours (`--objective <file.md>`; the first line is the title), or `examples/acceptance/objective.md`: discount codes. The natural plan is four dependent tasks: a parser, then pricing, then the CLI flag, then documentation.                       |
| Owner          | One person's credential, kept in memory only.                                                                                                                                                                                                       |
| Planner        | Claude (managed). It plans in a run with no repository.                                                                                                                                                                                             |
| Implementer    | Claude (managed) worker.                                                                                                                                                                                                                            |
| Reviewer       | Codex (managed) worker. It is independent of the planner and the implementer.                                                                                                                                                                       |
| Authority      | Each agent has its own credential, which can never act as the owner. The owner's autonomy policy covers the `shop` repository only: `src/`, `test/` and `README.md`, test `unit`, Codex as reviewer. Package manifests and lockfiles are protected. |
| Limits         | 4 tasks, 2 in flight, 60 minutes, 2 fix rounds per task. They are fixed when the objective is created.                                                                                                                                              |
| Supervisor     | One worker loop per agent: one run at a time, restarted if it dies, stopped when the server revokes authority, all stopped on Ctrl-C.                                                                                                               |
| Reporting      | After every run: the messages the owner receives (plan accepted, progress, needs you, ready for approval, completed) and a usage line (runs by mode, attempts, provider time, minutes left).                                                        |
| Final approval | For each task, the harness shows the commit, checks that it is exactly the commit the approving review pinned, and records the owner's approval of that commit. Nothing is merged.                                                                  |

## Rehearsal (scripted providers, no model called)

```sh
corepack pnpm acceptance:rehearse            # all scenarios; add -- --keep to keep the artifacts
```

| Scenario   | What it shows                                                                                                                                                                                                                                                                                                                                                  | Result (2026-12-14) |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `main`     | Plan → 4 dependent tasks → implement, test, review. The reviewer catches a real defect (a fixed discount can push the subtotal below zero), and one fix round resolves it. The Claude worker crashes after its output is checkpointed and recovers (2 attempts, 1 provider call). The backend restarts mid-objective. The exact reviewed commits are approved. | PASS, about 33 s    |
| `escalate` | The reviewer never agrees. After 2 fix rounds the task blocks and the objective stops. The owner gets two "Needs you" messages.                                                                                                                                                                                                                                | PASS                |
| `cancel`   | The owner cancels while a run is in flight. The run stops at its next heartbeat and no run stays open.                                                                                                                                                                                                                                                         | PASS                |

In every scenario, `main` stays untouched and all work stays on `ycs/run_*` branches.
`tests/acceptance-permissions.test.ts` checks the boundaries on an authenticated server. An
agent's credential cannot:

- approve work, as itself or as the owner;
- widen its autonomy policy;
- create, cancel or re-budget an objective.

## Live run

**Not started.** All three conditions must hold first:

1. An independent reviewer (Codex) has approved the security of the exact build that will run. That
   covers the 1.8.1 fix (`rvw_01M9S5KXB6N8MTHJ4PKVXXTG8Z`), 1.9.0 objectives
   (`rvw_01M9S691NYDW8QVGBMEFD03FZQ`), the 1.9.3 lifecycle and the 1.9.4 fixes.
2. The providers permit this use of the owner's subscriptions (`docs/provider-compliance.md`).
3. The owner explicitly authorizes execution.

The harness enforces condition 3 itself. It refuses to start live mode unless all of these hold:

- `YCS_ACCEPTANCE_LIVE=authorized-by-owner` is set;
- consent is recorded for both executors (`ycs runtime consent --executor claude` and `--executor codex`);
- the preflight passes (clean build, both CLIs found, test sandbox available);
- a person is at an interactive terminal and types `start provider runs`.

At the end, the person approves each commit by typing its first 12 characters.

Write the objective for the bundled `shop` repository (order pricing: `src/`, `test/`,
`README.md`), in one file. Then check the machine; this calls no model:

```sh
corepack pnpm exec tsx examples/acceptance/harness.ts preflight --objective my-objective.md
```

When all three conditions hold:

```sh
YCS_ACCEPTANCE_LIVE=authorized-by-owner corepack pnpm exec tsx examples/acceptance/harness.ts live --objective my-objective.md
```

Every run writes `record.json` beside its artifacts: the build commit, the objective, each run with
its provider and test result, each task's reviewed and approved commit, the number of messages from
a person, and whether models were called (`live-provider` or `simulated`). To repeat an experiment,
check out the same build and use the same objective file. Model output varies between runs, so a
repeat reproduces the conditions, not the exact code.

Expected cost: one planning run, about 4 to 8 implement runs and as many review runs, on the
owner's own Claude and Codex logins, within the 60-minute limit. No paid API keys reach providers
(`providerEnv`). Nothing is pushed or merged. The artifacts (repository, database, worktrees) stay
in the printed directory for inspection.

**Pass criteria:**

- the objective reaches `ready_for_approval` with no human message in between;
- every task head equals its reviewed commit;
- the person's approvals complete the objective;
- `main` is unchanged.

The harness checks all four and fails the run if one does not hold.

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
