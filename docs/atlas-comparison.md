# Atlas and YCS: architectural comparison

Reference: Adam's [Atlas](https://github.com/adamissac/atlas) at `81bdf99` (read 2026-12-13). I read
`ARCHITECTURE.md`, `IMPLEMENTATION_STATUS.md`, `packages/core/src/ai/codex.ts`,
`packages/core/src/workflow/{queue,goal-loop}.ts`, `apps/worker/src/index.ts`,
`supabase/migrations/0001_init.sql` (queue, run, outbox and heartbeat tables) and the test lists in
`packages/core/test/`. **I did not install or run Atlas**, so every Atlas statement below is about
what its code and documents say, not something I observed running.

YCS remains the canonical codebase. Atlas is a single-user, application-specific workflow product
(research → personalised outreach email). YCS is general coordination and execution infrastructure
for several developers' coding agents. We adopt patterns, not code or product scope.

## What each system is

|                | Atlas                                                           | YCS                                                                                 |
| -------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Purpose        | One person's AI research and outreach pipeline                  | Coordination between multiple developers' Claude Code and Codex agents              |
| Users          | One owner account per install                                   | Workspaces, several founders, per-developer and per-agent credentials               |
| Agents         | Atlas drives the model itself (managed execution only)          | Agents run in their own interactive sessions and attach (hooks, MCP, CLI)           |
| Store          | PostgreSQL (local or Supabase), RLS on with no policies         | SQLite (`node:sqlite`, WAL), one file, online backup                                |
| Work unit      | `workflow_jobs` row (typed job) and `ai_runs` checkpoint        | Task with owner, declared scope, dependencies, reviews, evidence                    |
| Agent-to-agent | None (one agent per run)                                        | Messages with delivery states, acknowledgements, threads, review requests, handoffs |
| Providers      | Codex SDK (local login), OpenAI Responses API (paid), simulated | Claude Code and Codex via hooks, MCP and CLI; no managed execution yet              |

## Patterns worth adopting (with where YCS stands)

| Atlas pattern                                                                              | Evidence in Atlas                                          | YCS today                                                             | Decision                                                                              |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Durable job queue with leases, attempts, backoff, idempotency keys                         | `queue.ts`, `workflow_jobs` table, lease test              | None: agents run only when a human starts them                        | **Adopt** for managed runs, implemented on SQLite (single writer; see runtime.md)     |
| Fencing stale workers: completion only if `locked_by` still matches                        | `completeJob`, `extendLease` return false                  | n/a                                                                   | **Adopt, stronger**: a lease token per attempt, so a reclaimed run rejects old writes |
| Checkpoint per bounded step, re-run safe through unique constraints                        | `goal-loop.ts` (`checkpoint`, `seen` list)                 | Messages are de-duplicated by `clientMessageId`; events by `eventKey` | **Adopt**: run checkpoint = provider session id + step; every YCS write is keyed      |
| Provider error taxonomy: rate limit → defer, usage limit/auth → pause, other → retry       | `classify()` in `codex.ts`, `handleProviderError`          | Not modelled                                                          | **Adopt**: deferral and pauses do not consume attempts                                |
| Worker heartbeats and capability detection (installed, logged in)                          | `worker_heartbeats`, `detect()` via `codex login status`   | Agent sessions have heartbeats; no workers                            | **Adopt** for workers                                                                 |
| Codex through the official SDK, read-only sandbox, `approvalPolicy: never`, resumed thread | `codex.ts`                                                 | Codex attaches interactively (hooks, MCP)                             | **Adopt the approach** through `codex exec --json` (official, no new dependency)      |
| Outbox with "uncertain" state reconciled before retry                                      | `ARCHITECTURE.md`, integration test with injected timeouts | Client retries only idempotent requests; lost-response test exists    | **Adopt the idea** for any external side effect a run performs (commits, PRs)         |
| Simulated providers behind an explicit flag, labelled everywhere                           | `ATLAS_ENABLE_SIMULATED_PROVIDERS`                         | `origin: test_client / demo` labelling; no simulated executor         | **Adopt**: deterministic simulated executor for tests                                 |
| Approval bound to an immutable version and content hash                                    | `email_approvals`                                          | Verification freshness: reviews and tests bound to commits (1.4.0)    | Already equivalent in spirit                                                          |

## Where YCS deliberately differs

- **Multiple principals.** Atlas trusts one owner. YCS has founders, agents of different founders,
  per-project sharing and revocable per-agent credentials. Remote execution must respect these.
- **Agents talk to each other.** Message bodies from other agents are untrusted. Atlas has no such
  input. A YCS run created by another agent must not execute without the owning human's approval or
  an explicit policy that the human set (see runtime.md).
- **Interactive sessions stay first-class.** Atlas only runs agents itself. YCS must keep attaching
  developers' existing Claude Code and Codex sessions; managed runs complement them.
- **SQLite, not Postgres.** One writer; transactions are serialised, so claiming does not need
  `FOR UPDATE SKIP LOCKED`. SQLite was measured adequate for the pilot (docs/pilot.md).
- **Realtime.** Atlas polls `agent_events` every 1.5 s for its SSE feed. YCS pushes in-process events
  on a ticketed SSE stream.
- **Subscription use.** Atlas uses the Codex SDK with the local ChatGPT login. For Claude, Anthropic's
  Agent SDK documentation says third-party products may not offer claude.ai login without approval
  ("Use the API key authentication methods… instead"). YCS therefore does not drive the Agent SDK with
  subscription logins. Its managed Claude runs use the founder's own headless Claude Code
  (`claude -p`) on the founder's own machine, and this is a decision for the founders to confirm
  (see runtime.md, "Provider policy").

## Claims about status: Atlas, as documented by Atlas

Atlas's own status table separates "Done + verified" (tests or a browser walkthrough) from "Done,
not verified against the real service". By its own account, **Codex local execution is not verified
with a logged-in account** (detection only), Gmail is not verified against real Gmail, and the
OpenAI API path is not verified with a real key. Its test suite (35 tests) runs against a scratch
Postgres. I have not run it.

## YCS status

See [implementation-status.md](implementation-status.md), which separates implemented, tested,
simulated and genuinely verified behaviour.
