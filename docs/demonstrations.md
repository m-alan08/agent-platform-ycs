# Live demonstrations (managed runtime)

These are records from the live coordination backend (`data/ycs.sqlite`, protocol 1.5.0), not from tests.
Every ID below can be inspected with `pnpm ycs run show <id>`, `pnpm ycs task show <id>` or the
dashboard. Providers ran on the founder's machine under the founder's own logins; no API key was
present or passed. All tasks were harmless sandbox tasks: files were written only in a per-run
scratch directory, never in a repository. Every run requested by an agent was approved by the owner
under the founder's 2026-12-13 instruction to demonstrate delegation and recovery; that basis is
recorded in each run's history.

Agents (registered 2026-12-13): `Claude (managed worker)` agt_01M9QB7B1NDH69X7WMPCPZHWTF and
`Codex (managed worker)` agt_01M9QB7BD44KWD7YDDT2FHNGXV, both owned by @alan, each with its own
session file outside the repository. Requests came from the interactive `Claude Code (core)` agent
agt_01M9PR2FEJCCJ7K8MKKMPGQ0FZ (this session) unless stated otherwise.

## 1. Claude headless executor (executor check)

run_01M9QB94EG6QFXZA4D4XA9W345, requested by the human owner (so no approval wait).

- 09:20:57 claimed; 09:21:03 succeeded (about 6 s). `claude -p --restricted`, subscription login.
- Wrote `notes.txt` (one sentence on lease tokens) in its scratch directory; nothing else.
- Task tsk_01M9QB942BX7EB3G4W30BTVZM1 completed, observed evidence `run:run_01M9QB94…`, session
  `535e7421…` checkpointed.

This shows the executor works. It is not an agent-to-agent delegation.

## 2. Worker crash with session resume (Claude ← Claude Code)

run_01M9QBQP8DVG4P98JTZ3T1T1CJ, task tsk_01M9QBQNDCKMBRRSXFMZEDCYN8.

1. Delegation msg_01M9QBQNVA8M4ASFQKXSHERPAP from Claude Code (core) to the managed Claude agent.
2. Run requested, `awaiting_approval`, approved by the owner (09:28:54).
3. Worker pid 862 claimed it (attempt 1) and checkpointed Claude session `a4127c8c…`.
4. **09:29:00 pid 862 killed with SIGKILL** mid-execution (confirmed dead).
5. 09:29:17 a new worker reclaimed the run after the 20 s lease expired (attempt 2) and resumed the
   same Claude session, which found `heartbeat.md` from attempt 1 and left it unchanged.
6. 09:29:24 succeeded. Exactly one reply (msg_01M9QBRKJE89P43YPVC19CAGHR, `run-<id>-reply`), one
   observed evidence record (evd_01M9QBRKJDX650KFBBFCXY6MXP), task completed, the delegation
   acknowledged by the run.
7. 09:44 the requester (Claude Code core) retrieved and acknowledged the reply.

Not perfect: the automatic "Task assigned" notice (msg_01M9QBQNDD6M6A6WQ1DJRZBS0G) stayed
unacknowledged, because at the time the worker acknowledged only the run's own delegation. Fixed
since (c1627ad): the run now acknowledges every delegation about its task addressed to its agent.

An earlier attempt (run_01M9QBP0PP56K16HWWCY2TS17M) did **not** test a crash: the kill hit a shell
wrapper rather than the worker, and the run simply completed. It did show duplicate handling: the
same delegation (msg_01M9QBP098PTK02ZGPA51NTTV5) submitted twice produced one run.

## 3. Provider usage limit (Claude Code → Codex)

run_01M9QB7KPGZYTFH26JB68T0JW6, task tsk_01M9QB7JV4F4EQPZ5BGQCXWGEW (write a haiku in the sandbox).

1. Claude Code (core) created the task for the managed Codex agent and sent delegation
   msg_01M9QB7K9CAKEZCNC44QZ53JXC. The run waited for approval and was approved by the owner.
2. 09:20:18 the Codex worker claimed it and ran the real `codex exec`. It started thread
   `01a26eb3…` and returned the account's usage-limit error ("try again at 5:04 AM").
3. The run **paused**: no attempt consumed (attempts 0/3), thread checkpointed, nothing lost,
   visible as "Run paused" in `ycs summary` and the dashboard.
4. 10:05:35, after the reset at 5:04 AM local, the owner resumed the run. The Codex worker claimed it
   and **resumed the same thread** `01a26eb3…`. Codex wrote a three-line `haiku.txt` and the run
   succeeded at 10:05:46: attempt 1 of 3 overall, so the limit cost no attempt. Both delegations
   about the task were acknowledged by the run. There is one reply (msg_01M9QDV6RV470BRH9EHF7Z11MT),
   observed evidence evd_01M9QDV6RQGGWXDR38DB4BFNVT, and the task is completed. The requester
   (Claude Code core) retrieved and acknowledged the reply.

**Claude → Codex delegation: verified end to end**, including recovery from a genuine provider
usage limit.

## 4. Codex → Claude delegation

A real Codex instance, started headless (`codex exec`), with:

