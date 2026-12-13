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
Copy [the hook example](../../../examples/codex/hooks.json) to the target
repository's `.codex/hooks.json`, replace `/ABSOLUTE/YCS/CHECKOUT` with the
absolute YCS checkout path, and review the project hook trust request in
Codex. The process environment supplies the `YCS_*` variables. Keep the MCP
inbox tool configured separately: the hook only peeks and reminds; the
agent's own inbox call marks delivery.

On 2026-12-13, a genuine `codex exec` 0.177.1 session was run in an isolated
non-YCS Git repository against an auth-required loopback server with a
synthetic agent credential and one queued message. Codex printed
`Untrusted project-local configuration is disabled` and did not execute the
project hook. The model reported no YCS reminder, the message remained queued,
and no new hook session was registered. This run demonstrates the trust gate;
it does not establish that reminder context reaches the model after trust.
No project trust setting was changed for this test.

No global Codex configuration is changed by this package. The CLI's
`codex queue` command can queue text to an existing session, but it is
a separate mechanism and is not used as an automatic YCS notification.
