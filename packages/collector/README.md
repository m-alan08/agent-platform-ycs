# Provider lifecycle collector

Opt-in hooks register a Claude Code or Codex session with YCS, capture
allowlisted file changes, and surface a pending-inbox reminder at a prompt
checkpoint. The reminder **peeks**; it does not mark a
message delivered. The coding agent must call `ycs_inbox` or `ycs inbox`,
read the untrusted body, then acknowledge it explicitly.

The hook runner reads provider JSON from stdin. It never reads or sends
`prompt`, `transcript_path`, file contents, tool output text, or
unrelated environment values. It sends only the configured identity and
project fields. A successful Write/Edit/MultiEdit hook sends only a repo-relative path
inside the configured worktree. The backend records `session_started` on
registration and `session_ended` when the hook ends the session, avoiding
duplicate lifecycle events. Each file event has a stable idempotency key. API
failures are reported to stderr without blocking a coding session; a later
matching hook can retry registration.

Before launching a provider, set these environment variables in that
provider process:

| Variable               | Example                      | Purpose                                     |
| ---------------------- | ---------------------------- | ------------------------------------------- |
| `YCS_PROVIDER`         | `claude-code`                | Must be `claude-code` or `codex`            |
| `YCS_PROJECT`          | `agent-platform-ycs`         | Existing allowlisted project                |
| `YCS_REPOSITORY`       | `agent-platform-ycs`         | Repository name in project                  |
| `YCS_WORKTREE`         | `/absolute/path/to/worktree` | Exact allowed Git root                      |
| `YCS_AGENT_KEY`        | `claude-code:alan:core`      | Stable agent identity                       |
| `YCS_AGENT_NAME`       | `Claude Code (core)`         | Display name                                |
| `YCS_DEVELOPER_HANDLE` | `alan`                       | Human developer identity                    |
| `YCS_API_URL`          | `http://127.0.0.1:4317/v1`   | Optional API URL                            |
| `YCS_ORIGIN`           | `test_client`                | Only for synthetic tests; default is `live` |

Use a project-local provider configuration to call
`node /ABSOLUTE/PATH/TO/agent-platform-ycs/packages/collector/bin/ycs-hook.mjs`
for `SessionStart`, `UserPromptSubmit`, `PostToolUse`, and `SessionEnd`.
Run it with `node` directly, not through `pnpm`: corepack picks the pnpm version from the hook's
working directory, so a `pnpm --filter` hook fails in any repository other than this one. The
direct entry point is also faster (about 0.2–0.3 s per call, measured).
See the adapter READMEs for examples. These hooks run only after the provider
loads and trusts the configuration. They do not interrupt or awaken idle agents.

The collector uses an agent credential (`ycs_a_…`) from `YCS_TOKEN` or from the mode-0600
`<worktree>/.ycs/session.json` written by `ycs register` for the same server. Developer
credentials are refused; it never reads `~/.config/ycs/credentials.json` or issues credentials.
It talks only to loopback or to an https server a human trusted on this machine
(`ycs login --server …` or `ycs trust add <url>`; see `@ycs/client/node`). Trust cannot be granted
through environment variables or project files.

At `SessionStart` it adds a bounded context brief (your open tasks, pending-message count,
conventions, rejected approaches, known issues and attention signals; titles only, never message
bodies). At `UserPromptSubmit` it adds a one-line pending-message reminder.

The installed Claude Code 2.1.346 supports the four events above in its
[hook reference](https://code.claude.com/docs/en/hooks). Its
`UserPromptSubmit` hook can add context before the model processes a prompt.
Verified live on 2026-12-13 with Claude Code (`claude -p`, auth-required scratch server, synthetic
credentials, a non-YCS repository): the model received the SessionStart brief and the
UserPromptSubmit reminder; the message stayed queued; SessionEnd closed the session.

Codex CLI 0.177.1 reports `hooks stable true`; the project hook example is
provided as an opt-in configuration, but its live behavior has not yet been
demonstrated on this machine. Do not describe these hooks as push
notifications.

## Usage limits (protocol 1.10.0)

`bin/ycs-statusline.mjs` is a Claude Code status line. It needs the same variables as the hooks, reads
only the used percentage and reset time of the plan limits (Pro, Max and Ultra), reports the tighter one
and prints a line such as `YCS · 42% of plan limit used`. The `StopFailure` hook reports a turn that
ended on a rate limit; it never reads the error text or the answer. At 80% the agent is asked for a
handoff, at 95% its open tasks go to another agent of the same person.

`examples/claude-code/settings.local.json` has both entries. If you already use a status line, keep it and
report with `ycs usage --used <percent>` from it instead. Codex has no confirmed signal before its limit;
an agent can report with the `ycs_report_usage` tool.
