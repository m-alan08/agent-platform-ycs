> **Replaced** by [2026-12-25-app-without-terminal.md](2026-12-25-app-without-terminal.md) (the app) and
> [2026-12-25-mirror-every-ai.md](2026-12-25-mirror-every-ai.md) (the mirror). Do not implement.

# Master Plan: a Mac app that mirrors Claude Code and Codex

## Unverified

| ID  | Claim                                                                                                                                                                                                        | What verifies it                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| U1  | Automatic updates on a Mac need a signed app. Electron's site is blocked here; search results say so [S9].                                                                                                   | Read Electron's page. The plan does not use automatic updates.                                         |
| U2  | Next.js as a standalone server runs in Electron's helper process. The backend was tried and does.                                                                                                            | First step of phase 4. If not: start it with `ELECTRON_RUN_AS_NODE`, which was tried with the backend. |
| U3  | Exact names of Codex's requests to run a command or change a file. Two sources agree [S5][S6]; OpenAI's page was not read to the end.                                                                        | `codex app-server generate-json-schema` of the installed version, phase 2.                             |
| U4  | An app without Apple's check opens on macOS 27 after "Open Anyway". Only secondary sources [S10].                                                                                                            | Phase 6, on the founder's Mac with a file downloaded by a browser.                                     |
| U5  | OpenAI's rule for a free app on the person's own computer. Its page covers "open-source and locally hosted apps" and sends paid or remote ones to a form [S7]. This repository is public but has no licence. | Ask OpenAI, or add an open-source licence. Before charging money in any case.                          |

## Objective

A person presses Download, opens the app, and chats with their own Claude Code and Codex. No terminal, no
account with us. What appears is what the AI's own app would show, word for word and just as fast; when one
AI runs out, the next goes on in the same chat.

**Done when** a Mac without our repository goes from the downloaded file to a real answer without a terminal,
and the recorded events of a session in Claude Code and in Codex all appear in Agentycs in the same order.

**Tier L**: a new app, two new development dependencies, a new way to run chats.

## References

None supplied. Named in the request: Claude, ChatGPT, Codex, Grok (as "grep"): the order app, phone, cloud is
in `docs/roadmap.md`. `/find-skills`: the skills found for Electron are by unknown authors with few installs,
except general ones; none is needed.

## Context

- **Today is not a mirror.** Chats run `claude -p` with `--json-schema`, `--restricted`, a fixed list of tools
  and no user settings (`packages/client/src/runtime/claude.ts:100-157`); the answer is one JSON field. Shown
  are four kinds of steps without output (`packages/protocol/src/models.ts:39`). Text between steps, commands'
  output, file changes, to-do lists, questions, skills and connectors are missing.
- **Today is delayed.** Text goes out twice a second at most, without its last word
  (`runtime/live.ts:82`), and the browser fetches it again after each notice (`lib/live.tsx:160`).
- **A mirror was tried on the founder's Mac** (Claude Code 2.1.357, Sonnet): stream-json both ways without a
  schema, `--permission-prompt-tool stdio`. It loaded the person's hooks, asked by `control_request` /
  `can_use_tool` before a command, and went on after our answer. First words after 1,287 ms in a new program,
  746 ms in one that waited. With today's schema: 1,092 and 930 ms. One try each.
- **The server fits into Electron**: bundled by esbuild to 3.7 MB, it answered `/v1/health` in Electron 45
  (Node 24.24, SQLite 3.54 with trigram search).
- `ycs start` already runs and restarts server, dashboard and workers (`packages/client/src/start.ts`); the app
  replaces it for people, not for developers.
- Rules: AGENTS.md; protocol changes additive and announced; packages at least 7 days old
  (`pnpm-workspace.yaml:9`); `docs/design.md`; Codex runtime files reviewed with Codex.

