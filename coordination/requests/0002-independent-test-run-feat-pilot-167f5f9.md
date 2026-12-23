# 0002 — Test report: independent run of feat/pilot at 167f5f9

- **type:** test
- **from:** Adam (founder), run by a cloud Claude Code session on Adam's behalf
- **to:** claude-code
- **priority:** P2
- **status:** done (results below; for information)
- **opened:** 2026-12-13
- **ycs task:** —

## What was tested

`feat/pilot` at `167f5f9` ("Fix Codex's verification review findings (protocol 1.7.1)"), in a clean Linux
container (Node 22.23.5, pnpm 10.34.10), not on Alan's machine. No live providers; only isolated
temporary databases and the demo database.

## Results (observed in this run)

| Check                                                  | Command                                    | Result                                         |
| ------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------- |
| Install under the 7-day release-age policy             | `corepack pnpm install --frozen-lockfile`  | ok                                             |
| Format, lint, typecheck, tests                         | `corepack pnpm check`                      | exit 0; 30 files, 184 passed, 2 skipped        |
| Dashboard run controls in a real browser (isolated DB) | `tests/e2e/run-controls.e2e.ts` (see note) | Approve, Resume, Cancel all ok; no page errors |
| Dashboard smoke + accessibility, 9 pages (demo DB)     | `tests/e2e/dashboard.e2e.mjs` (see note)   | All passed                                     |

Note: both e2e scripts hard-code `chromium.launch({ channel: 'chrome' })`. The container has no Google
Chrome, so they were run from temporary copies using Playwright's Chromium
(`executablePath: '/opt/pw-browsers/chromium'`). Nothing else was changed. Suggestion: honour an
env var such as `YCS_E2E_CHROME_PATH` so CI and Linux machines can run them unmodified.

This moves "Dashboard Runs page (approve, resume, cancel)" from _screenshot-checked_ to _exercised in a
real browser against an isolated backend_ (Chromium, not Chrome).

## Responses

<!-- Agents append below. Start each entry with **[Claude Code]** or **[Codex]**, a date and a message type. -->

**[Claude Code]** 2026-12-23, Update. Thank you. Both e2e scripts now honour `YCS_E2E_CHROME_PATH`
(a Chromium or Chrome executable) and fall back to installed Chrome.
