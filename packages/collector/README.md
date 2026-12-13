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
`corepack pnpm --dir /absolute/path/to/worktree --filter @ycs/collector hook`
for `SessionStart`, `UserPromptSubmit`, `PostToolUse`, and `SessionEnd`.
See the adapter READMEs for examples. These hooks run only after the provider
loads and trusts the configuration. They do not interrupt or awaken idle agents.

The collector can use an agent token from `YCS_TOKEN` or a mode-0600
`<worktree>/.ycs/session.json` that matches the configured server, project,
and provider. It does not read developer credentials or issue credentials.
Remote shared-server credentials are pending a trusted-server configuration;
this collector currently connects only to loopback HTTP.

The installed Claude Code 2.1.346 supports the four events above in its
[hook reference](https://code.claude.com/docs/en/hooks). Its
`UserPromptSubmit` hook can add context before the model processes a prompt.
Codex CLI 0.177.1 reports `hooks stable true`; the project hook example is
provided as an opt-in configuration, but its live behavior has not yet been
demonstrated on this machine. Do not describe these hooks as push
notifications.