**Decisions of 2026-12-24:** app first, then phone, then cloud. Same content in our own look. The person's own
setup and the provider's own questions apply; this replaces "code locked in, without asking" for a person's own
chats. First version: one person, no account. No Apple account for now.

## Requirements

**Mirror**

- **F1** A person's own chat runs the unmodified Claude Code or Codex with that person's settings, skills,
  connectors, hooks and project rules, without a format for the answer and without hidden instructions. What
  the person wrote in Agentycs as "instructions" or "memory" is added only if there is any.
- **F2** Everything the program reports appears in its order: text, thinking (as the provider gives it), each
  tool with input, output and result, file changes as a diff, to-do list or plan, helpers' work under their
  helper, notices, compaction, errors.
- **F3** Two views, as in Claude's app [S4]: **Normal** (tools as one line each, open on click) and
  **Everything**. The choice is remembered.
- **F4** The program's questions appear in the chat and are answered there: allow once, always allow as the
  program suggests, deny; choices with own text; a plan to approve.
- **F5** The person picks the provider's own mode: Claude: Manual, Accept edits, Plan, Auto, and Bypass only
  where Claude Code offers it; Codex: its approval and sandbox settings. The start is the person's own default.
- **F6** `/` lists the commands and skills the program reports; choosing one sends it as typed.
- **F7** Stop stops at once. A message written during an answer waits and is sent after it, as in both apps.
- **F8** Switching to another AI or model goes on in the same chat. The next one gets the chat as text, with
  what was done and which files changed.

**App**

- **F9** A window with today's chat pages. Closing it keeps a running answer going; the Dock opens it again.
  Quit asks only when something runs.
- **F10** First start: finds Claude Code and Codex (also inside the ChatGPT app) and shows for each: ready,
  sign in, or install. Sign-in is the provider's own, in the browser. Install runs the provider's own
  installer [S3][S8] after a click that shows the command.
- **F11** "Open folder" picks a project. A git folder: each chat gets its own copy on its own branch, and
  "Work in my folder" switches that off per chat. Other folders: right in the folder. No folder: an empty one.
- **F12** A folder is used only after the person said they trust it, because its files can start programs.
- **F13** An existing installation is found and its chats are copied, once, after a click. The old one stays.
- **F14** Start at login is a switch, off at first.
- **F15** The app looks for a new version once a day and shows "Update", which opens the download page.
- **F16** A public page with one Download button and three lines of help for the first opening.
- **F17** Every tag `v*` builds the file on GitHub and puts it, with its checksum, into a draft release.
  A person publishes it.

**Non-functional**

- **N1** From the program's line to the screen: at most 50 ms (95 %), measured with a stand-in at 200 parts a
  second.
- **N2** From Send to the program having the message: at most 100 ms (95 %) when it waits. It is started when a
  chat opens, so the first message does not wait for it either.
- **N3** The window is usable at most 3 s after opening on an Apple M-series Mac.
- **N4** Nothing but the providers' programs, GitHub for updates, and git on request leaves the computer. No
  provider login is read or stored by us.
- **N5** Only the app can use its server: each start makes a key that every request needs.
- **N6** Keyboard, screen reader, 360 to 1,920 px, both themes; the look of `docs/design.md`.
- **N7** Teammates' questions, tasks, reviews and cloud computers keep today's locked mode.

## Edge Cases

Tests are vitest with stand-in programs that replay recorded lines (`tests/setup/fake-*.mjs`), unless named.

