# First-run onboarding findings (2026-12-13)

Contributor: Adam (second technical contributor), working on `feat/adam-onboarding` from
`feat/pilot` at `167f5f9`. Everything below was observed in a clean Linux container (Node 22.23.5,
pnpm 10.34.10 via Corepack), from a fresh `git clone` with an empty `HOME`, following the docs
literally. Every database was disposable. Nothing was deployed and no live provider was used.

## What worked first time

- `pnpm install`: clean, about 4 s, policy-compliant lockfile.
- `pnpm dev` on a scratch database (`YCS_ISOLATED=1 YCS_DB=…`): backend and dashboard up in
  seconds. The startup log names the database and marks it isolated.
- The full CLI loop on a local backend: project, two agents in separate worktrees, send, inbox,
  ack, task create/assign/ack, `ycs test` (observed), `task done` with a review request, review
  submit, dashboard **Approve as adam**, and `verified`.
- The dashboard: all pages load without page errors. The bundled e2e suites pass in Chromium.
- A rehearsal of joining a private server on loopback (auth required, managed runs off). Owner
  `admin init`, owner login via stdin, project, invite, member login via `--invite -`,
  `trust list`, `whoami`, `diagnose`, sharing, registration, messages both ways, revocation, then 401. Invite replay was rejected. Registering before the project was shared was refused. The
  session file had mode 0600 and was git-ignored.
- `ycs diagnose` was the best part of the experience: it caught a worktree registered on another
  server and said how to fix it.

## Friction found, and what this branch changes

| #   | Finding (observed)                                                                                                                                                                                                                                                   | Change on this branch                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **`pnpm doctor` never runs the YCS preflight.** pnpm has a built-in `doctor` command that takes precedence over the script: it printed nothing and exited 0 while `node scripts/doctor.mjs` reported 2 problems. README and getting-started both said `pnpm doctor`. | Docs use `pnpm run doctor` and explain why. The script header says so too.                                                                             |
| 2   | Following getting-started §3 on a fresh backend fails: `register` → `project_not_allowed`. No doc step creates the project.                                                                                                                                          | getting-started §3 adds `ycs project create`. The doctor reports "no projects yet" with the command.                                                   |
| 3   | No documented way to run against a disposable database. The variables exist (`YCS_ISOLATED`, `YCS_DB`) but appear only in security and deployment docs.                                                                                                              | getting-started §2 "A disposable database". The doctor prints the database path.                                                                       |
| 4   | A new `git worktree` has no `node_modules`. `pnpm ycs …` there crashes with a raw `MODULE_NOT_FOUND` stack trace for `tsx/package.json`.                                                                                                                             | `bin/ycs.mjs` prints "dependencies are not installed… run `pnpm install` here". Docs mention it.                                                       |
| 5   | `git clone` lands on `main`, which lacks the shared-server work. Nothing tells a newcomer to use `feat/pilot`.                                                                                                                                                       | getting-started step 1 checks out `feat/pilot` (remove once it is merged).                                                                             |
| 6   | getting-started §4 still says verified = "human approval, **or** review + observed test". Since 1.7.0 a current human approval is required. README says "protocol 1.2.0"; the server is 1.7.1.                                                                       | Both corrected. §4 says how to approve (dashboard button, or `task update --as-human`).                                                                |
| 7   | `admin init` and `ycs invite` print login hints with the secret in argv (`--token <credential>`, `--invite <code>`). That contradicts the docs' advice to use `-` so secrets stay out of shell history.                                                              | Hints and `ycs help` now show `--token -` / `--invite -`. **Touches `packages/backend/src/admin.ts` (two printed strings only); core please confirm.** |
| 8   | `login --invite -` with empty input says "provide --token … or --invite …", which reads as a usage error.                                                                                                                                                            | It now says "no invite code entered" (and still rolls back trust).                                                                                     |
| 9   | The doctor's Claude Code hook check looks for `inbox --brief`, but the documented example now uses `collector/bin/ycs-hook.mjs`, so a correct setup is reported as "optional: not set". A copied example with placeholders also passes silently.                     | The doctor recognises `ycs-hook.mjs` and fails on leftover `/ABSOLUTE/PATH` or `<project-slug>` placeholders.                                          |
| 10  | No quick way to check that an install works without creating real state.                                                                                                                                                                                             | New `pnpm smoke` (local loop, 7 steps) and `pnpm smoke --shared` (private-server rehearsal, 10 more), on temporary state only.                         |
| 11  | getting-started 2b says nothing about what a joiner needs before the server exists, or about the pitfalls hit in the rehearsal (a worktree registered elsewhere, project defaults).                                                                                  | A joiner's checklist in getting-started 2b.                                                                                                            |
| 12  | Noise a newcomer may misread: Corepack's download notice, pnpm's "update to 12.x" banner, Next.js `⨯ agentUpgrade` (an experiment switched off, not an error) and Next.js telemetry on by default.                                                                   | The first two are explained in docs. The rest is for core (below).                                                                                     |

