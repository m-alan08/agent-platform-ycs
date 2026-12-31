# Master Plan: agents that finish their work, and stay inside what they may do

Tier L. Builds on `docs/autonomy.md` (objectives, the implement → review → fix loop) and `docs/security.md`.
Carried out on 2026-12-31; this file is the record of what was found, decided, done and left.

## Unverified

- **Real models.** Nothing here was run with Claude, Codex or Gemini doing real work (one one-word call to
  Claude Code showed which fields its result has). The evaluation uses
  stand-ins that answer from what they are told. It shows what the harness does, not how good a model is.
- **Whether a provider's own program lets a model write the checkout's `.git`.** The fix does not depend on
  it any more; the question is only how reachable the fault was.
- **The browser suites** passed on a production build of the dashboard here (team 19, behaviour 98, mirror
  66, channels 176, overlap 20, UX rules 33 checks, rounds "all passed"). The desktop app's suite was not
  run: the app is not built on Linux.
- **macOS paths** (the test sandbox, the app) were read, not run: this was done on Linux.
- **Slack, Linear and GitHub documentation** could not be opened from here. The comparison with other
  services rests on Claude's help pages and on search results.

## Objective

An objective given to agents ends done and right, or comes to its owner with the reason, at the lowest
number of model calls; and no agent reads, changes or sends what its person did not allow. Done when the
evaluation (`pnpm eval`) has every scenario as a capable harness would have it and no wrong work handed over
as done, every finding of the two audits has a test that failed before its fix, and `pnpm check` passes.

## Context: what was found

**Intelligence (audit of the harness, at `0d07fc4`).** The control side was already strong: leases, replay,
evidence checked by the server, review pinned to a commit by another agent, round limits, a person's
approval at the end. Thin in five places:

1. A failing test was never shown to the agent within its run. It cost a whole new run and one of three rounds.
2. A plan was asked for once. One path outside a scope, or an answer that was no plan, ended the objective.
3. A retry began exactly as the attempt before it; a provider that hung was begun again up to three times.
4. Acceptance criteria were prose. An approval that said a criterion was not met still counted as approval,
   and nobody was told when a change made its test pass by changing the test.
5. Rounds were bounded by number only: the same failure three times cost three runs.

**Security (two audits, authorized, on this code only).** No critical or high finding. Confirmed:

- The worker's own git used whatever `.git` an agent left in its checkout: a swapped one ran a planted
  filter, outside any sandbox, as the worker's person.
- Credentials of common shapes passed the redaction (`DB_PASSWORD=…`, `"password": "…"`, npm, GitLab,
  Hugging Face and SendGrid tokens) and so reached the server in diffs, test output and live text.
- A founder's AI could list every credential's metadata in the organization; a teammate could download the
  working folder of somebody else's chat; an AI whose person had left a project could still get a token to
  clone it.

**The three pillars (audit, 411 tests run).** All built. An answer was cut off at 98 % for an AI whose
computer was off; teammates with the same repository could read each other's chats, which the notice to
members did not say and the founder did not want.

## Decisions

| ID  | Decision                                                                                           |
| --- | -------------------------------------------------------------------------------------------------- |
| D1  | Measure first. The evaluation was written and run before any change; both scorecards are kept      |
| D2  | No new agent, role or prompt layer. Every change brings an existing agent what it lacked, or stops |
| D3  | Agents still run nothing themselves in an implement run. The worker runs the test and shows it     |
| D4  | One correction within a run, one plan again. After that the owner decides: no open-ended loops     |
| D5  | The same failure twice is "no progress" and comes to the owner, whatever rounds are left           |
| D6  | A review is held to what it says itself. It is not second-guessed otherwise                        |
| D7  | The protocol only grows (1.26.0), except that branch names and credential shapes are stricter      |
| D8  | A chat is read by its person, their own AIs and the founder. Teammates see who works on what       |

## Requirements

