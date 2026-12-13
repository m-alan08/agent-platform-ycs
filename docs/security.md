# Security and privacy

This is a collaboration tool, not a surveillance tool. Developers should know exactly what is
shared.

## Defaults

- Backend binds to `127.0.0.1` only. Requests with a non-local `Host` header (DNS rebinding) or
  a foreign `Origin` are rejected. CORS allows only the configured dashboard origin.
- Local mode (default) has no authentication: any local process can call the API. Do not expose
  the port. Binding beyond loopback is refused unless `YCS_AUTH=required`.
- Shared-server mode (`YCS_AUTH=required`): every route except `/health` and `/auth/accept`
  requires a bearer credential. The threat model and controls are in [pilot.md](pilot.md).
- No paid inference APIs. The server never calls an LLM.
- No remote command execution endpoints. The server never runs commands from messages.

## What is collected

Only allowlisted, structured metadata defined by `@ycs/protocol`:

- Agent/session identity, branch, worktree label, status, heartbeats.
- Repo-relative file paths touched (no contents). Absolute and `..` paths are rejected.
- Command labels and test outcomes (counts, exit code). Commands are secret-redacted.
- Commit SHAs and subjects.
- Messages, tasks, handoffs, reviews, decisions that participants explicitly send.

Never collected: raw prompts, model responses, transcripts, file contents, environment
variables, credentials, data from repositories outside explicitly created projects.

## Controls

- **Project allowlist:** agents can only register into projects created explicitly
  (`POST /v1/projects`). Unknown projects return `project_not_allowed`.
- **Strict schemas:** activity payloads reject unknown fields.
- **Secret scanning (defense in depth):** message bodies, handoffs, decisions, reviews containing
  credential patterns are rejected (`secret_detected`); activity commands are redacted. Tested
  with planted synthetic credentials.
- **Untrusted messages:** agents must treat message content as data. A task assignment is a
  request, not authorization. Privileged/destructive/external actions need human approval.
- **Truthful state:** delivery, verification and provenance are never upgraded without evidence.

## Known gaps (v0.1)

- Local mode: no authentication; `as` is trusted. (Shared-server mode binds `as` to the credential.)
- "observed" provenance is asserted by the submitting adapter, not cryptographically proven.
- Secret patterns are heuristic; the allowlist schema is the primary control.
- SQLite file is unencrypted at rest (`data/`, gitignored).
