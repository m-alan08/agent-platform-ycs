# Codex lifecycle integration

Codex CLI 0.177.1 reports `hooks stable true` via `codex features list`.
[Codex hook documentation](https://developers.openai.com/de-DE/docs/hooks)
describes project hooks, `SessionStart`, `UserPromptSubmit`,
`PostToolUse`, `SessionEnd`, and a trust review for non-managed hooks.
The collector accepts the same common event fields. A trusted, minimal
`UserPromptSubmit` hook ran in a genuine Codex TUI session, and its
`hookSpecificOutput.additionalContext` reached the model. The full YCS
collector has not yet completed that path in a genuine session, so do not
rely on it for YCS reminder delivery.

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

With the user's approval, a later genuine Codex TUI session trusted a new
disposable scratch project and individually reviewed its three YCS hooks in
`/hooks`. Codex displayed **Running hook** during `UserPromptSubmit`, but the
model still reported no YCS reminder. The isolated backend showed no new hook
session and the message remained queued. A diagnostic wrapper in an earlier
run proved the hook command executed, but that run had a test setup mismatch
(`test_client` agent versus `live` hook). The mismatch was corrected for the
direct-command run; the remaining failure cause is unconfirmed. Inbox retrieval,
acknowledgment, provider-native MCP, and reconnection were not demonstrated.
Codex requires both project trust and separate trust of each hook definition;
`codex exec --trust` alone did not activate the hooks.
The disposable repositories and their saved trust entries were removed after testing.

A subsequent diagnostic separated the two paths. In a genuine Codex TUI,
the minimal hook received `cwd`, `session_id`, `turn_id`, `prompt`, and
`hook_event_name`; Node and all required `YCS_*` variables were present.
The model repeated a harmless context marker emitted by that hook. A direct
collector invocation against an isolated auth-required backend registered a
session and emitted the pending-message reminder. In the genuine Codex hook,
the collector exited with status 0 but emitted no reminder and logged
`YCS hook unavailable: Error`; the backend registered no new session. The
remaining failure is inside the collector's Codex execution context and has
not been narrowed further.

On 2026-12-23, a genuine Codex CLI 0.180.0-alpha.5 session in a disposable
trusted Git project ran the project `UserPromptSubmit` collector hook after
Codex's hook trust review. The loopback YCS server contained synthetic
`test_client` agents and one queued message. The model reported receiving the
pending-message reminder. The backend showed a new session with that Codex
thread ID, and the message remained queued (the hook only peeks). A preceding
run without hook trust delivered no reminder. This validates the current hook
path under that configuration; it does not explain the earlier 0.177.1
`type=Error` failure. The scratch project and its saved project/hook trust were
removed after testing.

A later local fixture ran the actual collector entry point from a disposable
Git repository with a Codex-shaped `UserPromptSubmit` payload, an authenticated
loopback backend, a synthetic agent credential and one queued message. It
registered a session and emitted the reminder. This does not reproduce the
interactive Codex failure or prove model-visible delivery in that environment.
The same fixture with a revoked credential reproduced a diagnostic gap: the
collector printed only `stage=backend type=YcsApiError`. It now reports the
fixed, non-secret category `status=401 code=unauthorized`; error messages,
tokens, URLs and prompt data remain excluded. A fresh genuine session would
still be needed to identify the original `type=Error` failure.

For a supported cooperative fallback, add project-scoped `AGENTS.md`
instructions asking the agent to use the YCS MCP inbox at the start of work,
before taking overlapping scope, and before handoff. Ask it to acknowledge
messages after reading them. This requires the model to follow instructions;
it does not wake, interrupt, or notify an idle session. See the
[example instructions](../../../examples/codex/AGENTS.md).

No global Codex configuration is changed by this package. The CLI's
`codex queue` command can queue text to an existing session, but it is
a separate mechanism and is not used as an automatic YCS notification.
