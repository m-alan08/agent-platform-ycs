# Implementation status

Updated 2026-12-13 on `feat/pilot`. Legend:

- **Verified (live)**: exercised with real providers or real agents, with records or output to show it.
- **Tested**: automated tests pass (vitest, isolated temporary databases, synthetic identities).
- **Simulated**: works only against simulated components; not exercised with the real thing.
- **Implemented**: code exists; no automated test or live use yet.
- **Not implemented**: absent.

"Agent-reported" below means another agent told us so through YCS; I did not observe it myself.

## Coordination core

| Capability                                                                     | Status                                                                            |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Agent registration, sessions, heartbeats, presence                             | Tested; verified (live) between Claude Code and Codex on the local backend        |
| Messages with delivery states, acknowledgement, threads                        | Tested; verified (live): 50 messages between the two agents in `data/ycs.sqlite`  |
| Tasks, dependencies, assignment, structured completion                         | Tested; verified (live) in dogfooding                                             |
| Work claims, overlap warnings, agreements, transfer, inactive owners (1.3–1.4) | Tested; claims used live by both agents (Codex's MCP claim tools, agent-reported) |
| Coordination summary (`ycs summary`, `GET /summary`)                           | Tested; used live on 2026-12-13 (it surfaced 10 unread Codex messages)            |
| Reviews, findings, resolutions, freshness against commits (1.4)                | Tested; reviews used live; freshness and resolutions not yet used live            |
| Evidence-backed decisions, handoffs, task context packs                        | Tested; used live once (task tsk_01M9PYF82S…)                                     |
| Database safeguards (env validation, isolation, lock), backup/restore          | Tested; backup and restore used on the live database                              |

## Shared server and onboarding

| Capability                                                              | Status                                                                       |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Workspaces, invites, developer/agent credentials, isolation, revocation | Tested (isolated clients on one machine). **Not used across machines.**      |
| Trusted servers; trust list independent of environment                  | Tested, including a regression for Codex's finding                           |
| `ycs diagnose`, reconnection, proxy rate limiting                       | Tested                                                                       |
| Tailscale deployment                                                    | Prepared (runbook, service files). **Not deployed; needs founder approval.** |

## Provider integration (interactive sessions)

| Capability                                     | Status                                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Claude Code hooks (collector)                  | Verified (live): `claude -p` sessions received SessionStart brief and prompt reminders from an isolated server          |
| Codex hooks (collector)                        | **Not working** in a genuine Codex session: the hook runs but the collector fails (agent-reported by Codex, 2026-12-13) |
| Codex native MCP (register, inbox, ack, reply) | Verified (live) by Codex against an isolated server (agent-reported)                                                    |
| MCP claim tools                                | Tested; schema defect open (review rvr_01M9QABRN0…)                                                                     |
| Dashboard                                      | Tested in Chrome with synthetic data; overview, tasks, scope, related work                                              |

## Managed execution runtime (protocol 1.5.0)

| Capability                                                                                                                                                                                            | Status                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run store: owner approval gate, idempotent creation, leases with fencing tokens, heartbeats, checkpoints, bounded retries with backoff, pause/resume, cooperative cancellation, expired-lease reclaim | Tested (`packages/backend/test/runs.test.ts`, controlled clock)                                                                                                                                                                            |
| Worker: keyed side effects (ack, task state, evidence `run:<id>`, reply `run-<id>-reply`), output checkpointed before side effects                                                                    | Tested (`tests/runtime-worker.test.ts`); mutation-checked                                                                                                                                                                                  |
| Crash recovery                                                                                                                                                                                        | Tested in-process at every side-effect phase, and with a real `ycs worker` process killed by SIGKILL and recovered by a second process (`tests/runtime-crash.test.ts`), simulated provider                                                 |
| Stale worker fenced (no duplicate side effects)                                                                                                                                                       | Tested (simulated provider)                                                                                                                                                                                                                |
| Duplicate delegation (same idempotency key) → one run                                                                                                                                                 | Tested; used live (run_01M9QB7KPG…)                                                                                                                                                                                                        |
| Simulated executor                                                                                                                                                                                    | Tested; labelled SIMULATED in evidence, replies and dashboard                                                                                                                                                                              |
| Claude headless executor (`claude -p --restricted`, saved subscription login, no API key)                                                                                                             | **Verified (live)** 2026-12-13: run_01M9QB94EG… wrote `notes.txt` in its scratch dir only, task completed with observed evidence, session checkpointed. Requested by the human owner (an executor check, not an agent-to-agent delegation) |
| Codex exec executor (saved ChatGPT login, no API key)                                                                                                                                                 | **Partially verified (live)**: the real CLI started a thread (id checkpointed) and returned the account's usage-limit error; the run paused without consuming an attempt. No successful Codex execution yet                                |
| Provider usage-limit handling                                                                                                                                                                         | **Verified (live)** for the pause: genuine Codex usage limit (2026-12-13 09:20 UTC). Automatic resume after a wall-clock reset is tested with the verbatim message, not yet observed live                                                  |
| Claude → Codex delegation                                                                                                                                                                             | **In progress**: registration, delegation message, owner approval gate and claim verified live; execution blocked by the Codex usage limit                                                                                                 |
| Codex → Claude delegation                                                                                                                                                                             | Not done: needs the interactive Codex session, which shares the exhausted account                                                                                                                                                          |
| Dashboard Runs page (approve, resume, cancel for owners)                                                                                                                                              | Implemented; screenshot-checked against live data                                                                                                                                                                                          |
| Remote workers (other machines)                                                                                                                                                                       | Not exposed. Workers use the existing per-agent credentials and trusted-server rules; not exercised across machines                                                                                                                        |
