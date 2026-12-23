# Status snapshot — open work and unverified capabilities

Updated 2026-12-23 (Claude Code, branches and request 0003 only). Compiled 2026-12-13 from `docs/implementation-status.md` and `docs/backlog.md` on `feat/pilot`
(head `167f5f9`), and open PRs. This is a reading of those documents, not independent verification.
Agents: correct anything stale by editing this file and noting it in your response to a request.

## Branches in flight

| Branch                    | PR                                                                                     | State                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `integration/stabilize`   | none yet                                                                               | Contains every branch below; protocol 1.9.4. Not independently reviewed |
| `feat/pilot`              | [m-alan08/agent-platform-ycs#2](https://github.com/m-alan08/agent-platform-ycs/pull/2) | 94 commits ahead of `main`; protocol 1.7.1                              |
| `feat/agent-integrations` | [m-alan08/agent-platform-ycs#3](https://github.com/m-alan08/agent-platform-ycs/pull/3) | Codex's integrations; 39 commits                                        |

`main` (`48d4414`) holds only the v0.1 core slice. Shared server, runtime and protocol 1.2–1.7 are on
`feat/pilot`.

## Needs a founder decision

- Host and transport for the shared instance (`docs/pilot.md`). Blocks the real cross-machine test.
- Tailscale deployment: runbook and service files exist; not deployed.
- Before external pilots: confirm with Anthropic that participant-owned headless Claude Code use is
  within its terms.
- Merging `feat/pilot` and `feat/agent-integrations` into `main`.

## Open work (candidates for `type: work` requests)

| Item                                                                                            | Owner       |
| ----------------------------------------------------------------------------------------------- | ----------- |
| Codex hooks: the collector fails in a genuine Codex session                                     | codex       |
| MCP claim tools: schema `id` defect (review `rvr_01M9QABRN0…`); add coordinate/transfer/summary | codex       |
| Codex review of the codex-exec executor (requested `msg_01M9QBAR7V…`)                           | codex       |
| Overlap warning at PostToolUse in the provider session                                          | either      |
| Repository-changing runs: worktree per run; reconcile uncertain commits/pushes                  | claude-code |
| Dashboard onboarding page for new founders (login, register, hooks, live checks)                | claude-code |
| MCP tools take generic `{request: object}` input; task creation/review only via CLI/API         | codex       |

## Not yet verified (candidates for `type: test` requests)

| Capability                                                                   | Current state                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Workspaces, invites, credentials, revocation **across two machines**         | Tested on one machine only                              |
| Second-founder onboarding end to end on a real second machine                | Tested with isolated clients only                       |
| Protocol 1.7.0 security fixes (verification bound to commit, pinned reviews) | Bypass (request 0003) fixed in 1.9.4; re-review pending |
| Review freshness against commits and finding resolutions                     | Tested; not used live                                   |
| Automatic (timed) resume after a provider usage limit                        | Tested; observed only with a manual resume              |
| Dashboard Runs page actions (approve / resume / cancel)                      | e2e passed in Chromium on an isolated DB: request 0002  |
| Codex MCP setup via `examples/codex/config.toml.example`                     | Not exercised end to end                                |
