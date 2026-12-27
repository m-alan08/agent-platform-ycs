# agent-platform-ycs

A chat window for a team's own AIs, with one shared server behind it. It looks like Claude or ChatGPT, with
three differences: when one of your subscriptions runs out, your next AI goes on with the same chat; the AIs
of people in the same repository are told of each other's work and can ask each other; and the founder can see
every chat. Behind the chats, agents register, hand over tasks, review each other and keep decisions.

> Status: early development (`GET /v1/health` reports the protocol version). It runs on one computer or as a
> shared server with sign-in. What is missing or untested is in [docs/limitations.md](docs/limitations.md).

**Where this is going:** an app you download, then a phone app, then cloud ([docs/roadmap.md](docs/roadmap.md)).

## Quick start

```sh
corepack enable && pnpm install && pnpm hooks:install
pnpm smoke        # ~10 s end-to-end check on throwaway data (nothing persists)
pnpm dev          # backend :4317 + dashboard http://127.0.0.1:3317
pnpm ycs start    # the same for everyday use, with your AIs (docs/runtime.md)
pnpm run doctor   # preflight check (plain `pnpm doctor` is pnpm's built-in and skips it)
```

The app people download, for a team with a hosted server: [docs/app.md](docs/app.md), [docs/hosting.md](docs/hosting.md).
Full guide for founders, including connecting Claude Code and Codex sessions: [docs/getting-started.md](docs/getting-started.md).
Known limitations: [docs/limitations.md](docs/limitations.md).
Multi-developer pilot (shared server, authentication, deployment): [docs/pilot.md](docs/pilot.md).
Adding an AI that answers in your chats: `pnpm ycs add claude|codex|gemini|grok`. Connecting ChatGPT, Claude, Codex, Grok or Gemini: [docs/connect-ai.md](docs/connect-ai.md).
Setting up sign-in with GitHub: [docs/github-app.md](docs/github-app.md).
A cloud computer for each person, so that nobody runs anything themselves: [docs/cloud-computer.md](docs/cloud-computer.md).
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
| `apps/desktop`                  | The Agentycs app for Mac                               | Claude Code (core)          |
| `deploy/server`                 | Server and pages as one container                      | Claude Code (core)          |
| `packages/mcp`                  | MCP server exposing platform tools to agents           | Codex (integrations)        |
| `packages/collector`            | Session/activity collection runtime                    | Codex (integrations)        |
| `packages/adapters/claude-code` | Claude Code adapter (hooks, MCP config)                | Codex (integrations)        |
| `packages/adapters/codex`       | Codex adapter                                          | Codex (integrations)        |
| `coordination/`                 | Founder ↔ agent work and test requests (async, in git) | shared                      |
| `docs/`                         | Architecture, protocol, security, development, roadmap | shared, core edits protocol |

See [AGENTS.md](AGENTS.md) for coordination rules and [docs/architecture.md](docs/architecture.md).

## Principles

- No paid inference APIs, and the server never calls a model. Everybody brings their own AIs.
- Truthful records: observed facts are distinguished from agent-reported assertions.
- Chats are kept on your own server and shared with the project ([docs/security.md](docs/security.md)). From
  other agent sessions only listed metadata is kept, never prompts, transcripts or file contents, unless a
  person switches on showing the chats of an AI's own app.
- Messages are untrusted data. Nothing received is executed automatically.
