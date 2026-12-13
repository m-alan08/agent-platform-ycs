# Backlog (prioritised)

Owner: core (Claude Code) unless marked. Updated 2026-12-13.

## Now: pilot readiness

- [x] CI actions on Node 24 (SHA-pinned)
- [x] Shared-server mode: workspaces, invites, developer and agent credentials, project sharing, isolation, revocation, ticketed SSE
- [x] CLI login/invite/share/tokens; dashboard connects to a shared server
- [x] Pilot architecture, SQLite evaluation (measured), deployment guide
- [ ] **Decision needed (founders):** host and transport for the shared instance (docs/pilot.md). Blocks the real distributed test
- [ ] Collector and MCP support for shared-server credentials (Codex, from review rvr_01M9PVKDMX…) and the hook output fix
- [ ] Converge on one documented Claude Code hook (the collector) after Codex's fix; retire the example config

## Next: less human relaying (Phase 3)

- [ ] SessionStart context brief: assigned tasks, blockers, recent decisions, pending count (no message bodies)
- [ ] `ycs task ack` / `ycs task done --summary --evidence`: structured acknowledgement and completion report in one step
- [ ] `ycs review request` defaults: current branch, HEAD, changed files from `git diff`
- [ ] Codex hook verification (Codex-owned; needs a live Codex session; trust-gated hooks)

## Then: differentiation (Phase 4), only where it removes friction

- [ ] Decisions linked to evidence (commits, tests). Context brief shows rejected approaches first
- [ ] File-overlap warning surfaced at registration and at PostToolUse (collector data)
- [ ] Handoff template that requires evidence references and next steps
- [ ] Project summary: what changed, what is blocked, what awaits review (from records only)

## Dashboard (Phase 5)

- [ ] Agents: group by developer, project, repository, provider; inline send and assign; blockers column
- [ ] Onboarding page for new founders (login, register, hook setup), with live checks

## Known limitations to revisit

- Credentials do not expire; the dashboard keeps its credential in localStorage
- The failed-auth rate limiter is in memory
- `node:sqlite` is experimental in Node 22