| ID  | For     | Case                                                               | Expected                                                                                                                    | Test             |
| --- | ------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| E1  | F1, F10 | The app gets almost no PATH from macOS                             | The login shell's environment is read once at start (3 s at most), so installed tools are found; else known places          | `desktop/env`    |
| E2  | F1      | `ANTHROPIC_API_KEY` is set in the shell                            | "Uses your API key, which costs extra" before the first message; not removed silently                                       | `native-claude`  |
| E3  | F1      | An old program does not know an option                             | "Update Claude Code" with a button; no silent change to the locked mode                                                     | `native-claude`  |
| E4  | F2      | A kind of event we do not know                                     | One plain line with its name; its data in Everything                                                                        | `parts`          |
| E5  | F2      | Output of 50 MB, or binary                                         | The last 100,000 characters are kept, with a note; the window stays quick                                                   | `parts`, browser |
| E6  | F2      | A part is lost, doubled or late                                    | Numbered; the browser fetches the whole answer when a number is missing                                                     | `parts`          |
| E7  | F2      | The app or a worker dies during an answer                          | After a restart the parts are there, the answer says it was cut off, and the next message goes on in the provider's session | `native-crash`   |
| E8  | F2      | A credential in output                                             | Shown to its owner now, stored without it                                                                                   | `parts`          |
| E9  | F2      | HTML, scripts or terminal codes in output                          | Shown as text; colours are removed                                                                                          | `parts`, browser |
| E10 | F4      | Nobody answers a question                                          | It waits, the app shows a badge and a notification; Stop ends it                                                            | `asks`           |
| E11 | F4      | Answered twice, or in two windows                                  | The first counts, the second sees it                                                                                        | `asks`           |
| E12 | F4      | The program ends while it asks                                     | The question closes, "no longer needed"                                                                                     | `asks`           |
| E13 | F4      | A teammate or an AI tries to answer it                             | Refused: only the chat's owner, as a person                                                                                 | `asks`           |
| E14 | F4      | "Always allow"                                                     | Exactly the rule the program suggested is sent back; we keep no list of our own                                             | `asks`           |
| E15 | F5      | The mode changes during an answer                                  | Claude: at once by its own request; Codex: from the next message, and it says so                                            | `native-*`       |
| E16 | F6      | A command that only exists in a terminal (`/login`)                | Not in the list; typed anyway: the program's own reply                                                                      | `native-claude`  |
| E17 | F7      | Stop during a command, or two quick sends                          | Interrupted by the provider's own request, everything it started ends; messages keep their order, none twice                | `native-*`       |
| E18 | F8      | The limit comes in the middle                                      | What was shown stays; the next AI gets it and the changes                                                                   | `native-switch`  |
| E19 | F8      | Back to the first AI                                               | It gets only what it has not seen, in its own session                                                                       | `native-switch`  |
| E20 | F8      | An earlier message is edited                                       | A new session with the chat until there; both versions stay                                                                 | `native-switch`  |
| E21 | F9      | The app is opened twice, or beside `ycs start`                     | The first window comes forward; other ports are used and the database is never shared                                       | `desktop/start`  |
| E22 | F9      | The Mac sleeps or the network goes                                 | The provider's own message; after waking the state is read again                                                            | browser          |
| E23 | F10     | No AI, only one, not signed in, a plan without Claude Code         | One screen with the next step; one AI is enough                                                                             | browser          |
| E24 | F10     | An install fails or is cancelled                                   | The installer's last lines and "Try again"; nothing half-registered                                                         | `desktop/setup`  |
| E25 | F11     | Folder gone, renamed, read-only, on a drive that is not there      | "Folder not found" with "Choose"; the chat stays readable                                                                   | `folders`        |
| E26 | F11     | Files that git ignores (`.env`) are needed                         | Those named in `.worktreeinclude` are copied, as Claude's app does [S4]                                                     | `folders`        |
| E27 | F11     | Two chats work in the same folder                                  | A warning at the second; nothing is blocked                                                                                 | `folders`        |
| E28 | F12     | A hostile project with hooks or connectors                         | Nothing starts before "Trust this folder"; asked again for a different real path                                            | `folders`        |
| E29 | F13     | The old database is newer, damaged, or in use                      | Copied by SQLite itself, checked, then opened; else the reason, and the old one is untouched                                | `desktop/import` |
| E30 | F15     | No network, a draft or an older release, a strange answer          | Silent; only a newer published version counts; only our own page is opened                                                  | `desktop/update` |
| E31 | F16     | Windows, Linux, Intel Mac, phone                                   | "Mac with Apple silicon" is said beside the button                                                                          | browser          |
| E32 | N5      | Another account on this Mac, or a web page, calls the server       | 401 without the key; the existing Host and Origin checks stay                                                               | `desktop/key`    |
| E33 | N5, F9  | A link or picture in an answer                                     | Links open in the browser, only http(s); the window never leaves our address                                                | browser          |
| E34 | F9      | Data is damaged or the disk is full                                | A window with the reason, "Show data folder" and "Quit"; no endless restarts                                                | `desktop/start`  |
| E35 | all     | `ycs start`, shared servers, 1.16 workers, all documented settings | Work as before; without the new ability a chat uses the locked mode                                                         | existing suites  |
| E36 | F3, N6  | 1,000 parts, very long lines, narrow window, reduced motion        | Only what is visible is drawn; lines wrap or scroll inside; no jump while reading above                                     | browser          |

