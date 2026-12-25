# Backlog (prioritised)

Owner: core (Claude Code) unless marked. Updated 2026-12-13 05:55 UTC.

## Chats: what is left (founder's list, 2026-12-23)

- [x] An answer cut off by a limit keeps its changes, also when stopped near it (1.13.0)
- [x] Claude Code and Codex report their own percentage while they answer
- [x] An AI tells a teammate's AI what it should know (1.13.0)
- [x] An AI asks a teammate's AI; its person allows the answer with one click (1.16.0)
- [x] Nobody has to start `ycs worker` by hand: `ycs start --at-login` (macOS)
- [x] Nobody has to run anything themselves: a cloud computer for each person (1.16.0). Needs hosting
- [ ] Starting by itself on Linux and Windows
- [x] More AIs that answer: Gemini and Grok (built, not yet tried with a real account)
- [x] Cursor as an AI that answers (built, not yet tried with a real account or on a Mac)
- [ ] Ask Cursor whether its terms allow that ([provider-compliance.md](provider-compliance.md))
- [x] Try real Claude Code on a person's computer (2026-12-24)
- [x] Real chats on 1.16.0 on a person's Mac (2026-12-24): a new chat in 1.7 s, the next messages in 1.3 s, a
      chosen model, web, code with a file, and from ChatGPT at its limit to Claude
- [ ] Try real Codex, with a picture. Its week was used up both times, until 2026-12-27
- [ ] Try on a hosted server: a real sign-in to Claude on a cloud computer, and a real pull request
- [x] "Create PR", and going on from another computer. Needs the GitHub App (1.16.0)
- [x] The founder picks a person and sees all their chats (1.16.0)
- [x] Models, thinking, and answers while they are written (1.14.0). Codex gives its answer whole

Everything a normal AI chat does, plan `master-plans/2026-12-24-everyday-chat-features.md`:

- [x] Files in: PDF, pictures, Word, Excel, PowerPoint, text (1.15.0)
- [x] Web, code that is locked in, files out with a preview, and what the AI did (1.15.0)
- [x] Edit and retry with every version kept, rename, pin, delete, search (1.15.0)
- [x] Memory and instructions for a person, instructions and files for a project (1.15.0)
- [x] Codex live, and pictures (1.15.0)
- [ ] Later: connectors, scheduled tasks, voice and dictation, deep research, skills, sharing links, study mode, archive

## Now: pilot readiness

- [x] CI actions on Node 24 (SHA-pinned)
- [x] Shared-server mode: workspaces, invites, developer and agent credentials, project sharing, isolation, revocation, ticketed SSE
- [x] CLI login/invite/share/tokens; dashboard connects to a shared server
- [x] Pilot architecture, SQLite evaluation (measured), deployment guide
- [ ] **Decision needed (founders):** host and transport for the shared instance (docs/pilot.md). Blocks the real distributed test
- [x] Collector and MCP support for shared-server credentials and the hook output fix (Codex 3a6d986, integrated f44a57e; agent credentials only, trusted servers 97c55a8)
- [x] Converge on one documented Claude Code hook: the collector via `packages/collector/bin/ycs-hook.mjs` (verified with real `claude -p` sessions)
- [x] Test-path isolation and database lock after the live-database incident (c664227)
- [x] Online backup, verify, restore; migration guarded by the lock (882f7a5)
- [x] Tailscale runbook, service templates, `ycs diagnose`, reconnection tests (505f3e6). **Not deployed**: needs founder approval to install Tailscale and choose the host
- [x] Client refuses redirects (Codex finding, 1d7875a)

## Next: less human relaying (Phase 3)

- [x] SessionStart context brief: `ycs context --brief` (wire into the collector's SessionStart once merged)
- [x] `ycs task ack` / `ycs task done`: structured acknowledgement, evidence, review request and completion report
- [x] `ycs review request` defaults: branch, HEAD and changed files from git
- [ ] Codex hook verification (Codex-owned; needs a live Codex session; trust-gated hooks)

## Then: differentiation (Phase 4), only where it removes friction

- [x] Decisions linked to evidence (commits, tests), verified vs agent-reported support; rejected approaches first (c4257e7)
- [x] Work claims: declared scope, related tasks, overlap notification, potential vs confirmed conflict (a72ffb5, protocol 1.3.0)
- [x] Structured handoff (`ycs handoff`): done, remaining, failed approaches, commits and files from git; `ycs context --task` packs
- [ ] MCP claim tools (Codex): delivered, review requested changes (schema `id` defect, rvr_01M9QABRN0…); 1.4/1.5 tools (coordinate, transfer, summary) to add
- [ ] Show the overlap warning at PostToolUse in the provider session itself (collector data exists)
- [x] Coordination summary: who acts next and how, from records only (`ycs summary`, dashboard 'Who acts next'; d167050, c1627ad)

## Managed execution runtime (protocol 1.5.0, docs/runtime.md)

- [x] Durable runs: owner approval gate, leases with fencing tokens, heartbeats, checkpoints, bounded retries, limit pauses, cancellation, crash recovery
- [x] Worker with keyed side effects; simulated, Claude headless and Codex exec executors; no YCS credentials or paid API keys reach providers
- [x] Delegations to `--managed` agents request runs; runs in the summary; dashboard Runs page
- [x] Live with Claude: execution, SIGKILL recovery with session resume, duplicate delegation
- [x] Live with Codex: completed after the usage-limit reset (docs/demonstrations.md §3)
- [ ] Codex → Claude delegation from a real Codex instance
- [x] Decision (2026-12-13): personal Claude Code subscription logins for managed runs approved for internal tests only
- [x] Route for pilots chosen: participant-owned execution with explicit per-person consent (`ycs runtime consent`), no API keys
- [ ] **Before external pilots (human step):** confirm with Anthropic that participant-owned headless Claude Code use is within its terms
- [ ] Repository-changing runs: worktree per run, uncertain-side-effect reconciliation for commits and pushes (Atlas outbox pattern)
- [ ] Codex review of the codex-exec executor (requested, msg_01M9QBAR7V…)

## Dashboard (Phase 5)

- [x] Agents: group by developer, project, repository, provider; live-only by default; send and assign on agent pages
- [x] Blockers column on Agents (blocked tasks per agent)
- [x] Overview orders attention urgent-first; Overlaps tile (confirmed / potential); task ownership, declared scope and related work (d0dd655)
- [x] Runs page (approve, resume, cancel for owners) and 'Who acts next' panel
- [ ] Onboarding page for new founders (login, register, hook setup), with live checks (CLI `ycs diagnose` exists)

## Fixed along the way

- [x] Pending means "needs the recipient" (retrieved no-ack messages stop nagging)
- [x] No unanswered-delegation signal once a task is closed
- [x] CI lint failures on feat/pilot (148b9bf–515337d), fixed in 1f66fe2

## Known limitations to revisit

- Keys of invites do not expire, and the dashboard keeps them in localStorage (not after a sign-in with GitHub)
- The failed-auth rate limiter is in memory
- `node:sqlite` is experimental in Node 22

## From the duplicate-session incident (2026-12-13, docs/dogfooding.md)

- [ ] Worktree ownership lock (`.ycs/owner.lock`), checked by `ycs` writers and the MCP server
- [ ] Coordination signal for two live sessions of one agent key
- [ ] Backend lock records its starting session/agent, shown by `/health` and `ycs diagnose` (the lock itself already prevents two backends on one database)
