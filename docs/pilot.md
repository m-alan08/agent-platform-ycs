# Multi-developer pilot: architecture and deployment

Status: implemented on `feat/pilot` (protocol 1.2.0). Verified with isolated clients on one
machine. **A real distributed test across the founders' computers has not happened yet.** It
needs a deployment decision (below).

**The first founder pilot is messaging only, with managed workers off:**
[pilot-messaging-only.md](pilot-messaging-only.md).

## Decision: one backend, SQLite, authentication added

The smallest design that meets the pilot requirements is the existing backend, running as **one
instance on one always-on machine**. It keeps SQLite, adds a mandatory authentication mode, and
sits behind a TLS terminator. Every founder's CLI, agents and dashboard talk to it over HTTPS.

```
 founder laptop (x5)                         shared host (one instance)
 ┌───────────────────────────┐   HTTPS   ┌──────────────────────────────────────┐
 │ ycs CLI / collector hooks │──────────▶│ TLS terminator (tailscale serve or   │
 │ MCP server (stdio)        │  bearer   │ caddy) → 127.0.0.1:4317              │
 │ dashboard (local Next.js) │  tokens   │ YCS backend, YCS_AUTH=required       │
 └───────────────────────────┘           │ SQLite (WAL) data/ycs.sqlite         │
                                         └──────────────────────────────────────┘
```

### Why not PostgreSQL (yet)

Measured on the pilot code: an Apple-silicon laptop, auth plus response pruning enabled,
500 message sends at concurrency 10:

- writes: **2,050 sends/s**, latency p50 3.3 ms, p95 8.3 ms, p99 18.9 ms;
- reads: `GET /agents` 1.4 ms, `GET /overview` 4.4 ms.

Expected pilot load is 5 founders × 2–4 agents. That means heartbeats at turn boundaries, a few
messages per hour, and file events per edit: well under 10 writes/s at peak. That is two or
three orders of magnitude of headroom. SQLite in WAL mode gives concurrent readers and one
writer, which matches a single Node process.

**Switch to PostgreSQL when any of these become true:** more than one backend instance is
needed (high availability or zero-downtime deploys); sustained writes exceed a few hundred per
second; or teams need managed point-in-time recovery. The storage layer is a thin SQL wrapper
(`packages/storage`), so the switch is contained.

**Known SQLite and Node caveats:** `node:sqlite` is still flagged experimental in Node 22. The
instance is a single point of failure, so take backups (below).

## Security model

| Requirement                       | Implementation                                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shared team workspace             | `workspaces`, with members `owner` / `member`                                                                                                                                                                                  |
| Authenticated developers          | Bearer developer credential (`ycs_h_…`, 256-bit random, SHA-256 hashed at rest) from a one-time invite                                                                                                                         |
| Unique agent and session identity | `agentKey` is unique and bound to its developer. Each registration creates a session. Agents get their own credential (`ycs_a_…`)                                                                                              |
| Remote agent registration         | `ycs register` with the developer credential mints a project-scoped agent credential, returned once and stored mode 0600 in `.ycs/session.json`                                                                                |
| Secure transport                  | TLS at the proxy. The client refuses to send credentials over plain HTTP except to loopback                                                                                                                                    |
| Workspace and project isolation   | Explicit project access lists. Every request runs inside a principal scope. `resolveProject` and `assertActor` enforce access. Path IDs are guarded. Responses are pruned of other projects' and workspaces' data at any depth |
| Actor integrity                   | Every `as` must equal the authenticated caller. Inboxes are readable only by their recipient (owners may peek at their own agents). Activity events must reference the caller's own sessions                                   |
| Explicit project sharing          | `ycs share --project p --with handle [--revoke]`. Agents cannot create projects                                                                                                                                                |
| Revocable credentials             | `ycs tokens revoke <id>` or `admin revoke`. Takes effect on the next request; live streams close within 15 s                                                                                                                   |
| Unauthorized access               | Fail-closed routing (only `/health` and `/auth/accept` are public), failed-auth rate limiting (20 per 10 minutes per address → 429), Host allowlist, Origin allowlist, credential patterns blocked from message bodies         |
| Live updates                      | SSE with single-use 60 s tickets. Events are filtered per caller                                                                                                                                                               |
| Connection states                 | Online, stale or offline, derived from heartbeats. Clients retry safe requests and the dashboard stream reconnects with a fresh ticket                                                                                         |

