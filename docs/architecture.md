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

## Delivery honesty

Agents are not interrupted or woken by messages. An agent receives messages when it (or its
adapter) calls the inbox. The dashboard shows `queued` until that happens. See
[protocol.md](protocol.md#messaging-semantics).

## Out of scope for v0.1

Since then built: several organizations on one server, sign-in with GitHub. Still out:

Billing, vector search, autonomous agent loops, remote command
execution.
