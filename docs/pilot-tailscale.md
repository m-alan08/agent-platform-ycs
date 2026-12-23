# Five-founder pilot on a private Tailscale network

Status: **prepared, not deployed.** Nothing here has been run against a real tailnet. Installing
Tailscale, choosing the host, inviting users to the tailnet and any plan/cost decisions need a
founder's approval. Commands marked _(verify)_ depend on the installed Tailscale version: check
`tailscale serve --help` before running them.

For Adam's first **messaging-only** trial, use [the isolated pilot runbook](adam-private-pilot.md).
The generic 4317 service and proxy examples below are not the trial configuration: that runbook
uses a fresh database on port 4399, `YCS_MANAGED_RUNS=off`, `YCS_TRUST_PROXY=0`, and a private
Serve target. The reviewed 1.7.1 build also requires a 077 umask for initialization, service,
backup and restore; see its rehearsal findings there.

## Architecture

```
founder laptop ──(WireGuard, tailnet only)──▶ YCS host
  ycs CLI, collector hooks, MCP                 tailscale serve: https://<machine>.<tailnet>.ts.net
  dashboard (local Next.js)                       └─▶ http://127.0.0.1:4317  (YCS_AUTH=required)
                                                        SQLite file, nightly backup
```

- The backend never binds beyond loopback. Tailscale terminates TLS with a certificate for the
  machine's `ts.net` name and forwards to loopback.
- **Funnel stays off.** Funnel would publish the endpoint on the internet. `tailscale funnel status`
  must show nothing.
- Two independent layers: tailnet membership and policy decide who can reach the host; YCS
  credentials decide who can do what inside the workspace and projects.

## 1. Host requirements

- An always-on machine a founder controls (a spare Mac mini or a small Linux box). 1 CPU and
  1 GB RAM are ample. Measured: 2,050 authenticated sends/s on a laptop; the pilot needs under
  10 writes/s (see [pilot.md](pilot.md)).
- Node 22.13+ with corepack; git; about 1 GB of disk for the repository, dependencies and backups.
- Tailscale installed and logged in to the team tailnet _(needs approval)_.
- Automatic time sync on (staleness and ordering use timestamps).

## 2. Private network configuration (tailnet admin)

