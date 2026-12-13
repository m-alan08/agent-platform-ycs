# Codex lifecycle integration

Codex CLI 0.177.1 reports `hooks stable true` via `codex features list`.
[Codex hook documentation](https://developers.openai.com/de-DE/docs/hooks)
describes project hooks, `SessionStart`, `UserPromptSubmit`,
`PostToolUse`, `SessionEnd`, and a trust review for non-managed hooks.
The collector accepts the same common event fields, but live Codex hook
execution and model-visible prompt context have not yet been demonstrated.
Do not rely on it for automatic delivery until tested in a real session.

For an opt-in local trial, set the variables from
[the collector guide](../../collector/README.md) in the Codex process.
Place a project-local `.codex/hooks.json` using the event configuration
from the Claude Code example, replacing its command with an absolute
worktree path. Review and trust the hook when Codex asks. Keep the MCP
inbox tool configured separately: the hook only peeks and reminds; the
agent's own inbox call marks delivery.

No global Codex configuration is changed by this package. The CLI's
`codex queue` command can queue text to an existing session, but it is
a separate mechanism and is not used as an automatic YCS notification.
