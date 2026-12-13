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
