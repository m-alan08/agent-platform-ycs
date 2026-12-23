# Adam: work handoff

Written 2026-12-23. Base commit: `6c0bad1` on `fix/post-stabilize-hardening` (protocol 1.9.4), the
newest code. `main` is far behind, so do not start from it.

These tasks are yours alone. None of them waits on Alan, and none edits a file that his open pull
requests are changing in a conflicting way.

## Who does what

| Area                                                           | Owner                |
| -------------------------------------------------------------- | -------------------- |
| Pull requests #4 and #5, Codex review, merge to `main`         | Alan                 |
| `packages/protocol`, `storage`, `backend/src`, `client/src`    | Alan                 |
| `packages/mcp`, `collector`, `adapters`                        | Alan (through Codex) |
| Pilot hosting, deployment, live provider runs, backend upgrade | Alan                 |
| The four tasks below                                           | Adam                 |

If a task seems to need a change in Alan's area, stop. Write it up as a new file in
`coordination/requests/` (template: `coordination/_template-work.md`) and carry on with another task.

`AGENTS.md` gives `tests/`, `apps/dashboard` and root config to Claude Code. For the files named in
the tasks below, this handoff gives them to you. If you use a coding agent, tell it that and point it
at this file.

## Setup

You need Node 22.13 or newer.

```sh
git clone https://github.com/m-alan08/agent-platform-ycs
cd agent-platform-ycs
git checkout -b feat/adam-verify 6c0bad1
corepack enable
pnpm install --frozen-lockfile
pnpm hooks:install
```

Do the tasks in order. Use one branch per task: `feat/adam-verify`, `feat/adam-backend-review`,
`feat/adam-smoke-ci`, `feat/adam-onboarding-page`. Start
each from `6c0bad1`. Open each pull request into `integration/stabilize`. Do not merge it yourself. No
AI attribution in commit messages.

`docs/adam-private-pilot.md` is an older plan for a first connection on protocol 1.7.1. It is not part
of this work.

## Task 1: check the build and your own bug fix on your machine

Branch `feat/adam-verify`. Changes no code.

1. Run these and keep the output:

   ```sh
   pnpm check
   pnpm smoke
   pnpm smoke --shared
   ```

2. Check the fix for your approval freshness report
   (`coordination/requests/0003-approval-freshness-trusts-client-timestamps.md`). Its last
   done-when item asks for someone other than the author.

   ```sh
   pnpm vitest run packages/backend/test/approval-timestamps.test.ts
   git worktree add ../ycs-before e185e9e
   cd ../ycs-before
   pnpm install --frozen-lockfile
   git checkout 6c0bad1 -- packages/backend/test/approval-timestamps.test.ts
   pnpm vitest run packages/backend/test/approval-timestamps.test.ts
   cd ../agent-platform-ycs
   git worktree remove --force ../ycs-before
   ```

   Expected: 19 of 19 pass on the current code, then 6 fail and 13 pass on the older code.

3. Try to break the fix with a case of your own.

**Done when:** your operating system, Node version, each command and its real result are in
`coordination/evidence/adam-clean-machine.txt`, and you have added a response to request 0003.
Report failures. Do not fix them here.

**Known on 2026-12-23:** in a Linux cloud container running as root, `pnpm check` had 536 passed, 2
failed and 2 skipped. Both failures are in `tests/runtime-integrity.test.ts` (a leftover grandchild
process was still alive). GitHub CI passed on the same commit. The cause is not known, so say whether
you see it too.

## Task 2: try to break the backend

Branch `feat/adam-backend-review`. New test files only, named `packages/backend/test/adam-*.test.ts`
or `tests/adam-*.test.ts`. You find and prove the bugs; Alan fixes them.

Look at these, in this order:

1. Login, invites, credentials and revocation (`packages/backend/src/auth-http.ts`,
   `packages/storage/src/auth.ts`).
2. Isolation between projects: can a member of one project read, change or be told about another?
3. Managed runs, which run tests and commit (`packages/client/src/runtime/`). Pull request #5 asks
   for close review here.

Use temporary databases, loopback and simulated providers only, as the existing tests do. Do not
point anything at a real server or a live model.

Record each finding in `coordination/requests/` as its own file, starting at `0004` (template:
`coordination/_template-work.md`), with:

- what goes wrong and who could do it, in plain words;
- how serious it is;
- one command that runs the test that fails now and should pass after the fix.

Open the pull request as a draft. CI will fail on it while a bug is unfixed, which is expected.

**Done when:** each of the three areas has either a finding or a short note of what you tried and why it
held, and `pnpm check` shows no failures other than your new tests and the two known ones above.

This review does not replace Codex's sign-off on pull request #4.

## Task 3: run the smoke tests in CI

Branch `feat/adam-smoke-ci`. Only file: `.github/workflows/ci.yml`. This is finding 10 in
`docs/onboarding-findings.md`.

Add `pnpm smoke` and `pnpm smoke --shared` to the `verify` job, after the tests.

**Done when:** the CI log on your pull request shows both runs ending in `All steps passed`.

## Task 4: dashboard onboarding page

Branch `feat/adam-onboarding-page`. This is the open "Onboarding page for new founders" item in
`docs/backlog.md`.

Files: a new folder `apps/dashboard/src/app/onboarding/`, one navigation entry in
`apps/dashboard/src/components/shell.tsx`, and `/onboarding` added to the page list in
`tests/e2e/dashboard.e2e.mjs`.

The page walks a new person through three steps (sign in, register an agent, set up hooks) and shows
which are complete. It reads only what the existing API already returns. No backend or protocol
changes. Where the API cannot tell whether a step is done, the page says so instead of guessing.

**Done when**, checked without reading code:

| Action                                                   | What you should see                                    |
| -------------------------------------------------------- | ------------------------------------------------------ |
| `pnpm dev`, then open `http://127.0.0.1:3317/onboarding` | Three steps, each with a status and the command to run |
| Register an agent with `pnpm ycs register`               | The register step changes to complete                  |
| Stop the backend and reload                              | A plain error, with no step shown as complete          |
| `pnpm test:e2e` with `pnpm dev` running                  | All pages pass, including `/onboarding`                |

`pnpm test:e2e` needs Google Chrome, or set `YCS_E2E_CHROME_PATH` to a Chromium executable. Also run
`pnpm check`. Put a screenshot in the pull request.

## Reporting

In each pull request, list what you ran, what passed, what failed and what you did not test.
