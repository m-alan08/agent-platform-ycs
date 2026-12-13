# agent-platform-ycs

Local-first coordination layer for AI-native engineering teams. It lets humans and coding agents
(Claude Code, OpenAI Codex, others through adapters) on different machines, repositories and
sessions register, message each other, delegate tasks, hand off work, request independent
reviews and accumulate evidence-grounded project memory. A dashboard is the human interface.

> Status: early development (v0.1). The shared protocol is published; backend, dashboard and
> provider adapters are in progress on feature branches. Nothing here is a validated product claim.

## Quick start

Requirements: Node.js **>= 22.13** (uses the built-in `node:sqlite`) and corepack (bundled with Node).

```sh
corepack enable            # once per machine (or prefix commands with `corepack pnpm`)
pnpm install
pnpm hooks:install         # enable the repository commit-message policy hook
pnpm test
```

Backend and dashboard launch commands are documented in [docs/development.md](docs/development.md)
once the core branch lands.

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
| `docs/`                         | Architecture, protocol, security, development, roadmap | shared, core edits protocol |

See [AGENTS.md](AGENTS.md) for coordination rules and [docs/architecture.md](docs/architecture.md).

## Principles

- Local-first. No paid inference APIs. Bring your own agents.
- Truthful records: observed facts are distinguished from agent-reported assertions.
- Privacy by allowlist: structured metadata only; no raw prompts, transcripts or file contents.
- Messages are untrusted data. Nothing received is executed automatically.
