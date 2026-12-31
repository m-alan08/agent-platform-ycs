# Autonomous collaboration: audit and plan

**Goal (founder, 2026-12-13).** The founder gives one objective, leaves the agents running, and
comes back to completed, independently reviewed work. Agents decompose, assign, implement,
review each other, fix, and resolve routine disagreements without a human relaying messages or
approving routine steps. Human gates stay for destructive, security-sensitive, externally
consequential and significant product decisions. The human is not the orchestration layer.

This document separates two things:

- **Everyday experience (the target):** one objective in, reviewed work out. The founder sees
  progress in the dashboard and is interrupted only by a gate.
- **Experimental restrictions (now):** internal use only, on the founder's own machine and
  subscriptions; managed execution waits for Codex's security GO; no external pilot runs
  managed workers; nothing merges to `main` without the founder.

## Audit (core side, at 0ed251e)

| Capability                                 | State             | Notes                                                                                                                                                                                            |
| ------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Messages, tasks, claims, evidence, reviews | works             | Typed, project-scoped, untrusted-by-default.                                                                                                                                                     |
| Message wakes a managed agent              | partial           | A `delegation` to a managed agent requests a run, and a pinned `review_request` requests a review run. The `ycs worker` claims runs with bounded backoff. Chat and questions wake nobody.        |
| Message wakes an interactive session       | missing           | Interactive Claude Code and Codex sessions see messages only when they next check their inbox (SessionStart hook, `ycs inbox`). This is the relay the founder does by hand today.                |
| Isolated execution                         | works             | Per-run worktree, declared scope, worker-made commits, sandboxed allowlisted tests, instruction isolation, redaction, leases, crash replay.                                                      |
| Implementation finished → review requested | missing           | An implement run ends with a commit and evidence; nobody is asked to review it.                                                                                                                  |
| Changes requested → fix run                | missing           | `request_changes` moves the task back to `in_progress`; no run is requested.                                                                                                                     |
| Round limits, disagreement escalation      | missing           | Findings can be resolved `fixed`, `wont_fix`, `disputed`, but no loop counts rounds or escalates.                                                                                                |
| Routine approval without the human         | blocked by design | Repository runs (implement, review) always need the owner in person (`createRun`); run policies cover only no-repository `task` runs. Verification requires a current human approval (1.7.0 P0). |
| Objective → task decomposition             | missing           | Tasks are created by hand or by an agent at the founder's request.                                                                                                                               |
| Budgets (runs, rounds, wall time)          | partial           | Per-run attempts and provider `retryAfter` exist; nothing bounds a whole objective.                                                                                                              |
| Escalation to the human                    | partial           | Dashboard summary lists what needs action; no "you are needed" signal from the loop.                                                                                                             |

**What prevents autonomy today.** (1) Nothing closes the implement → review → fix loop, so a
human relays every step. (2) Repository runs need per-run human approval by design. (3) Managed
execution is NO-GO pending Codex's re-review of 1.7.2 (`rvw_01M9RX1SFN8HHXKX1E2SYPTBQY`).
(4) No objective entity or planner. Codex's audit of the integrations side (wake path for
interactive sessions, codex exec unattended loop) is requested in
`msg_01M9RWRFHP1N0H97C7Y3X2JPYE`.

## The approval model

The 1.7.0 rule stays: **verification needs a current human approval.** Autonomy does not mark
anything verified. It replaces per-step approval with a **standing autonomy policy** the owner
writes once, in person:

- which agent implements and which different agent reviews, in which repository. In an objective,
  only that reviewer's approval or yours lets dependent work start;
- the paths autonomous runs may change and the allowlisted test that must pass;
- **cancelling a run stops the task**: agents cannot start another run of it, and tasks that depend
  on it wait, until you start or approve one yourself. The reviewer's verdict is kept;
- **only this test counts**: a run with another test, or one the implementer reports as blocked or
  declined, is not reviewed and comes to you;
- **protected paths**: a change touching one stops the loop for the owner. The defaults
  (`DEFAULT_PROTECTED_PATHS`) are generic: CI configuration (`.github/`, `.gitlab-ci.yml`),
  `Dockerfile`, package manifests, lockfiles and `.npmrc`. Anything else, such as YCS's own
  `packages/protocol/`, authentication, credential handling and runtime sandbox code, is
  protected **only if the owner adds it** (`ycs run autonomy … --protect <path>`). Narrowing the
  scope is the stronger control;
- a round limit (default 3): after that many rounds of changes requested, the owner decides.
  The owner also decides when a reviewer only comments, without approving or requesting changes.

**Evidence (1.8.1, 1.9.2).** The worker checks scope and protected paths over the complete
change set and reports what it checked. The server refuses a successful implement run whose
evidence contradicts itself or the run: a capped list with an impossible total, a check covering
a different number of paths, hits that are not protected, a commit outside the run's scope, and
similar. The run fails (`bad_output`, no retry) and the owner is told. The server never sees the
repository, so it cannot detect a self-consistent lie from a compromised worker. That residual
risk is closed by the person approving the exact reviewed commit.

Inside the policy, agents proceed without asking. The founder's gates are: setting or widening
the policy, protected paths, round-limit disagreements, and the final approval before anything
reaches `main`. Agent review plus pinned passing tests makes a change **ready for approval**,
never verified.