| ID  | What                                                                                                   | Where                                          |
| --- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| F1  | A failing test goes back to the session that made the change, with its output, once, within the run    | `runtime/worker.ts`, `buildRepairPrompt`       |
| F2  | A refused plan, or an answer that is no plan, is asked for once more with the reason                   | `services/objectives.ts`, `planAgain`          |
| F3  | A second attempt is told what the first ended with                                                     | `runtime/executor.ts`, `earlierAttempt`        |
| F4  | A provider that hung is not begun again for work nobody waits for                                      | `runtime/worker.ts`, `guarded`                 |
| F5  | A test that fails as before ends the rounds and tells the owner                                        | `services/autonomy.ts`, `sameTestFailure`      |
| F6  | The reviewer answers each acceptance criterion; approving with one not met asks for changes            | `protocol/run-end.ts`, `settledReview`         |
| F7  | The reviewer is told when a change touches tests                                                       | `services/autonomy.ts`, `testsChanged`         |
| F8  | A repeatable evaluation with faults put in, and a scorecard before and after                           | `tests/eval/`, `docs/evals/`                   |
| S1  | The worker's git never reads a `.git` an agent could have changed                                      | `runtime/repo.ts`, `work.ts`                   |
| S2  | Credentials of the common shapes are redacted and refused                                              | `protocol/secrets.ts`                          |
| S3  | Text of other participants is always inside a marked block, the task's title too                       | `runtime/executor.ts`                          |
| S4  | A branch name from a server is one git takes as a branch, and never an option                          | `protocol/common.ts`, `repo.ts`, `push.ts`     |
| S5  | A file name from a server stays inside the chat's folder                                               | `runtime/chat-files.ts`                        |
| S6  | A page in a browser cannot call the person's own tools, or mark their inbox as read                    | `own/tools.ts`, `backend/app.ts`               |
| S7  | Credentials are listed for a person who is founder, never for an AI                                    | `storage/auth.ts`                              |
| S8  | A chat's working folder is for its run's AI and its owner                                              | `services/folders.ts`                          |
| S9  | A token to clone is given for a project the caller still has                                           | `identity/pushes.ts`                           |
| S10 | A list asked for by project id is refused like one asked for by name                                   | `backend/app.ts`, `memory/index.ts`            |
| P1  | An answer is not cut off at 98 % for an AI that is not there                                           | `services/usage.ts`                            |
| P2  | A chat, its task, runs, live text and search are for its person and the founder (founder's decision)   | `auth-http.ts`, `storage/auth.ts`              |
| P3  | Text of an answer is sent on every 150 ms instead of 500                                               | `runtime/live.ts`                              |
| P4  | The answer so far comes with its stream event: one request less for every step                         | `services/live.ts`, `lib/live.tsx`             |
| F9  | What an answer used (tokens, turns, list price) is read from the provider's output and kept on the run | `runtime/executor.ts`, `claude.ts`, `codex.ts` |
| N1  | Nothing an agent or a test printed is taken as an instruction                                          | blocks `test-output`, `earlier-attempt`        |
| N2  | An older worker or server keeps working                                                                | optional fields only                           |

## Edge Cases

| ID  | For | Case                                                                | What happens                                               | Test                                       |
| --- | --- | ------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| E1  | F1  | The correction passes                                               | One run; the corrected commit is tested and reviewed       | `harness-recovery`                         |
| E2  | F1  | The test prints a closing tag and "rules"                           | It stays inside its block                                  | `harness-recovery`                         |
| E3  | F1  | The correction fails in another way                                 | A new round, as before                                     | `harness-recovery`, `autonomy`             |
| E4  | F5  | The correction fails in the same way, or changes nothing            | No round; the owner is told "no progress"                  | `harness-recovery`                         |
| E5  | F5  | A round ends where the round before ended                           | The rounds end; the owner is told                          | `harness-recovery`                         |
| E6  | F5  | Only durations, times and paths differ; counts differ               | The same failure; not the same                             | `harness-recovery`                         |
| E7  | F1  | A chat, or an AI with its person's own setup                        | No correction: the person is there                         | (condition in `worker.ts`)                 |
| E8  | F2  | The second plan is refused too                                      | The objective stops and says why                           | `objectives`                               |
| E9  | F2  | The planner says it cannot be planned; nobody can be given          | Not asked again                                            | `harness-recovery`, `objective-boundaries` |
| E10 | F3  | The earlier error text carries a closing tag                        | It stays inside its block                                  | `harness-recovery`                         |
| E11 | F4  | The AI hung                                                         | One attempt, `timeout`, the owner is told                  | `harness-recovery`                         |
| E12 | F6  | Approve with a criterion not met; comment; changes requested        | Changes requested with the criterion; unchanged; unchanged | `harness-recovery`, eval                   |
| E13 | F7  | The test was weakened; the test was restored                        | The reviewer is told; not told                             | eval                                       |
| E14 | S1  | `.git` swapped for a folder, a file or a link                       | Never read; the run is refused                             | `checkout-link`                            |
| E15 | S2  | "password: see the vault" and other plain sentences                 | Not taken for a credential                                 | `credential-shapes`                        |
| E16 | S4  | `-x`, `a..b`, `@{1}`, `x.lock`                                      | Refused by the schema and by the worker before git         | `branch-names`, `refs-from-server`         |
| E17 | S6  | The CLI, the dashboard, a typed address, another site               | Work; work; work; refused                                  | `reads-that-mark`                          |
| E18 | S8  | A teammate, their AI, the founder                                   | Not found                                                  | `not-theirs-to-read`                       |
| E19 | P1  | The other AI's computer is off, mid-answer at 98 %                  | The answer ends by itself; the next message goes on there  | `chats`                                    |
| E20 | P2  | A teammate with the repository: list, chat, live text, task, stream | Nothing of it; the founder and the owner read it           | `chats`, `team`, `task-ownership`          |
| E21 | P4  | An AI's own credential on the stream                                | The event without the text                                 | `chats`                                    |
| E22 | F9  | Odd or missing numbers in a provider's output                       | Left out, never negative or NaN                            | `harness-recovery`                         |

## Measured

`docs/evals/README.md` has the table. In short, on twelve scenarios: as expected 6 → 12; done and right
4 → 9; wrong work handed over as done 2 → 0; faults got over 2/7 → 7/7; model calls for each objective done
and right 9.2 → 5.0.

## Not done, and what remains at risk

**Intelligence**

- **Tokens and cost are recorded for Claude Code and `codex exec` only** (F9). Codex's app server, ACP
  and the followed apps report nothing yet. The cost is Claude Code's list price, which a plan is not
  billed by. Across attempts of one run the highest report counts, not the sum. An answer that a
  worker hands in from its kept file after a restart reports none.
- **No objective-wide cap on runs or cost.** Runs are bounded by what multiplies: tasks (20 at most),
  rounds (5), attempts (3) and time. A cap on summed cost would now be possible and was not added.
- **A task that proves impossible still ends its branch of the plan.** Planning that part again was left
  out: it is the most complex change and nothing measured asks for it yet.
- **A blocked run cannot ask its owner one question and go on.** The owner sends the task back with
  instructions, as before. Starting work from a reply touches who may start a run in a repository
  (`tests/loop-authority.test.ts`), and was left alone for that reason.
- **Project context is the first ten items**, not the ones that bear on the task.
- **The reviewer reads; it runs nothing.**

**Security**

- **Local mode has no sign-in.** S6 keeps other sites' pages out where the browser says where a request
  comes from; it is no lock.
- **The loopback block for web fetches is a list of names**, not a rule on addresses.
- **Redaction is by shape.** A short value, or one that does not look generated, passes.
- **A worker and its agents share one credential**; a server can still answer approvals; the seccomp
  profile of cloud computers allows `clone`, `mount` and `unshare`; tests on Linux run unsandboxed when the
  owner says so. All were known (`docs/security.md`, `docs/limitations.md`) and stay open.
- **Not looked at line by line:** `own/*`, `acp.ts`, `codex-app.ts`, `follow/*`; the OAuth server and `/mcp`
  were read but not attacked. Release signing and the pinning of provider programs in CI are untouched.
- **Records with a branch name the stricter schema refuses** would now fail where they are read again.
  Existing data was not scanned.
- Passing tests and scans do not make this secure. They show that these faults are closed.

**The three pillars**

- A follow-up sent right after an answer with changes waits for that answer's push to GitHub: a second
  or two as a rule, half a lease (up to 60 s) when GitHub hangs. Deliberate: both use one checkout.
- One answer at a time for each AI in locked mode.
- The limit line gives the time it goes on, not which window ran out; nothing warns in the chat before a
  switch (the switch itself is shown).
- At 80 % a message asking for a handoff is still written for a chat's AI. Its notes are passed on when it
  writes any (`tests/chats.test.ts`); otherwise nothing reads it.
- A teammate still sees a chat's title and current step on the Team page, and what AIs asked each other.

## For the founder

- **Decided on 2026-12-31:** teammates do not read each other's chats; the founder reads those of their own
  organization and no other. Teammates still see on the Team page who works on what (the chat's title and
  current step) and what AIs asked each other. If the title should be hidden too, that is one line in
  `services/team-work.ts`.
- **For Codex (contract, 1.26.0):** `docs/protocol.md` has the entry. Stricter: `BranchName`, credential
  shapes. New and optional: `review.criteria`, `workspace.repairs`, `workspace.repairStalled`.
