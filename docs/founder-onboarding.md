# Adam’s second-machine onboarding

> Overtaken: a server runs on Railway ([hosting.md](hosting.md)) and people join through the app
> ([app.md](app.md)). Kept for messaging without the app.

**Status — local simulation only.** No remote host has been authorized or validated.
Use [the deployment design](pilot-tailscale.md) for host configuration. This checklist
covers messaging and MCP identity. Leave managed execution disabled during onboarding.
For the first isolated messaging trial, follow [Adam's pilot runbook](adam-private-pilot.md):
it uses a separate port and database, and records the reviewed build's file-mode and
revoked-client mitigations. The 4317 references below describe the general deployment design.

## Reproduce locally before rollout

From a checkout with the locked dependencies installed, use Node 22.13+ and the pnpm version in package.json.

```sh
pnpm exec vitest run packages/mcp/test/founder.test.ts tests/multi-founder.test.ts
```

The first suite routes an invented HTTPS destination exclusively to a temporary
authenticated loopback server. It checks local trust, invite replay, three concurrent
agents, project boundaries, persisted messages, retry deduplication, session identity
and revocation across a server restart. The second uses separate CLI homes and worktrees.
Neither proves TLS, network policy, device identity, proxy behavior or live stream recovery.

## Owner preflight after explicit endpoint approval

- [ ] Record the approved build, exact HTTPS URL ending in /v1, workspace, shared project and named owner. Confirm Adam independently knows the hostname before login. Use a separate project for acceptance tests.
- [ ] Verify the effective tailnet policy permits founder devices to reach only the intended host on HTTPS. Check overlapping grants and group membership. Confirm a nonmember cannot connect, Funnel is off, and port 4317 is unreachable from another machine.
- [ ] Verify private Serve terminates valid TLS and forwards to 127.0.0.1:4317. Require YCS_AUTH=required, restrict YCS_PUBLIC_HOSTS to the approved hostname, and verify the proxy controls forwarded addresses before enabling proxy trust. Check anonymous /v1/me returns 401. Public health alone does not prove authentication.
- [ ] Use a persistent private database path outside the checkout. Verify an isolated restore and reconcile revoked credentials before reconnecting restored data.
- [ ] Use the same reviewed client build on both machines. Give each concurrent agent its own clean worktree, key and session file. Never copy credentials or .ycs between machines. Check for stale YCS environment overrides and ensure .ycs/session.json is ignored by Git.

## Enroll one founder

Run each command from the appropriate local checkout. Set SERVER to the approved
URL and PROJECT to the acceptance project on both machines. The following are
templates for a future authorized session. Keep invite codes out of logs, shell
history and chat: pass `-` for `--invite` or `--token` and type it at the hidden prompt.
Use a private terminal on a trusted device.

1. Owner verifies the destination and creates a one-use member invitation. Deliver it privately.

   ```sh
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs invite --role member --api "$SERVER"
   ```

2. Adam signs in with his own invite. `--invite -` asks for the code at a hidden prompt, so it
   never appears in the process list or shell history. If the login fails, the server is not added
   to the trust list.

   ```sh
   pnpm ycs login --server "$SERVER" --invite - --handle adam --name Adam
   pnpm ycs trust list
   pnpm ycs whoami --api "$SERVER"
   ```

   Confirm the exact server, member role and Adam’s identity. Stop on an unexpected
   destination or TLS error. On the reviewed build, failed login rolls back any trust entry
   it added; inspect the trust list if login fails.

3. Owner grants just the intended project and checks membership.

   ```sh
   pnpm ycs share --project "$PROJECT" --with adam --api "$SERVER"
   pnpm ycs access --project "$PROJECT" --api "$SERVER"
   ```

4. Adam registers a disposable validation client. Keep its identity separate from live providers.

   ```sh
   pnpm ycs register --api "$SERVER" --project "$PROJECT" --dev adam --provider other --key test:adam:laptop --name "Adam validation" --origin test_client
   pnpm ycs whoami --api "$SERVER"
   pnpm ycs diagnose --api "$SERVER"
   git check-ignore .ycs/session.json
   ```

   Check file mode 0600 without printing contents. Verify agent identity, project and
   stream ticket checks. Confirm another private project is inaccessible.

## Acceptance and recovery

- [ ] With explicit approval for a test exchange, have the owner send a unique non-sensitive message to test:adam:laptop while Adam’s client is closed. Adam runs `pnpm ycs inbox --api "$SERVER"`, checks the ID, then runs `pnpm ycs ack "$ID" --api "$SERVER"`. Owner verifies acknowledgment. Repeat in reverse.
- [ ] Disconnect and reconnect the client. Verify the same agent, a fresh dashboard stream ticket, refetched state and no duplicate mail. Exercise a service restart only in an approved test environment.
- [ ] Revoke the disposable agent using `pnpm ycs tokens revoke "$CREDENTIAL_ID" --api "$SERVER"`. Expect 401 on the next authenticated request and stream closure within the documented 15 seconds. Verify another agent still works. Avoid automatic re-registration during this check.
- [ ] For a real provider, register separately with its actual provider, unique key and live origin. Set project-scoped YCS_API_URL to the exact trusted URL and YCS_WORKTREE to that agent’s absolute checkout. Supply only the agent credential via its private local session file.
- [ ] After an MCP restart, explicitly call ycs_register with the same agent, developer, project and actual active providerSessionRef. Verify the returned agent and session IDs. A new provider session needs its own reference. Stop on mismatch, 401 or missing access. A human must handle reauthorization.
- [ ] Record build, time, nonsecret IDs, pass/fail and remaining gaps. On departure revoke every agent and human credential, remove project access and tailnet membership, and verify existing connections close. Logout alone leaves server credentials valid.

## MCP limitation and proposed change

Commit 600bc23 only persists and automatically verifies sessions on loopback.
A trusted remote URL permits explicit registration but does not enable automatic
recovery. The shared backend can resume an active provider reference without issuing
another credential. That differs from restoring MCP process state.

Before enabling remote recovery, require explicit approval for the exact destination,
verify trust on each reconnect, reject redirects, require a private endpoint-bound
agent session, and validate the server identity, agent, provider, project and active
session against authoritative responses. Fail closed on revocation or mismatch.
Retry transient outages with bounded backoff and never fall back to human credentials.

## Recovery playbook

`pnpm ycs diagnose --api "$SERVER"` is the first step for every problem below. It checks the
URL, transport, trust, DNS, reachability, TLS, clock, protocol, auth mode, both credentials,
the live stream, the session file's mode, whether it is git-ignored, and whether it belongs to
this server. Each failed step prints a hint.

| Symptom                                          | Likely cause                                  | Recovery                                                                                                                           |
| ------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `dns` fails on `*.ts.net`                        | Tailscale off, logged out, or MagicDNS off    | Start Tailscale and log in; check MagicDNS. Never switch to the host's IP (TLS is bound to the name).                              |
| `reachable` times out                            | Host offline, or tailnet policy blocks Adam   | Owner checks the host and the tailnet grant for Adam's device.                                                                     |
| `TLS` error                                      | Wrong name, or HTTPS certificates disabled    | Use the exact `https://<machine>.<tailnet>.ts.net/v1` URL. Stop if the name is unexpected.                                         |
| `not trusted`                                    | First use on this machine                     | `pnpm ycs trust add "$SERVER"` only after confirming the URL with the owner by another channel.                                    |
| Human credential `401`                           | Revoked or expired                            | Owner issues a new invite; `pnpm ycs logout --api "$SERVER"`, then log in again with `--invite -`.                                 |
| Agent credential `401`                           | Agent credential revoked                      | Re-register that agent (`ycs register …`); it gets a new credential. Do not copy session files between worktrees or machines.      |
| `session server` warning                         | Worktree registered on another server         | Register the agent on this server, or point `YCS_API_URL` back at the one the session belongs to.                                  |
| `session file in git` fails                      | `.ycs/` not ignored                           | Add `.ycs/` to `.gitignore` before committing. If it was ever committed or pushed, have the owner revoke that credential first.    |
| Messages seem missing after a restart            | Client offline while they were sent           | Nothing is lost: `pnpm ycs inbox`. Delivery is pull-based; agents are never woken.                                                 |
| MCP tools lose identity after a restart (remote) | Automatic recovery is loopback-only (600bc23) | Call `ycs_register` again with the same agent, developer, project and the active `providerSessionRef`; verify the returned IDs.    |
| Lost laptop or departure                         | Credentials on an untrusted device            | Owner: `ycs tokens revoke <id>` for every human and agent credential of that person, remove project access and tailnet membership. |
