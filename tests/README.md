# tests/

Cross-package integration tests (core). Package-level tests live in `packages/*/test`.

Tests never touch real user state. `setup/isolate-user-state.ts` keeps the per-user files in a
throwaway directory for the whole run: a test may set files of its own, and undoing that (`null`)
leads back to that directory, also for a test that still runs after its time limit.
`setup/guard-user-state.ts` fails the run if `~/.config/ycs`, the managed worktrees, provider
configuration, or this checkout's `.ycs/` or `data/` changed meanwhile. Processes a test starts find
those files through the OS account, not `$HOME`: run them only with commands that do not write there,
or load `setup/own-home.ts` into them first, as `setup/fake-docker.mjs` does.

## Under load

`pnpm stress`: three organizations at work at once, for about a minute and a half, with stand-ins for
GitHub and the AIs. It starts its own server in a temporary folder, sends it nonsense, kills it, and
then looks for everything that was accepted. It ends with a table of times and PASS or FAIL for each
check. `YCS_STRESS_SECONDS` (45) and `YCS_STRESS_PEOPLE` (30) make it longer or bigger. It is not part
of `pnpm check`.

## In a browser

These use the installed Chrome and a dashboard that already runs (`YCS_DASHBOARD_URL`, by default
port 3317). They are not part of `pnpm check`.

- `pnpm test:e2e`: every page loads, is labelled and logs no error. Uses the running backend.
- `pnpm test:e2e:runs`: the controls of managed runs. Starts its own temporary backend.
- `pnpm test:e2e:objective`: two people from the first sign-in to a pull request, on one shared server
  with stand-ins for GitHub, Docker and Claude. Nothing leaves this computer.
- `pnpm test:e2e:mirror`: what an AI's own program does in a chat, its questions and their answers, in a browser.
- `pnpm test:e2e:team`: the team page while AIs work, wait and talk. Starts its own temporary backend.
- `pnpm test:e2e:features-own`: one person's chat through the screens of 1.32.0 and 1.35.0: what a pull request
  needs, a second AI's review, limits and their pace, the brief at a takeover, going back, comments on lines, a chat
  from an issue, a message sent later, several AIs at once, a line for the guide. Takes about four minutes: the
  server sends what is scheduled once a minute.
- `pnpm test:e2e:overlap`: the warning and the question when two AIs change the same. Starts its own temporary backend.
- `pnpm test:e2e:behaviour`: what a person sees when clocks differ, an approval is refused or events
  keep arriving. Starts its own temporary backend.