1. Enable **MagicDNS** and **HTTPS certificates** for the tailnet (admin console → DNS).
2. Tag the host (e.g. `tag:ycs`) and restrict access to the founders. Example tailnet policy
   _(adapt in the admin console's policy editor; not applied anywhere yet)_:

   ```jsonc
   {
     "groups": { "group:founders": ["alan@example.com", "…"] },
     "tagOwners": { "tag:ycs": ["autogroup:admin"] },
     "acls": [
       // Founders may reach the YCS host over HTTPS only.
       { "action": "accept", "src": ["group:founders"], "dst": ["tag:ycs:443"] },
       // Keep whatever other rules the team already needs.
     ],
   }
   ```

3. Do not share the node publicly and do not enable Funnel for it.

## 3. Backend and HTTPS endpoint (on the host)

```sh
git clone <repo> /opt/agent-platform-ycs && cd /opt/agent-platform-ycs   # or ~/agent-platform-ycs on macOS
corepack enable && pnpm install --frozen-lockfile
# Create the workspace and the owner; prints the owner credential ONCE (password manager).
YCS_DB=/var/lib/ycs/ycs.sqlite pnpm --filter @ycs/backend admin init --workspace ycs --name "YCS" --owner <handle>
```

Install the service from `deploy/systemd/ycs-backend.service.example` (Linux) or
`deploy/launchd/dev.ycs.backend.plist.example` (macOS). Key settings:

| Variable           | Value                             | Why                                                                     |
| ------------------ | --------------------------------- | ----------------------------------------------------------------------- |
| `YCS_AUTH`         | `required`                        | Every route except `/health` and `/auth/accept` needs a credential      |
| `YCS_HOST`         | `127.0.0.1`                       | Only the local proxy can connect                                        |
| `YCS_PUBLIC_HOSTS` | `<machine>.<tailnet>.ts.net`      | Host allowlist; anything else gets 403                                  |
| `YCS_TRUST_PROXY`  | `0` until verified                | Ignore forwarded addresses until the proxy's header behavior is checked |
| `YCS_DB`           | an absolute path outside the repo | Survives redeploys; backups go to `<dir>/backups/`                      |

Then expose it on the tailnet only _(verify)_:

```sh
tailscale serve --bg 4317          # https://<machine>.<tailnet>.ts.net/ → http://127.0.0.1:4317
tailscale serve status             # shows the mapping
tailscale funnel status            # must show nothing
```

The founders' server URL is `https://<machine>.<tailnet>.ts.net/v1`.

Note on `YCS_TRUST_PROXY`: leave it at `0` for the first messaging trial. If the proxy does not
send `X-Forwarded-For`, failed-login limiting has one shared bucket for everyone behind it;
on the reviewed 1.7.1 build, a revoked client retrying can temporarily block valid clients.
Close that client after the revocation check. Enable forwarded-address trust only after verifying
the proxy controls the header and the per-device behavior on the approved network.

## 4. Founder onboarding (authenticated)

Owner, per founder: `pnpm ycs invite` (one-time code, 72 h by default); send it over a private channel.

Founder, once per machine:

```sh
pnpm ycs login --server https://<machine>.<tailnet>.ts.net/v1 --invite - --handle <you> --name "<Name>"
pnpm ycs diagnose          # every line should be ✓
```

On the reviewed 1.7.1 build, `--invite -` reads the code at a hidden prompt, keeping it out of
the process list and shell history. Confirm the exact endpoint before entering it.

`login` records the server as **trusted** on this machine (`~/.config/ycs/trusted-servers.json`, URLs
only). Agents, hooks and MCP servers send credentials only to loopback or to a trusted server; no
environment variable or project file can add one. `pnpm ycs trust list|add|remove` manages it.

Projects are invisible until shared: `pnpm ycs share --project <slug> --with <handle>`.

## 5. Per-agent revocable credentials

- `pnpm ycs register …` in a worktree (with the developer login) issues that agent its own credential,
  scoped to the project and stored in `<worktree>/.ycs/session.json` (mode 0600, gitignored).
- The collector hooks and the MCP server accept **agent** credentials only (`ycs_a_…`), never the
  developer credential, so an agent can never act as its human (for example, record a human approval).
- `pnpm ycs tokens` lists your credentials with last use; `pnpm ycs tokens revoke <id>` takes effect on the
  next request and closes live streams within 15 s. Owners can revoke any credential in the workspace;
  on the host, `admin credentials` / `admin revoke <id>` work without the network.
- Offboarding: revoke the founder's credentials (`admin revoke`), remove them from the tailnet group.

## 6. Workspace and project isolation

One workspace per database. Inside it, each project is visible only to members it was shared with;
agent credentials are additionally scoped to their project. Every list and lookup is filtered; ids
from other projects return 404. See the security table in [pilot.md](pilot.md).

## 7. Backup and restore

```sh
pnpm --filter @ycs/backend backup create                 # online snapshot (VACUUM INTO), integrity-checked
pnpm --filter @ycs/backend backup verify /abs/path.sqlite  # exits 1 if this build cannot use it
# Restore: stop the service first (restore refuses while the backend holds the database lock).
pnpm --filter @ycs/backend backup restore /abs/path.sqlite   # keeps the previous file as .pre-restore-<time>
```

`verify` reports `ok` and a list of `problems`. A file is refused, by `verify` and by `restore`,
when it fails SQLite's integrity check, is not a YCS database, lacks tables its schema version
should have, or comes from a newer build (an older schema is fine: the server migrates it on
start). The server itself refuses to open a database newer than its build.

`restore` holds the backend's own lock (the service must be stopped, and cannot start until the
restore ends). It rebuilds the backup next to the database with `VACUUM INTO`, so rows that exist
only in the backup's `-wal` are included, and checks the copy against the backup's row counts.
It then moves the database **and all its side files** (`-wal`, `-shm`, `-journal`, also when the
main file is missing) aside as `.pre-restore-<time>*`, moves the copy in and checks it again. A
failure rolls back. A crash leaves `<db>.restore-intent`; until it is resolved the server, the admin
commands and further restores refuse to open the database:

```sh
pnpm --filter @ycs/backend backup recover    # puts the previous database back; sets anything else aside as .interrupted-<time>
```

`recover` identifies every file by its inode and creation time, recorded before anything moved. It refuses, moving
nothing, when any original is missing, when a kept or temporary file was replaced, or when a file
beside the database belongs to neither the original nor the rebuilt copy (it never pairs files of
different databases); resolve that by hand. Run it with the same `YCS_DB` spelling the restore
used. Nothing is ever deleted, except the restore's own rebuilt copy.

Limitations: a restored database is a rebuilt copy, not byte-identical to the backup. Reading a
backup that has a `-wal` can create or update its `-shm` beside it; in a read-only directory a
backup with a `-wal` but no `-shm` is refused (copy it with its side files somewhere writable). A
restore needs free space for one more copy of the database. Builds before this change ignore
`.restore-intent`. Undo a restore with `backup restore <the .pre-restore-<time> file>`.

Schedule nightly backups (`deploy/systemd/ycs-backup.*.example`, or a launchd job running the same
command) and copy `backups/` off the host. Test a restore into a scratch path before relying on it:
`YCS_ISOLATED=1 YCS_DB=/tmp/restore-test.sqlite … backup restore <file>`.

## 8. Connection diagnostics

`pnpm ycs diagnose` checks, in order: which server URL is used and why, transport, trusted-server
status, DNS (MagicDNS), HTTPS reachability, protocol compatibility, auth mode, clock skew, developer and
agent credentials, the live-update stream, and session-file permissions. Each failure prints a hint,
for example:

| Symptom                           | Likely cause                                                         |
| --------------------------------- | -------------------------------------------------------------------- |
| `dns ✗ ENOTFOUND`                 | Tailscale not running/logged in on the laptop, or MagicDNS off       |
| `reachable ✗ … TLS`               | Using an IP instead of the `ts.net` name, or HTTPS certificates off  |
| `reachable ✗ → 502`               | `tailscale serve` is up but the backend is not running               |
| `reachable ✗ → 403`               | The host name is missing from `YCS_PUBLIC_HOSTS`                     |
| `reachable ✗ timeout`             | Host offline, or the tailnet policy does not allow this device       |
| `agent credential ✗ unauthorized` | Revoked, or registered against another server: `ycs register` again  |
| `trusted server ✗`                | Not logged in to this server on this machine: `ycs login --server …` |

## 9. Reconnection behaviour (measured in tests, not on a tailnet)

- CLI, collector and MCP retry reads and de-duplicated message sends after network errors and
  proxy 502/503/504 (2 retries by default, 0.3 s then 0.9 s). A send whose response is lost is not
  duplicated (`clientMessageId`). Other writes are not retried automatically.
- Hooks never block the agent: on any failure they print one line to stderr and the next hook event
  tries again. Nothing polls.
- The dashboard's live stream reconnects with a fresh single-use ticket (2.5–5 s backoff).
- Agent presence: `online` within 90 s of a heartbeat, `stale` up to 10 min, then `offline`.
  Messages to offline agents stay queued and are delivered when the agent next checks its inbox.
- A backend restart loses nothing: SQLite (WAL) is durable, and the client retries span a quick
  restart.

## 10. What remains to verify on the real tailnet

1. `tailscale serve` command syntax and the forwarded `Host` and `X-Forwarded-For` headers.
2. Certificate issuance for the `ts.net` name.
3. End-to-end `ycs diagnose` from each founder's laptop, then the two-founder flow from
   `tests/multi-founder.test.ts` by hand across two real machines.
4. Dashboard (Settings → Server) against the `ts.net` URL from a second laptop.
