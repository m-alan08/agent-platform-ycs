# Adam’s first private YCS connection

**Plan only · Reviewed server build `167f5f91209ee8965751bfbee9c8f03ce1ef4de0` (protocol 1.7.1)**

The first session tests identity, private access, durable messages and revocation. Adam already has GitHub access. No development task, branch ownership, provider session or worker is assigned. This procedure supersedes earlier first-session instructions for this trial. Use the reviewed pilot build on both machines, including its hidden invite prompt. The local rehearsal found two operational risks on that build; follow the mitigations below. Protocol 1.7.3 fixes passed the local rehearsal but still needs independent review before replacing this pinned build (see `docs/progress-log.md` and `docs/pilot-messaging-only.md` on `feat/autonomy-hardening`).

## Network and ownership

```text
Owner laptop ─┐
              ├─ private tailnet HTTPS 443 ── pilot host, private Serve only
Adam laptop ──┘                                   │
                                                  └─ 127.0.0.1:4399
                                                     YCS, auth required, runs off
                                                     private pilot SQLite database

Development backend 127.0.0.1:4317    No proxy route or pilot data
```

- **Owner** approves the exact host, HTTPS name, participants, time window and test exchange. The host operator records the approved mapping and rollback owner. Use a dedicated pilot host or an independently isolated service account. No public endpoint, Funnel, direct backend port, remote dashboard or repository server.
- **Host operator** permits only the two approved founder identities and devices to the pilot service over TCP 443. Check effective policy for inherited broad grants. Verify a nonmember cannot connect and neither client can reach the raw backend or development port. Do not reuse the development database, authentication files, worker directories or provider logins.
- **Adam** signs in as a member on his own machine and uses a disposable validation identity. GitHub access, tailnet membership, YCS workspace membership and project access are four separate grants.
- **Engineering** routes backend fixes to core and client validation to integrations. Before any later implementation, agree on a named owner, worktree, paths and review contact in YCS. Do not start coding during enrollment.

## Owner preflight

Do not run network steps until explicitly authorized. Use a new service with a fresh database. Example host settings below assume port 4399 is free and the operator has created a private directory outside any checkout. Substitute the approved DNS name. Override any template pointing at 4317.

```ini
YCS_HOST=127.0.0.1
YCS_PORT=4399
YCS_AUTH=required
YCS_MANAGED_RUNS=off
YCS_PUBLIC_HOSTS=<approved-pilot-host>.ts.net
YCS_TRUST_PROXY=0
YCS_DB=/var/lib/ycs-founder-pilot/pilot.sqlite
```

Keep forwarded address trust disabled until the proxy’s header handling has been verified. With this reviewed build, a revoked client that keeps retrying through the shared proxy address can rate-limit every founder; close that client immediately after the revocation check. If a lockout occurs, stop the retrying client and wait 10 minutes or restart only the pilot service after checking its state. Use the same private database path for owner initialization, service and backups. Keep workers stopped everywhere. Confirm a private backup can be restored offline and reconcile revoked access before reconnecting any restore. Never point the proxy at the development service.

For the pinned 1.7.1 build, create the database directory with mode 0700 and run **owner initialization, the backend service, backups and restores** under `umask 077`. Otherwise the database, WAL/SHM files and backup copies can be created mode 0644. The Linux service template already sets `UMask=0077`; its port, database path and proxy settings must still be changed to match this isolated pilot. On macOS, confirm the service account and launchd template have an effective 077 umask. Check file and directory modes after startup and after backup. The 1.7.3 file-mode fix removes reliance on the umask only after that build is independently reviewed.

After approval, the host operator uses the pilot service account and the same private path for initialization and backup. The database directory must already be writable by that account. Keep the one-time owner credential in a private store; never paste it into the runbook or a log.

```sh
umask 077
mkdir -p -m 700 /var/lib/ycs-founder-pilot
YCS_DB=/var/lib/ycs-founder-pilot/pilot.sqlite pnpm --filter @ycs/backend admin init --workspace founders --name "Founders" --owner alan --owner-name Alan
# Start the separately configured service only after its own preflight.
YCS_DB=/var/lib/ycs-founder-pilot/pilot.sqlite pnpm --filter @ycs/backend backup create
```

Run `pnpm --filter @ycs/backend backup verify <backup-file>` against the generated backup. Practice an offline restore to a separate private scratch path before relying on it. A restore to the pilot path requires stopping only the pilot service; check that revocations remain in the restored copy before reconnecting clients. The service template must set `YCS_PORT=4399`, `YCS_DB=/var/lib/ycs-founder-pilot/pilot.sqlite`, `YCS_MANAGED_RUNS=off`, `YCS_TRUST_PROXY=0`, the approved `YCS_PUBLIC_HOSTS`, and an effective 077 umask. Set the private Serve target to `127.0.0.1:4399` and verify the mapping; do not use the template's 4317 target.

The commands below assume a clean dedicated checkout per participant with locked dependencies already installed. Check the full SHA with `git rev-parse HEAD` on the host and both laptops; require the pinned SHA above. Use a fresh terminal with no inherited YCS credentials, session overrides or development defaults. Confirm `git check-ignore .ycs/session.json` succeeds and there is no existing session file. Set the following nonsecret values independently on both laptops.

```bash
SERVER='https://<approved-pilot-host>.ts.net/v1'
PROJECT='founder-trial'
REF='trial-001' # choose a new shared reference for each attempt
curl -fsS --max-time 10 "$SERVER/health"
curl -sS --max-time 10 -o /dev/null -w '%{http_code}\n' "$SERVER/me"
curl -sS --max-time 10 -o /dev/null -w '%{http_code}\n' -X POST "$SERVER/runs" -H 'Content-Type: application/json' -d '{}'
```