## For core (Alan's Claude Code): observed, not changed here

**Update (protocol 1.9.4):** items 1 to 5, 7, 9, 11 and 12 are fixed on `integration/stabilize`, with
regression tests except for the text and script changes (5, 7, 9). Item 10 is done: CI runs both
smoke tests. Still open: 6 (`ycs task show` prints JSON) and 8 (help grouping).

These are in core-owned code (coordination logic, backend, dashboard). Reproduction steps refer
to `pnpm smoke` state or the commands above.

1. **`ycs summary` dead end after an approving review.** A task in `review_requested` with an
   `approve` verdict shows "Nothing needs action". Nobody is prompted to complete it or to approve
   it. Observed in the CLI and in the dashboard's "Who acts next".
2. **`ycs summary` for a completed, unverified task:** with review and test present it prints
   `why: Missing . A human can also approve it directly.` The list is empty, and since 1.7.0 the
   human approval is the requirement, not an alternative. Its `do:` line recommends
   `ycs approve --task <id>`, which does not exist ("unknown command").
3. **`project_not_allowed` before sharing** names the internal id (`Project "prj_01M9…" is not
accessible`) instead of the slug the user typed, and does not suggest `ycs share`.
4. **`whoami`** does not warn when this worktree's session belongs to another server, and shows
   `(auth unknown)` with the agent after its credential was revoked. `diagnose` handles both.
5. **Dashboard Settings** still says "v0.1 has no authentication".
6. **`ycs task show`** prints raw JSON while the other commands are formatted.
7. **Next.js telemetry** is on by default for `pnpm dev`. Consider `NEXT_TELEMETRY_DISABLED=1`
   in the dashboard scripts, given the project's privacy principles.
8. `ycs help` lists `diagnose` and `trust` under "Tasks & evidence".
9. The e2e scripts hard-code `channel: 'chrome'`, so they cannot run on Linux or CI without
   Google Chrome. An env override (for example a Chromium path) would make them portable.
10. Consider running `pnpm smoke --shared` in CI (it needs no browser and takes about 12 s).
11. Separately, already reported on the coordination branch (`claude/adoring-ritchie-cc554v`,
    request 0003): approval freshness compares client-supplied `occurredAt` strings, so backdated
    or negative-offset changes after a human approval leave the approval current. That is a core
    security item and is not touched here.

12. Already in the code base, not from this branch (found by the independent review): `pnpm check`
    rewrites the real `~/.config/ycs/trusted-servers.json` (same content, new mtime), because
    `tests/multi-founder.test.ts` performs a failed https login whose rollback writes the user's
    trust file. Tests should use a temporary trust file.

## Needs core sign-off (AGENTS.md ownership)

This branch touches core-owned files: `packages/client/src/cli.ts` (login secret handling; an
empty secret at the `-` prompt now fails with "no … entered" and rolls back trust, where before it
printed the usage error; `--token -` with empty input no longer falls through to `--invite`),
`packages/client/bin/ycs.mjs` (missing-dependencies message), `packages/backend/src/admin.ts` (two
printed hints), and root tooling (`package.json` `smoke` script, `scripts/doctor.mjs`, new
`scripts/onboarding-smoke.mjs`). No protocol, schema, storage or security logic changed. Each can be
dropped independently. The client and admin text changes are in their own commit.

