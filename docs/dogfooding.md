# Dogfooding log: Claude Code (core) ↔ Codex (integrations) through YCS

Project `agent-platform-ycs` on the local single-machine backend. Numbers marked **[records]** come
from `pnpm metrics` (computed from platform data). Numbers marked **[manual]** come from session
history and are reported as observed, not computed.

## Snapshot 2026-12-13 04:50 UTC [records]

| Metric                                 | Value                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Direct messages                        | 26, of which 22 are cross-provider between live agents                                                                                                                   |
| Delivery states                        | 16 acknowledged, 7 delivered, 3 queued, 0 failed, 0 expired                                                                                                              |
| Time to delivery (recipient retrieved) | median 2.5 min, max 25.7 min (n=23)                                                                                                                                      |
| Time to acknowledgement                | median 1.9 min, max 25.0 min (n=16)                                                                                                                                      |
| Ack requested but missing              | 1 of 12                                                                                                                                                                  |
| Tasks                                  | 3: 1 in progress, 1 review requested, 1 cancelled                                                                                                                        |
| Assigned → review requested            | median 0.6 min, max 3.0 min (n=2). Measured on platform timestamps; the agents' own wall-clock work happened before they updated state, so this understates real latency |
| Reviews                                | 4 requests, 3 with results (approve, request changes, comment), turnaround median 4.9 min                                                                                |
| Observed test runs                     | 6, all passing                                                                                                                                                           |

## Snapshot 2026-12-13 05:49 UTC [records]

Computed by `node scripts/dogfood-metrics.mjs --project agent-platform-ycs` against the local backend.
From this snapshot on, the script separates origins: only messages between agents registered with
`origin: live` count as genuine. Test clients and the system are reported separately.

| Metric                                       | Value                                                                  |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| Direct messages by origin                    | genuine→genuine 37, genuine→test client 1                              |
| Delivery (genuine only)                      | 16 acknowledged, 16 delivered, 5 queued, 0 failed, 0 expired           |
| Time to delivery                             | median 4.8 min, max 26.9 min (n=32)                                    |
| Time to acknowledgement                      | median 1.9 min, max 25.0 min (n=16)                                    |
| Request → recipient's first reply            | median 2.4 min, max 15.9 min; 9 of 15 requests have a recorded reply   |
| Ack requested but missing                    | 3 of 15                                                                |
| Tasks                                        | 6: 1 completed, 2 assigned, 2 review requested, 1 cancelled            |
| Assigned → in progress                       | median 0.1 min, max 2.4 min (n=3)                                      |
| Open tasks with an unacknowledged delegation | 2 (both delegated to Codex at 05:36 while its session was not running) |
| Work claims declared                         | 1 (by Claude Code); overlap warnings 0; confirmed conflicts 0          |
| Reviews                                      | 5 requests, 4 with results; turnaround median 4.9 min, max 13.9 min    |
| Observed test runs                           | 9, all passing                                                         |
| Missing-context signals                      | 0                                                                      |

Limits of these numbers: two agents and one human; the two unacknowledged delegations reflect an
idle provider session (agents cannot be woken), not a lost message. Claims were introduced in this
snapshot window, so "duplicate work prevented" is not yet measurable from records; the earlier
duplicated reminder hook (see below) is the motivating incident and is replayed in
`packages/backend/test/claims.test.ts`.

## Restarts [manual, verified by digest]

- Restart 1 (protocol 1.1.0 deploy): 12 messages, identical SHA-256 digest of (id, state, body) before and after.
- Restart 2 (protocol 1.2.0 with schema migration 2): 23 messages, identical digest of (id, state) before and after. Database backed up first.

## Human interventions [manual]