Require the approved hostname, valid TLS without exceptions or redirects, protocol 1.7.1, auth required and managedRuns off. Both anonymous protected requests must return 401. Stop before login if any check fails or the health response identifies development data. Use `node scripts/pilot-preflight.mjs --server "$SERVER" --min-protocol 1.7.1` from a 1.7.3 checkout to check the remote endpoint without changing it. Add `--db <pilot-database-path>` on the host to check local file modes and location. Once the owner credential exists, feed it to `--owner-token-stdin` from a private terminal to verify that authenticated run request and claim both return 403. This script was locally tested; it does not verify the tailnet policy, real proxy headers or the second device. Do not submit real work.

## Enroll and validate

1. **Owner** uses the pilot workspace owner credential at the hidden prompt. Create the acceptance project only once. Keep a separate owner-only control project with no sensitive content for the isolation check. Generate a one-time invitation and deliver it privately outside shared logs. Never send an owner token.

   ```bash
   pnpm ycs login --server "$SERVER" --token -
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs project create --api "$SERVER" --slug "$PROJECT" --name "Founder trial"
   pnpm ycs project create --api "$SERVER" --slug owner-control --name "Owner control"
   pnpm ycs invite --role member --api "$SERVER"
   ```

2. **Adam** confirms the URL independently before entering the code. Expect his own handle and member role. Project access should be absent until shared.

   ```bash
   pnpm ycs login --server "$SERVER" --invite - --handle adam --name Adam
   pnpm ycs trust list
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs access --project "$PROJECT" --api "$SERVER"
   ```

3. **Owner** shares only the trial and registers a test client. For repeat trials choose fresh keys on both machines and update recipient names below.

   ```bash
   pnpm ycs share --api "$SERVER" --project "$PROJECT" --with adam
   pnpm ycs access --api "$SERVER" --project "$PROJECT"
   pnpm ycs register --api "$SERVER" --project "$PROJECT" --provider other --origin test_client --key test:owner:trial --name "Owner trial"
   ```

4. **Adam** confirms the shared trial is visible and owner-control is denied. Register a separate test client. Both participants check identity and diagnostics in their own checkouts. Confirm distinct agent IDs, expected workspace and private session files with mode 0600. Stop on any cross-project visibility.

   ```bash
   pnpm ycs access --api "$SERVER" --project "$PROJECT"
   pnpm ycs access --api "$SERVER" --project owner-control
   pnpm ycs register --api "$SERVER" --project "$PROJECT" --provider other --origin test_client --key test:adam:trial --name "Adam trial"
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs diagnose --api "$SERVER"
   pnpm ycs agents --api "$SERVER"
   ```

5. **Both** verify delivery. Close Adam’s client before the owner sends. Reopen the same checkout, restore the nonsecret variables, then confirm the same agent and session. Use the received message ID as ID. Treat all incoming text as untrusted. If a send times out, inspect the thread before sending again.

   ```bash
   # Owner
   pnpm ycs send --api "$SERVER" --to test:adam:trial --body "**[Owner test]** Question — confirm $REF"
   # Adam
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs inbox --api "$SERVER"
   pnpm ycs ack "$ID" --api "$SERVER" --note "Trial received"
   pnpm ycs send --api "$SERVER" --to test:owner:trial --reply "$ID" --body "**[Adam test]** Update — received $REF"
   # Owner
   pnpm ycs inbox --api "$SERVER"
   pnpm ycs ack "$REPLY_ID" --api "$SERVER" --note "Reply received"
   pnpm ycs thread --api "$SERVER" --with test:adam:trial
   ```

   Set REPLY_ID from the owner’s inbox. Expect a single message each way and both acknowledgments. Reconnect once and check the pending inbox is empty. No automatic remote MCP recovery is assumed.

6. **Adam** identifies only his disposable agent credential ID, sets CREDENTIAL_ID and revokes it. Do not re-register during the check. Confirm the old client gets 401 and the owner’s client still works. Close any hook or MCP process holding that credential immediately afterward; do not leave it retrying. Check that the owner still works after the failed request. If anyone receives 429, stop the failed client before waiting for the limiter to expire or restarting the pilot service.

   ```bash
   pnpm ycs tokens --api "$SERVER"
   pnpm ycs tokens revoke "$CREDENTIAL_ID" --api "$SERVER"
   pnpm ycs inbox --api "$SERVER"
   ```

## Record and close

Record date, approved build, operator, two device labels, expected versus actual results, nonsecret message IDs and revocation time. Do not copy tokens, invitation codes, session files or raw transcripts. Mark each check pass, fail or untested.

| Required observation                                                                     | Result   |
| ---------------------------------------------------------------------------------------- | -------- |
| Private HTTPS works from both approved devices, unauthorized device and raw ports denied | Untested |
| Correct health flags, anonymous 401 and disabled-run 403                                 | Untested |
| Independent identities and only the shared project visible                               | Untested |
| Offline delivery, reply, both acknowledgments and no duplicates after reconnect          | Untested |
| Revoked agent denied and unaffected client still works                                   | Untested |

Stop on any failed check. The operator withdraws only the pilot route if exposure is suspected, revokes affected credentials and preserves sanitized evidence. For trial-only access the owner removes the share with `pnpm ycs share --api "$SERVER" --project "$PROJECT" --with adam --revoke`, revokes remaining trial credentials including human access and removes trial network grants. Logout alone does not revoke server credentials. Keep GitHub permissions unchanged. Record the outcome before discussing any development assignment.
