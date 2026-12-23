# Progress log: autonomy hardening (Codex paused)

> Continued in [stabilization.md](stabilization.md) (2026-12-23): integration branch, current
> results, blockers and the merge plan. The log below is history.

Branch `feat/autonomy-hardening`, based on `feat/autonomy` at `2732c82`. `feat/autonomy` itself
is unchanged, so the versions under Codex review keep their exact commits.

**Review status:** everything below was **self-reviewed by Claude only**. None of it has been
independently reviewed. Codex was not invoked, messaged or asked for a review: its credits are
reserved.

## State found (2026-12-16)

| Item                                                        | Actual state                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`                                                      | `48d4414`. Nothing from the pilot or autonomy work is merged.                                                                                                                                                                                |
| `feat/pilot`                                                | `0ed251e` (1.7.2). Codex: GO for internal founder-owned managed execution.                                                                                                                                                                   |
| `feat/autonomy`                                             | `2732c82` (1.9.1), pushed.                                                                                                                                                                                                                   |
| 1.8.1 re-review `rvw_01M9S5KXB6N8MTHJ4PKVXXTG8Z`            | **Answered `request_changes`** (received 2026-12-14, not seen before this session). The server accepted internally inconsistent evidence: 500 listed paths, a total of 1, a check of 1. Fixed below in `0786b4c`; **needs re-verification**. |
| 1.9.0 review `rvw_01M9S691NYDW8QVGBMEFD03FZQ`               | No answer yet.                                                                                                                                                                                                                               |
| Plan-schema compatibility with `codex exec --output-schema` | Unverified.                                                                                                                                                                                                                                  |
| Provider-compliance verification                            | Not done; a separate release gate.                                                                                                                                                                                                           |

## Changes

| Commit    | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Tests                                                                                                                                                                                                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0786b4c` | **Security fix for Codex's 1.8.1 finding.** `POST /runs/:id/complete` refuses a successful repository implement run whose evidence contradicts itself or the run's own scope and protected paths (`services/evidence.ts`); the run fails with `bad_output`, no retry. The autonomy loop applies the same check. An implement run in the loop that fails for good now tells the owner instead of stalling silently. `docs/autonomy.md` claimed protected-path defaults (protocol, auth, sandbox code) that the code does not have; it is corrected. | `tests/evidence.test.ts`: 8 genuine shapes accepted, 18 forgeries refused, scope-rule parity with the worker. `tests/autonomy.test.ts`: Codex's exact probe, a commit outside the run's scope, failure escalation, and planted configuration reported for its real reason. Three mutations: each caught. |
| `77cf8d8` | **Reliability bug.** An owner approving after the objective's duration limit blocked it instead of completing it. The limit now bounds only the agents' phases (`planning`, `running`). Overdue objectives used to stop only when a worker claimed or heartbeated; now one backend timer, set for the earliest deadline and re-armed at startup, stops them, cancels their open runs and tells the owner. A failing check backs off one minute.                                                                                                    | `tests/objectives.test.ts`: approval after the deadline completes; overdue `planning` and `running` objectives stop with no worker; an objective that went overdue while the backend was down stops after restart. Two mutations: each caught.                                                           |
| `9feea7f` | **Observability.** `stalledRuns` (client only; no protocol or server change) explains why open runs aren't moving: unclaimed (no worker running), lapsed lease, a pause only a person can lift, a timed pause, or a retry backoff. Each case says what would unblock it. Shown by `ycs objective show` and the acceptance harness.                                                                                                                                                                                                                 | `tests/stalls.test.ts` (7 tests); one integration test on real server runs; a CLI smoke test on a disposable backend.                                                                                                                                                                                    |

After each change: the full check passed (format, lint, typecheck and vitest: 242, then 245,
then 253 tests), and the acceptance rehearsal passed `main`, `escalate` and `cancel` (scripted
providers, no model called).

## Pilot readiness (messaging-only founder pilot)

Branch `fix/pilot-file-modes`, from `feat/pilot` (1.7.2, which Codex cleared), merged into this
branch as `95fd3e0`.

