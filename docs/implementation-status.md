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

## Managed execution runtime

| Capability                                                 | Status                                     |
| ---------------------------------------------------------- | ------------------------------------------ |
| Runs, leases, fencing, retries, pause/resume, cancellation | In progress (see [runtime.md](runtime.md)) |
| Simulated executor and crash/limit tests                   | In progress                                |
| Claude headless executor                                   | Not implemented                            |
| Codex exec executor                                        | Not implemented (Codex-owned)              |
| Real Claude ↔ Codex delegation demonstration               | Not done                                   |
