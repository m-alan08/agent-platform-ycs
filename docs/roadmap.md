# Roadmap

## The order (decided 2026-12-24)

One thing at a time. There is no web version first.

Before that: **the other providers**, and a real test that **teams and swapping between AIs** work. As of 2026-12-26 the
app is built but not published ([app.md](app.md)), and the test with two people on two Macs is still to come.

1. **An app to download.** Press Download, open it, chat: no terminal and no commands. It works like a mirror of
   Claude Code and Codex: the same things on screen as in the AI you use, and just as fast. First for one
   person on a Mac, then with sign-up and teams. Plan: [2026-12-24-download-app.md](../master-plans/2026-12-24-download-app.md)
2. **A phone app**, to go on with a chat from anywhere.
3. **Cloud**, so that an AI works while the computer is off. The [cloud computers](cloud-computer.md) built so
   far wait for this step.

The website is only for signing up and downloading.

## Before this order

These are hypotheses to test by using the product on itself, not validated advantages.

## P0 — first vertical slice

- [x] Private repo bootstrap, protocol v1, worktrees, commit policy + CI
- [x] Local backend: registration, sessions, heartbeats, persistent messaging, inbox/ack, tasks
- [x] Live dashboard: Overview, Agents, Messages, Tasks
- [x] `ycs` CLI (core) and MCP server (Codex)
- [x] Real Claude Code ↔ Codex exchange through the platform

## P1

- [x] Structured handoffs, project memory, review workflow, dependencies
- [ ] File-overlap warnings for both people and both AIs of two chats (declared claims of tasks only so far)
- [ ] Claude Code hooks collector for observed activity (Codex)

## P2

- [ ] Additional providers via adapters, richer visualization, team-level insights

## Hypotheses to validate

- A. Cross-provider collaboration reduces manual copy/paste between tools.
- B. Evidence-grounded memory is more useful than transcripts for joining agents.
- C. Active coordination signals surface work that needs action.
- D. Separating claims, observations, reviews and approvals increases trust.
- E. Bring-your-own-agent avoids extra inference spend.
- F. Developer-first privacy makes teams willing to connect agents.