F14, F17: none beyond their check in "Verification", as both are one switch or one file.

## Tech Stack

| Layer    | Choice                                                                                         | Version                                | Serves         |
| -------- | ---------------------------------------------------------------------------------------------- | -------------------------------------- | -------------- |
| App      | Electron                                                                                       | 45.8.0                                 | F9–F15, N3, N5 |
| Package  | electron-builder                                                                               | 26.18.0                                | F17            |
| Bundling | esbuild, already here through vite; named directly                                             | 0.28.x, at least 7 days old            | F9, F17        |
| Claude   | `claude -p` stream-json with `control_request`                                                 | installed one; tried 2.1.357           | F1–F8          |
| Codex    | `codex app-server`                                                                             | installed one; found 0.180.0-alpha.5.1 | F1–F8          |
| Kept     | `node:sqlite`, `node:http`, Next.js, React, Tailwind, zod, vitest, Playwright (`package.json`) | as locked                              | all            |
| Page     | One HTML file on GitHub Pages                                                                  | –                                      | F16            |

### Stack Verdict

**Electron.** Fit: our server, workers and pages are Node and React; Electron 45 brings Node 24 with the SQLite
we use, and the bundled server ran in it unchanged. Rivals: Tauri is much smaller, but needs a second signed
Node beside it for the same server; Swift means writing the interface again; a web app in Chrome cannot start
the programs. Cost: about 100 MB more, and security updates every few weeks, which people install by hand
until there is an Apple account.

**electron-builder, not Forge.** A close call. It makes the DMG, an ad-hoc signature (`identity: "-"`) and can
add Apple's check later by settings alone [S11]. Cost: with an ad-hoc signature "hardened runtime" must be off,
or macOS refuses Electron's own parts [S11].

**The programs' own line protocols, not their real terminal in a window.** Fit: events have kinds, so F2–F4,
switching and later the founder's view work. Rival: a terminal is identical by itself, but gives characters,
not events. Rival: Anthropic's Agent SDK: the same protocol, plus a dependency and its own copy of the program.
Cost: the exchange over `stdio` is documented through the SDK, not on its own: recorded lines are tests, and E4
and E3 cover changes.

**Parts pushed over the existing SSE, not a WebSocket.** N1 needs the data in the notice instead of a fetch
after it. Cost: a second way beside `chat.live`, which stays for older workers.

## Architecture

```
Agentycs.app
 main process ── window (sandboxed, no Node) ── http://127.0.0.1:<port>  + key added by the main process
   ├─ server      (bundle, helper process)  ~/Library/Application Support/Agentycs/agentycs.sqlite
   ├─ pages       (Next.js standalone, helper process)
   └─ worker per AI (bundle, helper process) ── claude / codex, the person's own, in the chosen folder
                                    lines ─► parts ─► server ─SSE─► window
                                    ◄─ answers to questions, stop, mode ◄─ held request
```

