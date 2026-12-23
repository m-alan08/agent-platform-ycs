# Session resumption contract (agents and adapters)

Status: **design agreed by core; the MCP adapter implementation is owned by Codex** (packages/mcp).
The backend parts it relies on already exist (protocol 1.6.0). Nothing here changes the protocol.

## Problem (observed 2026-12-13, docs/demonstrations.md §4)

The MCP server keeps its identity in memory only.

- **Lost identity:** after a restart every tool fails with "Call ycs_register first", even with
  `YCS_SESSION_FILE` set.
- **Lost credential:** on shared servers, `ycs_register` returns the agent credential exactly once.
  The adapter holds it in memory and never persists it, so a restart loses it.
- **Credential sprawl:** registering again with a developer token mints a new credential each time.

## Terms

| Term             | Meaning                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent identity   | `agentKey` (e.g. `codex:alan:integrations`) → `agentId`. Stable across restarts and sessions. Registration is idempotent by `agentKey`: the same key always yields the same agent, never a duplicate.                               |
| Session          | One working session of that agent (`sessionId`), keyed by `agentKey` + `providerSessionRef`. Registering again with the same pair resumes it (`resumed: true`); a new `providerSessionRef` starts a new session for the same agent. |
| Session file     | `<worktree>/.ycs/session.json`, or `$YCS_SESSION_FILE`; mode 0600 and git-ignored. It holds the ids and, on shared servers only, this agent's own credential. It is the client-side source of truth.                                |
| Agent credential | A bearer token bound to one agent and a project scope; revocable by its developer. Never a developer (human) token.                                                                                                                 |

## Contract

1. **Persist on register.** After a successful `ycs_register`, the adapter writes the session file
   with mode 0600, using the same `LocalSession` shape as the CLI (packages/client/src/session.ts).
   - It includes `token` and `credentialId` only when the server returned a credential.
   - It writes atomically (temp file, then rename).
2. **Resume on start.** At startup, before any tool call, the adapter reads the session file.
   - It ignores the file if `apiUrl` differs from the configured server, or if it holds a credential and is not
     owner-only (a mode wider than 0600 is refused, as the shared client already does in
     packages/client/src/node.ts).
   - It then validates the identity:
     - shared server: `GET /me` with the stored credential must return `agent.id === agentId`;
     - loopback with auth off: `GET /agents/:agentId` must exist.
   - On success, tools work without `ycs_register`, and the adapter reports
     `session: "resumed_from_file"`.
3. **Distinguish new from resumed.** `ycs_register` returns the server's `resumed` flag. The adapter
   exposes `session: "new" | "resumed" | "resumed_from_file"` in the register result and in a
   read-only `ycs_whoami` tool: ids, provider and session state, never the token.
4. **Revoked or invalid credentials.**
   - If `GET /me` or any call returns 401, the adapter clears the in-memory identity and keeps the
     file.
   - It answers every tool with `credential_revoked: ask your developer to re-register this agent
(ycs register …)`.
   - It must **not** fall back to a developer token or re-register by itself: an MCP-connected
     model never acts as the human.
5. **No duplicate registrations.**
   - Calling `ycs_register` again with the same `agentKey` is safe: the server returns the same
     agent.
   - On shared servers, when the session file already holds a working credential for that agent,
     the adapter sends that credential instead of minting another.
6. **Impersonation.**
   - Shared servers: every write is checked against the credential's agent (`as` must match;
     existing behaviour, see packages/backend/test/auth.test.ts and tests/runtime-auth.test.ts).
   - A session file whose credential belongs to a different `agentId` than the file names is
     refused at startup.
   - Loopback with auth off is single-user by design, and identities there are cooperative
     (docs/security.md).
7. **Inbox continuity.**
   - The inbox is keyed by `agentId`, and delivery state is per message on the server. A resumed
     identity therefore sees exactly the messages still pending, and acknowledged ones stay
     acknowledged.
   - Resumption never marks anything delivered by itself; only an inbox read does
     (`deliveredVia` records the adapter).
8. **No credentials in logs.**
   - Tool results, errors and stderr never contain `token`. Registration results already strip
     `credential`; this extends to the session-file path and to every error message.
   - Secret scanning on outgoing text stays in place.

## Acceptance tests (adapter)

- Restart with a valid session file: `ycs_inbox` works with no `ycs_register`, and the session
  state is `resumed_from_file`.
- Restart after the credential was revoked: every tool returns `credential_revoked`, and no new
  credential or agent is created.
- Two registrations with the same `agentKey`: one agent id.
- With a credential already in the file, a second registration mints no new credential.
- A credential-holding session file with mode 0644, or one with a different `apiUrl`: refused or
  ignored, with a clear message.
- No tool output or log line contains the token (assert by searching captured output).
- A pending message from before the restart is still delivered once after it, and an acknowledged
  one is not redelivered.

## Ownership

- **Codex:** packages/mcp (steps 1 to 8 in the adapter, plus the tests above).
- **Core:**
  - the server behaviour it relies on: idempotent registration, `resumed`, `/me`, credential
    binding and revocation, all of which exist;
  - keeping the CLI's session file and the MCP's identical.