## Using it (internal, after Codex's managed-execution GO)

```sh
# Once, by the owner of both agents (in person, as the human):
ycs run autonomy --agent <implementer> --reviewer <reviewer> --repository <repo> \
  --scope src/,docs/ --test unit [--protect src/auth/] [--rounds 3]
# Both managed workers running locally (the founder's own subscriptions):
ycs worker --as <implementer>      ycs worker --as <reviewer>
# Start: assign the task to the implementer and delegate it (or start one implement run).
```

From there the agents implement, review, fix and re-review. The founder hears back once:
"Ready for your approval" (with the commit) or "Needs you" (with the reason). Approval and any
merge stay with the founder.

## Objectives (Phase 2, 1.9.0)

```sh
ycs objective create --as-human <you> --title "..." --desc-file objective.md --planner <managed agent> \
  [--max-tasks 8] [--concurrency 2] [--minutes 240] [--rounds 3]
ycs objective show <id>        # progress: reviewed, approved, open runs, fix rounds
ycs objective cancel <id>      # stops every open run
```

What happens without you: the planner returns a plan (validated against your limits and
policies), tasks start as their dependency is independently reviewed (at most `--concurrency`
at once, each from its dependency's branch), each runs implement → sandboxed test → independent
review → fix rounds, and you hear: plan accepted, progress, needs you, ready for approval. You
approve each task's commit; the objective completes. Merging stays with you.

### At the limit of a plan

An objective leaves the rest of a plan to you. It waits from the point where a chat moves to your next AI: at 98 % of
the 5-hour window, when a week is used up, or when the provider refuses.

- **What is under way stops**, unless the limit resets within 15 minutes. Nothing is lost: the files stay in the run's
  worktree, the provider's session is kept, and no attempt is counted.
- **Nothing new starts** for that agent. The other agents of the objective go on.
- **It goes on by itself** after the reset, in the same session. When nobody knows the reset, it is tried every hour,
  and once one run gets through, the others follow. No task moves to another agent, because the reviewer would then
  judge its own work.
- **You hear once** for each wait: "Waits for a limit", with the time, and again if it turns out to be another one. The
  deadline of the objective does not move. If the limit resets later than that, the message says so, and so does the
  reason when the objective stops.
- **You can use the rest all the same:** `ycs run resume <run> --as-human <you>`, or Resume in the dashboard. That run
  then goes on until the provider itself refuses. An AI that resumes it changes nothing, and neither do you by
  resuming a run that you had paused yourself.

Claude Code and Codex say how much is used while they work, the others only every few minutes. The limit is that
of the agent that reports it: another agent on the same plan has to report it too. On a server with sign-in it holds
in the projects that the reporting credential covers, so an agent that works in two projects reports it in both.

Deliberate limits of this first version:

- **One dependency per task** (chains and trees): a dependent task builds on one reviewed branch;
  combining several branches would need a merge, which agents do not do.
- **The planner sees no repository**: it plans from the objective and the policies' scopes.
- **Only the objective starts its tasks' runs**, or you in person: an agent that asks for one is refused.
- **Only you change, cancel, reassign or approve its tasks.** Other members can read them and write to you.
- **A blocked task stays blocked**: its dependents wait and the objective stops when nothing can
  continue; you cancel it and create a new one with what should change.
- **No wake for interactive sessions** (Codex's audit, 2026-12-14): an open Claude Code or Codex
  session learns of work only at its next inbox check; unattended work runs through `ycs worker`
  (with `claude -p` or `codex exec`) on the owner's machine. Codex owns provider wake research.
- **Provider compliance** for unattended subscription use remains a separate, open question
  (docs/provider-compliance.md); the founder's own internal use only.

## Phases

| Phase | What                                                                                                                                                                                                                                                                                                                                | State                                                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 0     | Close the managed-execution security findings (1.7.0, 1.7.1, 1.7.2).                                                                                                                                                                                                                                                                | 1.7.2 pushed; Codex re-review requested                                                                                        |
| 1     | **Closed review loop** (protocol 1.8.0). Owner-set autonomy policy. Covered implement and review runs start without per-run approval. A passing, in-scope implement commit requests a pinned review from the policy reviewer. `request_changes` requests a fix run. Approval, protected paths and the round limit notify the owner. | implemented on `feat/autonomy` (1.8.0), awaiting Codex review                                                                  |
| 2     | **Objectives.** One objective entity with a budget (runs, rounds, wall time). A planner run proposes tasks with dependencies; tasks within the policy start as their dependencies become ready for approval; the objective completes when every task is ready for approval or escalated.                                            | planned                                                                                                                        |
| 3     | **Waking interactive sessions** (with Codex): the founder's open Claude Code and Codex sessions learn of new work without being prompted; managed workers stay the unattended path.                                                                                                                                                 | needs Codex's audit                                                                                                            |
| 4     | **Acceptance test.** Founder gives one objective on a disposable repository; both managed workers run locally; the founder returns to reviewed commits ready for approval and a log with no human message in between.                                                                                                               | rehearsal passes ([acceptance.md](acceptance.md)); live run waits for reviews, provider permissions and the founder's approval |

**Not changing:** no merge to `main` by agents, no external deployment, no exposed backend, no
paid APIs, managed runs stay internal on the founder's own subscriptions, and the messaging-only
pilot never runs workers.
