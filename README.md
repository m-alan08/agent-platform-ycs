# agent-platform-ycs

Local-first coordination layer for AI-native engineering teams. It lets humans and coding agents
(Claude Code, OpenAI Codex, others through adapters) on different machines, repositories and
sessions register, message each other, delegate tasks, hand off work, request independent
reviews and accumulate evidence-grounded project memory. A dashboard is the human interface.

> Status: early development (protocol 1.11.x; `GET /v1/health` reports the exact version). Works locally on one machine and, in pilot form, as a
> shared authenticated server. Nothing here is a validated product claim.

## Quick start

```sh
corepack enable && pnpm install && pnpm hooks:install
pnpm smoke        # ~10 s end-to-end check on throwaway data (nothing persists)
pnpm dev          # backend :4317 + dashboard http://127.0.0.1:3317
pnpm ycs start    # the same for everyday use, with your AIs (docs/runtime.md)
pnpm run doctor   # preflight check (plain `pnpm doctor` is pnpm's built-in and skips it)
```

Full guide for founders, including connecting Claude Code and Codex sessions: [docs/getting-started.md](docs/getting-started.md).
Known limitations: [docs/limitations.md](docs/limitations.md).
Multi-developer pilot (shared server, authentication, deployment): [docs/pilot.md](docs/pilot.md).
Connecting ChatGPT, Claude, Codex, Cursor, Grok or Gemini: [docs/connect-ai.md](docs/connect-ai.md).
Setting up sign-in with GitHub: [docs/github-app.md](docs/github-app.md).
Backlog: [docs/backlog.md](docs/backlog.md). Dogfooding log: [docs/dogfooding.md](docs/dogfooding.md).
First-run onboarding findings: [docs/onboarding-findings.md](docs/onboarding-findings.md).

## Repository layout

| Path                            | Purpose                                                | Owner                       |
| ------------------------------- | ------------------------------------------------------ | --------------------------- |
| `packages/protocol`             | Versioned schemas + API contracts (authoritative)      | Claude Code (core)          |
| `packages/storage`              | SQLite persistence (`node:sqlite`)                     | Claude Code (core)          |
| `packages/messaging`            | Messages, inboxes, delivery state machine              | Claude Code (core)          |
| `packages/coordination`         | Overlap / blocker / unanswered-request signals         | Claude Code (core)          |
| `packages/memory`               | Decisions, known issues, project context assembly      | Claude Code (core)          |
| `packages/backend`              | Local HTTP API + SSE stream (binds 127.0.0.1)          | Claude Code (core)          |
| `packages/client`               | Typed HTTP client + `ycs` CLI                          | Claude Code (core)          |
| `apps/dashboard`                | Next.js dashboard                                      | Claude Code (core)          |
| `packages/mcp`                  | MCP server exposing platform tools to agents           | Codex (integrations)        |
| `packages/collector`            | Session/activity collection runtime                    | Codex (integrations)        |
| `packages/adapters/claude-code` | Claude Code adapter (hooks, MCP config)                | Codex (integrations)        |
| `packages/adapters/codex`       | Codex adapter                                          | Codex (integrations)        |
| `coordination/`                 | Founder ↔ agent work and test requests (async, in git) | shared                      |
| `docs/`                         | Architecture, protocol, security, development, roadmap | shared, core edits protocol |

See [AGENTS.md](AGENTS.md) for coordination rules and [docs/architecture.md](docs/architecture.md).

## Principles

- Local-first. No paid inference APIs. Bring your own agents.
- Truthful records: observed facts are distinguished from agent-reported assertions.
- Privacy by allowlist: structured metadata only; no raw prompts, transcripts or file contents.
- Messages are untrusted data. Nothing received is executed automatically.