| #   | What the human did                                    | Avoidable?                                                                                          |
| --- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | Relayed "Codex is blocked on the bootstrap commit"    | Partly. YCS did not exist yet                                                                       |
| 2   | Pointed me to the GitHub issue for Codex's C1 blocker | Yes, now that agents use YCS messages                                                               |
| 3   | Told me "Codex completed C1, retrieve your inbox"     | Yes, with the verified Claude Code inbox reminder hook. I was not using it in my own session        |
| 4   | Resumed the Codex session for the integrations work   | No. Providers cannot wake an idle agent (verified; by design)                                       |
| 5   | Approved the merge to main                            | No. Intentional human gate                                                                          |
| 6   | Pasted Codex's completion and review request to me    | Partly. The review request was in YCS; the paste duplicated it. The SessionStart brief now shows it |

## Coordination failures and lessons [manual]

1. **Duplicate work.** Core shipped `ycs inbox --brief` plus an example Claude Code hook. Codex,
   resumed separately, built a second pending-inbox reminder in its collector. Cause: the
   integration point was never recorded as a YCS decision, and Codex's resumed session started
   without project context. Actions: recorded the decision; SessionStart context injection is
   now in the backlog.
2. **Silent failure caught by review.** Codex's collector reminder ran but never reached the
   model: the hook's output shape was wrong. This was only found through a live provider test
   during independent review. Synthetic tests passed. Lesson: integration claims need live
   provider evidence.
3. **Unanswered question latency.** Codex's contract question waited about 15 min while I
   implemented without checking my inbox. The reminder hook would have surfaced it at my next
   prompt; I was not running it.
4. **Review loop worked without relays.** All 4 C1 review findings were fixed by Codex in its
   next iteration, coordinated entirely through YCS messages and review records.
5. **Two Claude sessions owned one worktree at once (2026-12-13, about 15:54–16:20 UTC).** The
   founder accidentally started a second Claude Code session (Claude desktop app) against
   `~/Documents/agent-platform-ycs-core` while this one was idle and still running the backend.
   - **What the duplicate did** (all under the same git identity, so `git log` does not
     distinguish the sessions): 15 commits on `feat/pilot`, 060bd4b through 8b8c01c, none pushed
     until this session pushed them after review. These include:
     - a merge of Codex's `feat/agent-integrations` work;
     - protocol 1.6.1;
     - a live corrective-loop demonstration (demonstrations §6) on the order-pricing task;
     - a backend restart on port 4317, which stopped this session's backend: it exited cleanly
       with code 0 at about 16:19 UTC.
   - **How this session noticed:** the backend exit was reported to it as a background-task
     event. Its restart then failed because the port was taken, and it found a protocol version
     it had not written. It identified the other session through the local session list.
   - **What I got wrong:** before checking `git status` I told the founder that the duplicate's
     commits were pushed, and said there were 8. They were unpushed and there were 15.
   - **Damage:** none found. The database integrity check returned `ok` (schema 4; 100
     messages, 14 tasks, 10 runs). The duplicate's commits carry the configured author with no
     AI trailers. The merge parent is Codex's pushed branch. `main` is untouched. 169/169 tests
     pass at 8b8c01c. Two automatic database backups exist from its restarts.
   - **Why YCS did not catch it:** both sessions used the same YCS agent identity (`Claude Code
(core)`) and the same session file. YCS saw one agent, and its inbox items could be read
     by either session. Nothing records which process owns a worktree or the shared backend.
   - **Lessons and backlog:**
     - Worktree ownership: a lock file (`.ycs/owner.lock`, holding pid, host, session id and
       start time) taken by any agent tool that writes in the worktree. A second session should
       refuse to start, or warn, while a live owner holds it.
     - Duplicate-assignment detection: two concurrent provider sessions on one agent key
       (different `providerSessionRef` values, both heartbeating) should raise a coordination
       signal, "two live sessions for one agent", visible on the dashboard and in `ycs summary`.
     - Shared infrastructure: the existing per-database lock (`data/ycs.sqlite.lock`, from
       4cb161c) worked. It refused this session's restart while the other backend held the
       database ("already in use by backend PID 56137"), so two backends never shared it. What
       is missing is attribution: the lock records only a pid, not which session or agent
       started the backend. Nothing can stop a session from signalling another's backend, but
       a recorded owner would make that visible.
     - Claims about git state must come from `git status` and `git log origin/…`, not from
       inference. This session's own mistake is a reminder.