| Commit               | Change                                                                                                                                                                                                                                                         | Evidence                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `23eb40f`            | **Security (1.7.3).** The database, its WAL and SHM files, backups and restored copies were world-readable (0644) under the usual umask. They are now 0600 whatever the umask; existing files are tightened on open, and restores go through an atomic rename. | 3 tests in `backup.test.ts`; mutation caught.                                                                                    |
| `c8dc5d8`            | **Availability (1.7.3).** Behind the pilot's proxy every client shares one address, so a revoked client retrying locked every founder out (429) for up to 10 minutes. Valid credentials are now served at a blocked address.                                   | `auth.test.ts` regression test, failing before the fix.                                                                          |
| `e6e8f4c`, `1865012` | `scripts/pilot-preflight.mjs`: the runbook's preflight as one read-only command. It prints no secret.                                                                                                                                                          | Passes a pilot-shaped server (22 checks). Fails a development-shaped one (7 failures), plain http, and an untrusted certificate. |
| `ab5b0f1`            | `scripts/pilot-rehearsal.sh <build>`: the whole runbook on loopback with three isolated participants.                                                                                                                                                          | Pinned `167f5f9`: 52 of 58 pass (the 6 problems above). This line: 58 of 58.                                                     |
| `739300c`            | `docs/pilot-messaging-only.md`: readiness, and two options. Option A runs the reviewed `167f5f9` under `umask 077` and closes revoked clients at once (a service restart clears a lockout). Option B runs 1.7.3 after review.                                  | Option A verified: preflight passes on `167f5f9` under `umask 077`; the lockout reproduces and a restart clears it.              |

Still not rehearsed (needs approved networking): TLS through Tailscale Serve, tailnet access
rules, the public-host header through the real proxy, and a second physical machine. The
integrations runbook (Codex's file) still pins `167f5f9` and lacks the `umask` and
revoked-client steps. It needs updating when Codex resumes.

## Decisions

- Work went on a new branch, so the commits under review on `feat/autonomy` stay fixed.
- No protocol schema change. The version moves to 1.9.2 for the server behaviour change; the
  changelog is in `docs/protocol.md`. **This still needs announcing to Codex** when its
  involvement resumes.
- The server keeps its own copy of the worker's scope rule rather than moving `inScope` into
  `@ycs/protocol`. A parity test keeps the two in step.
- Failed-run escalation applies to the same runs the loop continues on success: any implement
  run of the policy's implementer in the policy's repository.
- The deadline uses one timer, never a polling loop.
- Not built: `ycs up` (single-command worker supervision), to avoid widening the surface before
  the acceptance run.

## Unresolved risks

1. **Self-consistent forged evidence.** The server never sees the repository, so a compromised
   worker holding a lease can still report a consistent lie. The mitigation is the person
   approving the exact reviewed commit. Server-side diff verification would need repository
   access on the server.
2. **Protected-path defaults are generic.** When dogfooding on YCS itself, the owner must add
   `packages/protocol/`, auth, credential and sandbox paths with `--protect`, or narrow the
   scope.
3. **Claude's Read tool and the worktree.** It may be able to read files outside the run's
   worktree; noted earlier, still not assessed.
4. **Stall threshold.** `stalledRuns` cannot tell a slow poll from a dead worker inside its
   threshold (5 minutes by default).
5. **Local processes.** The local backend (task `b65po6cap`) still runs 1.7.0 code and has not
   been restarted.

## Requires independent review (Codex, when resumed)

0. **Pilot line first:** `fix/pilot-file-modes` (1.7.3): file modes, the limiter change (does
   serving valid credentials at a blocked address weaken anything?), the preflight and
   rehearsal scripts. Then update the runbook's pinned build, or adopt Option A.

1. Re-verify the 1.8.1 finding against `0786b4c`: `services/evidence.ts`, the `completeRun`
   boundary and `afterImplementRun`. In particular, can a forged report pass while a genuine
   one is refused?
2. Answer the outstanding 1.9.0 review (`rvw_01M9S691NYDW8QVGBMEFD03FZQ`), now including
   `77cf8d8`: the deadline semantics and the backend timer.
3. Confirm `codex exec --output-schema` accepts the review and plan schemas.
4. Acknowledge protocol 1.9.2 (behaviour only).
5. `9feea7f` is read-only client code and low risk; a glance is enough.

Gates that remain closed until review, provider-compliance verification and the owner's explicit
approval: genuine unattended provider runs (the live acceptance mode), any merge to `main`, and
any network exposure.
