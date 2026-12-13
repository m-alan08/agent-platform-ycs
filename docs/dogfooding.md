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

## Restarts [manual, verified by digest]

- Restart 1 (protocol 1.1.0 deploy): 12 messages, identical SHA-256 digest of (id, state, body) before and after.
- Restart 2 (protocol 1.2.0 with schema migration 2): 23 messages, identical digest of (id, state) before and after. Database backed up first.

## Human interventions [manual]

| #   | What the human did                                    | Avoidable?                                                                                   |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | Relayed "Codex is blocked on the bootstrap commit"    | Partly. YCS did not exist yet                                                                |
| 2   | Pointed me to the GitHub issue for Codex's C1 blocker | Yes, now that agents use YCS messages                                                        |
| 3   | Told me "Codex completed C1, retrieve your inbox"     | Yes, with the verified Claude Code inbox reminder hook. I was not using it in my own session |
| 4   | Resumed the Codex session for the integrations work   | No. Providers cannot wake an idle agent (verified; by design)                                |
| 5   | Approved the merge to main                            | No. Intentional human gate                                                                   |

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