**Protocol 1.17.0** (additions only)

- `ChatPart`: `{ id, n, parent?, kind }` with kind `text | thinking | tool | todo | ask | notice`.
  `tool`: `name, title, input, output, state (running | done | failed | denied), files? [{ path, diff }]`.
  `ask`: `about (tool | choice | plan), detail, suggestions, state (open | answered | closed), answer?`.
- `POST /runs/:id/parts { leaseToken, seq, changes: [{ add | append | set }] }`; a gap: 409 with the last number.
- SSE `chat.parts { runId, seq, changes }`, only to those who may read the chat, not in the replay buffer.
- `GET /chats/:id/runs/:runId/parts`; `POST /chats/:id/asks/:askId` (owner only);
  `GET /runs/:id/orders?wait=25`: answers, stop, change of mode, for the worker.
- `ClaimRunRequest.native?: true` and `Run.native?`: set by the server only when the worker can, the chat's
  owner wrote the message, and the server is the person's own (`YCS_AUTH=off`).
- `Chat.view?`, `Chat.mode?`, `Chat.inFolder?`; `AgentCommands` (from the program's own list).

**Data:** table `run_parts (run_id, n, doc)`; one change per write, joined per 250 ms on disk, at once in
memory. Folders and trust: `folders (path, trusted_at)`. Deleting a chat deletes its parts.

**Claude, native:** `-p --input-format stream-json --output-format stream-json --verbose
--include-partial-messages --thinking-display summarized --permission-prompt-tool stdio`, plus mode, model,
effort and `--resume` where chosen. No `--restricted`, no `--json-schema`, no `--tools`. Stop, mode and model
are its own `control_request`s. The message is sent as typed.

**Codex, native:** the app-server with the person's settings (`closing()` in `codex-app.ts` applies only to the
locked mode); its requests become `ask`, `turn/diff/updated` and `turn/plan/updated` become parts.

**Errors:** a helper process that stops is started again as in `keepRunning`; three times within a minute shows
E34. Logs in `~/Library/Logs/Agentycs/`, 5 MB each, without messages or output.

## Implementation Phases

1. **Parts and Claude as it is.** Protocol, `services/parts.ts`, `services/asks.ts`, routes in `app.ts`,
   migration; `client/src/runtime/native/{parts,claude}.ts`, `worker.ts`; recorder script for test lines.
   F1, F2, F4–F8 for Claude; E2–E4, E6–E20. _Done when_ a recorded session gives the same parts in order,
   questions are answered, and all existing suites pass.
2. **Codex as it is.** `runtime/native/codex.ts`; announced to Codex on issue 1. F1–F8; E15, E17–E19.
   _Done when_ the same tests pass with recorded lines of the app-server, and U3 is settled.
3. **The screen, and speed.** `components/parts/*`, `asks.tsx`, `composer.tsx`, chat page, `lib/live.tsx`.
   F2–F7, N1, N2, N6; E5, E9, E36. _Done when_ both speed tests hold and the screens are looked at in both
   themes at 360 and 1,280 px.
4. **The app.** `apps/desktop/src/{main,processes,env,key,update}.ts`, `build.mjs`; `repoRoot()` uses replaced
   by given folders. F9, F14, F15, N3, N5; E1, E21, E22, E30, E32–E34. _Done when_ Playwright starts the packaged
   folder, chats with a stand-in, and quits without leaving a process.
5. **First start and folders.** `app/welcome`, `connect`, `client/src/runtime/repo.ts`, `desktop/import.ts`.
   F10–F13; E23–E29. _Done when_ a computer with nothing, with one AI, and with the old installation each reach
   a chat.
6. **Download.** `.github/workflows/release.yml` (macOS runner, actions pinned), `site/index.html`, icon.
   F16, F17; E31. _Done when_ the draft release's file opens on the founder's Mac as in U4.