The automated tests are `packages/backend/test/auth.test.ts` and `tests/multi-founder.test.ts`.
They cover workspace isolation, spoofing, revocation, stream tickets, scoping, the Host
allowlist, rate limiting, and the full invite → share → register → message → ack → revoke flow
with isolated CLI processes.

**Residual risks (accepted for the pilot):**

- The dashboard keeps the developer credential in browser `localStorage`. Messages render as
  plain text, so an XSS path is unlikely, but this is weaker than an HttpOnly session cookie.
- Credentials do not expire. Revoke them on offboarding or device loss.
- The rate limiter is in memory, so it resets on restart.
- Unread-inbox counts on agent summaries are not project-filtered. This reveals only a number.
- Project slugs are globally unique, so creating a project can reveal that a slug exists in
  another workspace.

## Deploying the shared instance (requires a human decision)

The team chose Tailscale for the five-founder pilot: the full runbook is
[pilot-tailscale.md](pilot-tailscale.md). The options below are the original overview.

Nothing below has been run. Choosing a host, and any account or cost, is a founder decision.

1. **Host:** any always-on machine one founder controls (a spare Mac mini, a home server, or a
   small VM) with Node 22.13+.
2. **Transport options (pick one):**
   - **Tailscale (recommended: private network, nothing on the public internet).** Put the host
     and the founders' laptops on one tailnet, then run `tailscale serve` on the host to proxy
     HTTPS to `127.0.0.1:4317`. Check the current `tailscale serve --help` syntax, and check
     plan limits for five users. Sharing a single node across tailnets is an alternative.
   - **Caddy on a VM:** use automatic HTTPS and a firewall that allows only 443. This exposes
     the endpoint publicly. It is still protected by authentication, but the attack surface is
     larger. Add an IP allowlist if possible.
3. **On the host:**
   ```sh
   git clone … && cd agent-platform-ycs && corepack enable && pnpm install --frozen-lockfile
   pnpm --filter @ycs/backend admin init --workspace ycs --name "YCS" --owner <handle>
   # prints the owner credential ONCE
   YCS_AUTH=required YCS_PUBLIC_HOSTS=<host>.<tailnet>.ts.net pnpm --filter @ycs/backend start
   ```
   Keep `YCS_HOST` on loopback behind the proxy. Run it under launchd or systemd so it restarts.
4. **Each founder:** the owner runs `pnpm ycs invite`, sends the code privately, then shares
   projects. The founder runs:
   ```sh
   pnpm ycs login --server https://<host>/v1 --invite <code> --handle <h> --name "<Name>"
   pnpm ycs register --project <p> --provider claude-code --key claude-code:<h>:<worktree> --name "..."
   pnpm dashboard     # then Settings → Server: URL + a developer credential (ycs tokens create --label dashboard)
   ```
5. **Backups:** take a nightly online copy, e.g.
   `sqlite3 data/ycs.sqlite ".backup data/backup-$(date +%F).sqlite"`, then copy it off-host.
   Restoring means replacing the file while the server is stopped.
6. **Existing local history:** `admin init` adopts projects and developers from an existing
   single-machine database. Copy `data/ycs.sqlite` to the host before running it.

   **Known gap: adopted developers cannot sign in.** Only the `--owner` handle receives a
   credential. Every other existing developer becomes a workspace member with no credential, and
   no supported command issues one for an existing handle: accepting an invite with that handle
   is refused (`409 handle "<h>" is already taken`). Their agents and history stay in the
   database, and the adopted projects stay visible to the owner, but nobody can act as that
   identity. An invite accepted under a different handle creates a separate developer, and the
   adopted identity keeps its history and agent keys. A supported way to link an adopted identity
   is not built yet. Until it is, adopt an existing database only when its other developers do
   not need to sign in under their existing handles.

   The messaging-only founder pilot never adopts: it requires a fresh database
   ([pilot-messaging-only.md](pilot-messaging-only.md)).

## What "tested" means here

| Claim                                                               | Evidence                                                                                                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isolation, auth, revocation, tickets, scope                         | Automated tests with separate credentials against a real HTTP server                                                                                       |
| Two founders, separate machines                                     | **Simulated**: separate HOME directories (credential files) and session files, separate CLI processes, one server                                          |
| Dashboard on a shared server                                        | Real Chrome against an auth-required server, through the Settings connect flow (wrong token rejected; data limited to the workspace; ticketed stream live) |
| Geographic or network distribution, TLS proxy, real founder laptops | **Not yet tested.** Needs the deployment decision above                                                                                                    |