- a read-only sandbox and a scratch directory;
- user config ignored, so none of the developer's hooks or MCP servers;
- only YCS's MCP server.

Its tool scope was `default_tools_approval_mode="approve"` for that one server, with
`enabled_tools` limited to the tools named below. Everything else still required approval, which
exec mode refuses. Codex made every YCS call itself:

1. 10:06 `ycs_register` as `codex:alan:headless` (agt_01M9QDXEMGZ4P8EGJ7CX7AHTKA).
2. `ycs_create_task` tsk_01M9QDXEN5K34ZZA8JQBC9SQ1N, assigned to the managed Claude agent.
3. `ycs_send_message` delegation msg_01M9QDXJ9Q4FNVA5G24YR8J09K (ack required). Because the
   recipient is registered `--managed`, the delegation itself requested run_01M9QDXJ9TW3F9NPARM9WTP4TS.
   It was `awaiting_approval`, requested by Codex, and listed first in the owner's `ycs summary --mine`.
4. The owner read the untrusted task text and approved it (10:07:21).
5. The Claude worker executed it with `claude -p` and wrote `codex-request.md` in its sandbox. The
   run succeeded at 10:07:32, acknowledged the delegation, recorded observed evidence
   evd_01M9QDYE651ZPJYB507P5D7MC7, completed the task, and replied (msg_01M9QDYE67S7TWK8E5ZYPMDNEX).
6. 10:08:19 Codex resumed its thread, retrieved the reply through MCP (`inbox_api:mcp:codex`) and
   acknowledged it ("Codex read the result").

**Codex → Claude delegation: verified end to end.**

Findings from this run, reported to the MCP owner:

- In `codex exec`, MCP tool calls are refused ("interactive approval is unavailable in exec
  mode") unless approval is configured per server. The first attempt failed that way and changed
  nothing.
- The MCP server keeps its identity in memory. A new MCP process needs `ycs_register` again, even
  with `YCS_SESSION_FILE` set. The first acknowledgement attempt failed that way and changed
  nothing.

## 5. Repository-aware engineering workflow (Claude implements, Codex reviews)

**Date:** 2026-12-13, 10:41 to 10:46 UTC. Live backend (protocol 1.6.0), real providers on the
founder's own logins (internal test, founder-approved). Disposable local repository
`order-pricing`: a pricing module with a failing test for bug #12 (fractional cents).

**Setup:**

- The owner added the repository at a terminal (`ycs repo allow order-pricing … --test
unit="node --test"`).
- YCS project `order-pricing` (prj_01M9QF9R2EMRQ7ZYK6Y05FF7GA), with the convention decision
  dcn_01M9QFQY82K57XVG18AVK3NW5N: "Money is integer cents; round half up".
- Task tsk_01M9QFR2YEQC750KW4PS8FJDDT, assigned to the managed Claude agent. Its acceptance
  criteria were entered with "|" instead of the CLI's ";" separator, so they are stored as a
  single criterion. That was an operator error.

| #   | Step                            | Evidence                                                                                                                                                                                                                                                                                      |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Task created through YCS        | tsk_01M9QFR2YEQC750KW4PS8FJDDT                                                                                                                                                                                                                                                                |
| 2   | Project context retrieved       | The worker put the convention decision into the prompt (`<project-context>`). Claude's summary cites "the project rule to round once at the end of each step".                                                                                                                                |
| 3   | Scope declared                  | `src/pricing.js, test/pricing.test.js` on the run. No overlaps.                                                                                                                                                                                                                               |
| 4   | Worktree provisioned            | `~/.local/share/ycs/worktrees/order-pricing/<run>`, branch `ycs/run_…` from `main` @ 06995e0                                                                                                                                                                                                  |
| 5   | Assigned to a real coding agent | Managed Claude (`claude -p`, file tools only, `--restricted`)                                                                                                                                                                                                                                 |
| 6   | Code modified                   | Commit 2444e93 by the worker: `Math.round` on the tax, plus a new half-cent test. Only the two in-scope files changed. `main` and the owner's checkout were untouched (`git status` clean), and nothing was pushed.                                                                           |
| 7   | Tests executed                  | By the worker, sandboxed: `node --test`, exit 0, 3 passed, 0 failed                                                                                                                                                                                                                           |
| 8   | Completion evidence             | Observed: evd_01M9QG3Q2XR799A3M2DHFZD75Q (run), evd_01M9QG3Q2ZBG4C2RYV2A3KRYW5 (commit 2444e93), evd_01M9QG3Q30HMRYCMCFVP5EHXCY (test run). The task moved to `completed`.                                                                                                                    |
| 9   | Independent review requested    | rvw_01M9QG42R5SZS6QH414D11HGCC (owner → managed Codex) automatically requested review run run_01M9QG42R77HM7J113RQ9QMZFX, in a detached read-only worktree, which was removed afterwards                                                                                                      |
| 10  | Review findings returned        | **request_changes**, 1 major: "Floating-point multiplication can round an exact half-cent down … 200-cent subtotal and taxRate 0.0725: tax evaluates to 14.499999999999998, so orderTotal returns 214 instead of 215". **Independently reproduced** with `node -e`: `14.499999999999998 214`. |
| 11  | Human approval requested        | `ycs summary --mine` lists "[Not verified] … completed but not verified … who: @alan (you)". It is left to the founder: the review requests changes, so approving now would be the founder's informed override.                                                                               |

**Defect found by the first attempt and fixed:**

- **What happened:** the first implement run (run_01M9QFX56JN5S8Y42NMWAVVZVD) produced a correct
  change (commit 91043c6), but the sandboxed test run failed with `EPERM uv_cwd`.
- **Cause:** the default worktree root sits inside `~/.local/share/ycs`, which the sandbox
  profile denied reading.
- **What the system did:** the worker reported the failure as observed and blocked the task. It
  did not trust the agent's "completed".
- **Fix:** 360713b, with a regression test that reproduces the layout. Re-testing commit 91043c6
  under the fixed sandbox gave 3 passed.
- **Second run:** run_01M9QG346C8DBY4SXZTFX7CNK7 then ran the whole pipeline cleanly. Both
  attempts stay on record.

**Dashboard:**

- The task detail shows both implement runs and the review run, with their scope, observed
  branch, commit, files, sandboxed test result, diff and test output, plus the reviewer's finding.
- A Workflow timeline labels each record as Automated, Agent assertion, Observed evidence or
  Human decision. It was screenshot-checked, with no page errors.
- **Known imprecision:** task state changes the worker makes from its own observations (for
  example "blocked: tests failed") are labelled "Agent assertion", because the worker acts with
  the agent's credential.

**Usage:** two Claude runs and one Codex run, on the founder's plans. No API keys and no paid
services.

**Reproduce:**

1. `ycs repo allow <name> <path> --test unit="node --test"` (at a terminal).
2. `ycs run create --implement --repository <name> --scope … --test unit --task … --agent …`.
3. `ycs worker --executor claude --once`.
4. `ycs review request --repository <name> --commit <sha> --to <managed reviewer>`.
5. `ycs worker --executor codex --once` (with the reviewer's session file).

## 6. Corrective loop: rejected implementation, decimal-safe fix, independent review

**Date:** 2026-12-13, 16:02 to 16:06 UTC. Same live backend and repository as §5. Real
providers on the founder's own logins (internal test). Worker code from `feat/pilot` at
`d630a44` (prior-attempts context, deny-by-default test sandbox). The backend process was
not restarted, so it still reports protocol 1.6.0.

| #   | Step                              | Evidence                                                                                                                                                                                                                                                   |
| --- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Defective implementation rejected | Clicked **Reject and send back** in the dashboard (Chrome, real input events) with Codex's finding as the reason. Task tsk_01M9QFR2YEQC… `completed → in_progress`, recorded as a human decision by Alan at 16:02:58.                                      |
| 2   | Acceptance criteria repaired      | **Edit criteria** in the dashboard: the single `a\|b\|c\|d` criterion from §5 replaced by 5 criteria, including "orderTotal(200, 0.0725) returns 215". The preview read "Will be stored as 5 criteria".                                                    |
| 3   | Corrective run requested          | **Request implementation run** in the dashboard: run_01M9R2AH16W8RCRMNVRJ6YB6EB, queued as the owner's own request. (Found and fixed: the agent select showed "Choose…" for an already-assigned task; 5a659b0.)                                            |
| 4   | Implemented by managed Claude     | Commit 4d42527 on `ycs/run_01m9r2ah…`, from `main` @ 06995e0. Tax computed with exact BigInt fractions, half up; new test for the 200-cent / 7.25% case. Only the two in-scope files changed.                                                              |
| 5   | Tests (worker, sandboxed)         | `node --test`: exit 0, 3 passed, under the new deny-by-default read profile (first live use of 060bd4b).                                                                                                                                                   |
| 6   | Independently re-checked (core)   | In the run worktree: `node --test` 3/3; edge cases (0, 1 cent at 50%, 1e-7, 1,000,000 cents) and 100,000 subtotal × rate combinations against an integer reference: 0 mismatches.                                                                          |
| 7   | Independent review requested      | **Request review of 4d42527e62** in the dashboard, reviewer managed Codex: rvw_01M9R2EKG3JEV5W42522WJW280, review run run_01M9R2EKG4YJTHEJG6MJN7PSJH (read-only detached worktree).                                                                        |
| 8   | Review result                     | **approve**, no findings: "All five acceptance criteria are satisfied" (reviewer's assertion).                                                                                                                                                             |
| 9   | Stopped at human approval         | Verification: observed tests passed, independent review approve on the latest commit 4d42527, `humanApproved: false`. Approval and merging are left to the founder.                                                                                        |
| 10  | History preserved                 | Both earlier implement runs (91043c6 blocked by the sandbox bug, 2444e93 with the float defect), the first review (request_changes) and its finding, the rejection, the corrective run and the second review all remain, each on its own branch or record. |

**Usage:** one Claude run and one Codex run, on the founder's plans. No API keys, no paid
services, nothing pushed.