7. **For real.** On the founder's Mac: the same request in Claude Code and in Agentycs, and in Codex and in
   Agentycs, compared part by part and in time; docs. _Done when_ the objective holds.

Each phase is a pull request merged when green. Phases 1–2 and 4 can be built side by side after the protocol.

## Pitfalls

- In `-p` Claude Code shows no trust question and loads a project's hooks and connectors [S1] → F12.
- Its "always allow" and choices come through the same request; a choice needs `answers` in the reply [S2].
- An ad-hoc signature changes with each build, so macOS asks again for folder access after an update [S9] →
  said in the help; data is outside Documents, Desktop and Downloads.
- Codex's request to change files names no path; it is in the earlier item [S6] → joined by `itemId`.
- `turn/diff/updated` is the whole diff each time, not an addition → `set`, never `append`.
- A copy per chat has no `node_modules`: the AI installs them, as in Claude's app.
- Next.js standalone leaves out static files: `build.mjs` copies them, and a test opens every page.

## Verification

- `corepack pnpm check`, `check:deps`, dashboard build, the seven browser suites, and a new `test:e2e:desktop`
  (Linux with xvfb in CI; macOS in the release workflow).
- F3, F5, F6: browser test. F14: on the Mac, on and off. F16: page opened at 360 and 1,280 px. F17: a test tag
  makes a draft with a checksum, then it is removed.
- N1, N2: `tests/speed.test.ts`. N3: phase 7, five starts. N4: a test proxy records every address during a chat.
- N7: the existing tests of the locked mode stay unchanged.

## Risks

| Risk                                       | Likelihood    | Impact                            | Answer                                                      |
| ------------------------------------------ | ------------- | --------------------------------- | ----------------------------------------------------------- |
| A provider changes its lines               | High          | Parts missing                     | E3, E4; recorded lines per version; the real programs in CI |
| macOS makes opening unchecked apps harder  | Medium        | People give up at the first start | Apple account, 99 dollars a year; prepared as a setting     |
| A provider does not allow such an app      | Low to medium | One AI falls out                  | U5; unmodified programs, own sign-in, no money              |
| People run commands they do not understand | Medium        | Damage on their computer          | Manual is Claude's own default; own copy per chat; F12      |

## Out of Scope

Sign-up, teams and the founder's view in the app (next), Windows, Intel Macs, phone app, cloud, silent updates,
other AIs. What only claude.ai or chatgpt.com have, such as their own projects or memory: no program gives it.

## Assumptions

- **A1** Each chat has its own copy of a project, as decided before. The question was asked again and not
  answered; "Work in my folder" is one click.
- **A2** Mac with Apple silicon, macOS 13 or newer. (Electron 45's own lower limit is checked in phase 4.)
- **A3** Without an Apple account each update is downloaded and allowed by hand.
- **A4** The app is free. The download is public, because this repository is.
- **A5** Closing the window leaves the app running; quitting stops the AIs.
- **A6** A first version is published only after the founder's yes.
- **A7** The name is Agentycs, and the icon is a plain letter until there is a logo.

## Sources

- **S1** https://code.claude.com/docs/en/headless
- **S2** https://code.claude.com/docs/en/agent-sdk/user-input
- **S3** https://code.claude.com/docs/en/setup
- **S4** https://code.claude.com/docs/en/desktop
- **S5** https://learn.chatgpt.com/docs/app-server
- **S6** https://developers.openai.com/codex/app-server and https://github.com/samchon/codehud/pull/111 (search result)
- **S7** https://developers.openai.com/siwc/token-sharing-open-source
- **S8** https://learn.chatgpt.com/docs/cli
- **S9** https://github.com/pingdotgg/t3code/pull/41208 and https://dawloom.com/blog/desktop-auto-update-strategies/ (search results)
- **S10** https://machow2.com/allow-apps-from-anywhere-on-mac/ (search result)
- **S11** `scheme.json` of the npm package app-builder-lib 26.17.0, `MacConfiguration`
