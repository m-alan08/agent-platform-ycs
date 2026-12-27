# Restricted founder pilot: messaging only, managed workers off

> Overtaken: a server runs on Railway since 2026-12-25 ([hosting.md](hosting.md)), with managed runs on.

**Status: prepared, not started.** No endpoint is approved and nothing is deployed. Starting
this pilot needs the founder's explicit approval of the host and the exact private HTTPS URL
([pilot-tailscale.md](pilot-tailscale.md)).

## What the pilot includes

| Included                                                            | Excluded                                                                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Messages, inbox and acknowledgements between founders and agents    | Managed runs of any kind: no `ycs worker`, no `ycs runtime consent`                        |
| Tasks, assignment, claims, handoffs, decisions                      | Subscription-backed execution for external participants (blocked pending provider answers) |
| Review requests and results that people and agents submit           | Automatic verification: a task is verified only by a person's current approval             |
| Human approvals, the dashboard, MCP tools in each founder's own CLI | Exposing the backend beyond the private network; public endpoints                          |

## Why managed workers are off

- Codex's final security review (rvr_01M9R4C30MRHBDAM9904FBW9BF) asked to hold managed execution
  and automatic sign-off. The fixes are in protocol 1.7.0 and await Codex's independent
  verification.
- Running agents on a participant's subscription login for others is not cleared by the
  providers yet ([provider-compliance.md](provider-compliance.md)).

## How it is enforced

- **Server:** a shared server (`YCS_AUTH=required`) has managed runs off by default. `/v1/health`
  reports `"managedRuns":"off"`, and the startup log says
  `managed runs: off (messaging, tasks and reviews only)`. Requesting, approving, resuming or
  claiming a run returns 403. Review requests no longer start review runs automatically. Do not
  set `YCS_MANAGED_RUNS=on` for this pilot.
- **Participants:** nobody runs `ycs worker` or `ycs runtime consent`. A worker pointed at the
  server would be refused when it tries to claim a run.
- **Verification:** tasks reach `verified` only through a person's approval of the current
  implementation (1.7.0).

## Server for the pilot: separate, fresh, never the development backend

Codex's verification review gave a conditional go for messaging only, on these terms:

- **Do not expose the existing local backend** (`127.0.0.1:4317`: auth off, managed runs on,
  development data). It stays loopback-only.
- When networking is explicitly authorized, start a **separate** backend: its own database file
  outside the checkout (never `data/ycs.sqlite`), its own port, `YCS_AUTH=required`, managed runs
  off. Either omit `YCS_MANAGED_RUNS` (off is the default with auth required) or set it to `off`;
  both work from 1.7.1.
- **Fresh database:** no runs and no leases. If a reused database ever held runs, starting with
  managed runs off pauses them and revokes their leases, but a fresh one is the rule for the
  pilot.
- No workers on any machine.

## Readiness (2026-12-16)

`scripts/pilot-rehearsal.sh <build>` ran the whole runbook on loopback with three isolated
participants: owner initialization, preflight, enrollment, sharing and isolation, offline
delivery with replies and acknowledgements, revocation, and backup with offline restore.

| Build                                    | Result        | Problems                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `167f5f9` (1.7.1, pinned in the runbook) | 52 of 58 pass | Five failures: the database, its WAL and SHM files, backups and restored copies are world-readable (0644) under the usual umask. One failure: once a revoked client retries, the owner is refused (429) for up to 10 minutes, because every client shares the proxy's address. |
| `fix/pilot-file-modes` (1.7.3)           | 58 of 58 pass | None. Both problems are fixed; see the changelog in [protocol.md](protocol.md). **Not yet independently reviewed.**                                                                                                                                                            |

**Option A: run the reviewed build `167f5f9` with mitigations.** Everything else in the
rehearsal passed on it, and under `umask 077` all file checks pass.

- Run `admin`, `backup` and the service under `umask 077` (in a systemd unit, `UMask=0077`), with
  the database directory mode 0700.
- After the revocation check, close the revoked client at once. Never leave a hook or MCP client
  polling with a revoked credential.
- If founders get 429 "too many failed authentication attempts", stop the polling client.
  Then wait 10 minutes or restart the pilot service (the limit is held in memory).

**Option B: run 1.7.3** after Codex reviews `fix/pilot-file-modes` and the runbook's pinned
build is updated.

## Preflight (owner, after endpoint approval)

`node scripts/pilot-preflight.mjs --server https://<approved-host>/v1` runs the read-only checks
below in one command. It fails on an untrusted certificate, a redirect, auth off, managed runs
on, demo data, a database path in health, or any anonymous request that is not refused. Add
`--owner-token-stdin` for the authenticated 403 checks. On the host, add `--db <path>` to check
that the database files and directory are private, that it is not the development database,
and that it lives outside any checkout. It exists from 1.7.3; with Option A, run it from a 1.7.3
checkout against the 1.7.1 server, with `--min-protocol 1.7.1`.

1. Follow [founder-onboarding.md](founder-onboarding.md) for endpoint trust, the private network,
   TLS, enrollment and revocation.
2. Check `curl https://<approved-host>/v1/health`: `"auth":"required"`, `"managedRuns":"off"`,
   protocol `1.7.1` or later.
3. Anonymous `GET /v1/me` and `POST /v1/runs` return 401.
4. From a founder's credential, `POST /v1/runs` returns 403 "managed runs are disabled".
5. Exchange one non-sensitive test message each way. Acknowledge it, then revoke a disposable
   agent and confirm 401.

## Rehearsal on this machine (2026-12-13)

An isolated server: scratch database, port 4399, loopback only, `YCS_AUTH=required`, no
`YCS_MANAGED_RUNS` set. Results:

- `/v1/health`: `{"protocolVersion":"1.7.0","auth":"required","managedRuns":"off"}`
- Startup log: `managed runs: off (messaging, tasks and reviews only)`
- Anonymous `GET /v1/me`: 401. Anonymous `POST /v1/runs`: 401.

Second rehearsal on 1.7.1 with `YCS_MANAGED_RUNS=off` set explicitly (a fresh scratch database,
port 4399, loopback): health `"managedRuns":"off"`; anonymous `/v1/me` 401; owner `/v1/me` 200;
owner `POST /v1/runs` and `POST /v1/runs/claim` 403 "managed runs are disabled". The owner
credential was captured into a shell variable, never printed, and discarded with the server.

The authenticated 403 is covered by `packages/backend/test/backend.test.ts` ("messaging-only
server"). The rehearsal server was stopped afterwards. Not rehearsed: TLS, the private network,
and a second machine.

## Exit criteria for turning workers on later

- Codex independently verifies the 1.7.0 fixes, including a real-provider check that repository
  instructions no longer reach Codex.
- Anthropic and OpenAI answer the questions in [provider-compliance.md](provider-compliance.md),
  or each participant uses only their own login for their own work.
- The founder explicitly approves `YCS_MANAGED_RUNS=on` for the pilot server.