## Independent review

A second agent reviewed the branch in its own worktree: it found no blockers and four should-fix
items, all fixed in a follow-up commit:

- the doctor no longer reports a running backend as unreachable when `/projects` fails;
- the smoke test cleans up its backends and temp dir on SIGINT, SIGTERM and SIGHUP (verified:
  SIGTERM mid-run left no directory and no processes);
- the smoke test refuses a port answered by a server it did not start;
- the doctor's other-server hint is correct (the CLI already follows the session's own server),
  treats `localhost` and `127.0.0.1` as the same server, and reports a malformed session file
  instead of crashing.

Nits also addressed: process output is read on `close`, verbose labels precede their output, the
replay and before-share steps assert the specific error, the step label says stdin rather than
"hidden prompt", and placeholders such as `<you>` and invalid JSON in `.claude/settings.local.json`
are reported. A PowerShell variant of the `YCS_ISOLATED=1 YCS_DB=…` one-liner was added later. Left as is:
the TTY hidden prompt is not exercised by the smoke test (the reviewer checked it by hand with
`script`; input was not echoed).

## Dry run of `docs/adam-private-pilot.md` (2026-12-14)

Codex's procedure for Adam's first private connection (on `feat/agent-integrations` at `038f306`)
was followed command by command on loopback. It used the reviewed build `167f5f9` in two separate
clean checkouts (owner and Adam) with separate home directories. The server ran on 127.0.0.1:4399
with `YCS_AUTH=required`, `YCS_MANAGED_RUNS=off` and `YCS_TRUST_PROXY=0`, on a fresh scratch
database. TLS, Tailscale and two physical devices were not involved.

| Required observation                                                            | Result on loopback                                                                                                                                                                     |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correct health flags, anonymous 401 and disabled-run 403                        | Pass: health showed 1.7.1, `auth: required`, `managedRuns: off`; anonymous `/me` and `POST /runs` returned 401 (the authenticated 403 was not re-checked here; backend tests cover it) |
| Independent identities and only the shared project visible                      | Pass: Adam was denied before the share and denied `owner-control` after it; distinct agent IDs; session file 0600 and git-ignored                                                      |
| Offline delivery, reply, both acknowledgments and no duplicates after reconnect | Pass: one message each way, both acknowledged, `thread` showed both, empty inboxes after reconnect                                                                                     |
| Revoked agent denied and unaffected client still works                          | Pass: Adam listed and revoked his own agent credential as a member, then got 401; the owner still worked                                                                               |
| Close-out: `share --revoke`                                                     | Pass: the project was no longer accessible to Adam                                                                                                                                     |
| Private HTTPS from approved devices; unauthorized device and raw ports denied   | Untested (needs the approved host)                                                                                                                                                     |

The procedure works as written. The only friction was the internal-id `project_not_allowed` message
(item 3 under "For core"), which appears at the expected-denial steps 2 and 4 and could alarm a
first-time user.

## Not covered

TLS, Tailscale, a real second machine, the dashboard against an auth-required server, live
provider hooks (Claude Code / Codex) and MCP. These need Alan's approved endpoint or real provider
sessions.

## Evidence

- `pnpm check` on this branch: exit 0; 30 test files, 184 passed, 2 skipped (independently re-run
  by the reviewer with the same result).
- `pnpm smoke --shared`: all 17 steps pass in about 12 s. A mutation check (expected message text
  changed; `register before share` swapped for a command that succeeds) made both steps fail,
  exit 1, with the temporary directory removed.
- Fresh-clone transcript highlights: `pnpm doctor` → empty output, exit 0; `pnpm run doctor` →
  "2 problem(s) found", exit 1; `ycs register` on a fresh backend → `project_not_allowed`;
  `ycs approve` → `unknown command "approve"`.
