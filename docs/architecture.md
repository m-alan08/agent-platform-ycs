# Architecture (v0.1)

## Goal of the first slice

A working cross-provider coordination loop on one machine: a Claude Code session and a Codex
session register with a local backend, exchange persistent messages, delegate a task, return
evidence, and a human observes and participates through the dashboard.

## Components

```
 Claude Code session          Codex session               Human (browser)
   │  MCP tools / ycs CLI       │  MCP tools / ycs CLI         │
   │  (+ hooks collector)       │  (+ collector)               │
   ▼                            ▼                              ▼
 ┌──────────────────────────────────────────────┐      ┌─────────────────┐
 │ @ycs/backend  HTTP JSON API + SSE (/v1)      │◀─────│ apps/dashboard  │
 │ 127.0.0.1:4317, Host/Origin checked          │ SSE  │ Next.js :3317   │
 ├──────────────────────────────────────────────┤      └─────────────────┘
 │ messaging · coordination · memory (domain)   │
 ├──────────────────────────────────────────────┤
 │ @ycs/storage  SQLite (node:sqlite, WAL)      │  data/ycs.sqlite  (gitignored)
 └──────────────────────────────────────────────┘
 Contracts for every arrow: @ycs/protocol (zod schemas, versioned)
```

- **protocol** — zod schemas, types, route catalog, shared helpers (ids, secret scanner,
  connection-state derivation, task transition table, verification rule).
- **storage** — SQLite schema + migrations + repositories. Single file, WAL mode. No ORM.
- **messaging** — conversations, messages, inbox retrieval, delivery state machine.
- **coordination** — derived signals: potential file overlaps, unanswered requests, blocked
  dependencies, awaiting review, stale assignments, context gaps. Recomputed on read.
- **memory** — decisions, rejected approaches, known issues, handoffs; assembles the
  `ProjectContext` a newly connected agent reads first. Plain SQL filtering, no embeddings.
- **backend** — `node:http` server, tiny router, validation at the edge, SSE fan-out.
- **client** — typed fetch client + `ycs` CLI. Any agent with a shell can participate.
- **mcp** (Codex) — MCP stdio server wrapping the client so agents get native tools.
- **collector / adapters** (Codex) — observe real provider activity (e.g. Claude Code hooks)
  and ingest it as `observed` activity events.
- **dashboard** — Next.js App Router; reads the API, subscribes to SSE, refetches on events.

## Key decisions

| Decision                                     | Why                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------ |
| `node:sqlite` instead of better-sqlite3      | No native build step for five founders on different machines; Node ≥ 22.13 ships it. |
| Packages export TypeScript source (no build) | Fast iteration; backend runs via `tsx`, dashboard via `transpilePackages`.           |
| Plain HTTP + SSE, no WebSocket               | One-directional live updates suffice; SSE is simple and proxy-friendly.              |
| Stream carries ids, not records              | The database stays the single source of truth; clients refetch.                      |
| Coordination signals computed on read        | Signals are hypotheses, not facts; never persisted as truth.                         |
| Delivery = recipient retrieved its own inbox | Writing to DB is not delivery; we cannot see into a model's context.                 |
| Demo data in a separate DB file              | Prevents mixing simulated and real records.                                          |
| CLI as baseline transport, MCP as native     | Works for any provider with a shell; MCP adds ergonomics where supported.            |

## Failure behaviour (review of December 2026)

Three read-only audits covered runs and data, sign-in and the API, and the worker. What was reproduced or
traced was fixed with a test that failed first. What held up was left alone.

### What holds, and why it was not touched

- A run is claimed in one transaction and fenced by its lease token: a worker that was replaced can write nothing.
- Organizations are separated in the storage layer. All 168 routes were called as four kinds of outsider;
  nothing leaked and nothing changed.
- The stream carries ids, and the dashboard reads everything again when it reconnects. So a reader can be
  dropped at any time without losing anything.
- State that lives in memory (the bus, live text, timers) can be rebuilt from the database.

### Decisions

| Problem                                                                     | Decision                                                                                                                          | Rejected                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A stream that was ended stayed subscribed; the next event ended the process | Unsubscribe before every end, skip ended responses, and let one failing listener not stop the others. Fatal errors log and exit 1 | Swallowing fatal errors and going on                                  |
| A reader that does not read made memory grow                                | A reader more than 1 MB behind is dropped; it reconnects and reads again                                                          | A queue or pause per reader                                           |
| Lookups of a task's runs read the whole table                               | One appended migration with three indexes; the claim names the statuses it can take                                               | Moving old runs to another table                                      |
| After downtime, runs were failed before their worker could be heard         | At startup every lease that ran out is renewed once, for 120 s                                                                    | Skipping the first reap: a claim would still take the run             |
| A repeated report of a run's end got 409                                    | The same outcome under the same lease is answered as the first time; anything else still gets 409                                 | Comparing the whole body                                              |
| Review request and objective step after a run's end were lost in a crash    | They are owed in the transaction that ends the run, and paid at startup and hourly, like what follows a chat answer               | Owing on every final state: it would add steps that do not exist now  |
| A finished answer was given up after 15 s without the server                | The worker keeps a chat's answer on disk and reports until the lease is lost, revoked or it is stopped                            | The same copy for other runs: it went round the lease                 |
| A worker could take its own running answer after sleep                      | Before each claim, every run it holds is renewed if its last renewal is older than a third of the lease                           | A new field in the protocol                                           |
| A request to the server could wait for ever                                 | 30 s per try; held requests and uploads get longer                                                                                | `AbortSignal.any`, which older browsers lack                          |
| A provider program outlived a worker that was killed                        | Each process group is written down; a starting worker ends those whose worker is gone, matched by start time                      | Ending a group whose first process is gone: nothing shows whose it is |

### Known, and left for later

- Every stream reader costs one query per event. Fine for a team; a cache was written and not taken, because a
  change to the access query that forgot the cache would keep sending events to a removed member.
- No limit on requests per signed-in person, and no metrics. Each response now has `X-Request-Id`, and errors log it.
- `run_events`, `events`, `agent_usage` and `task_history` are never trimmed.
- Seven cycles between files of one package (none between packages); the largest is around `services/runs.ts`.
- The backend names `codex` in two places, and a fifth provider touches about 23 files.
- Limits and sign-outs are told from failures by reading the provider's text (`runtime/executor.ts`).
- Stopping a worker normally does not give its run back; the next one waits for the lease.

## Delivery honesty

Agents are not interrupted or woken by messages. An agent receives messages when it (or its
adapter) calls the inbox. The dashboard shows `queued` until that happens. See
[protocol.md](protocol.md#messaging-semantics).

## Out of scope for v0.1

Since then built: several organizations on one server, sign-in with GitHub. Still out:

Billing, vector search, autonomous agent loops, remote command
execution.
