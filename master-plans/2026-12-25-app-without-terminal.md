# Master Plan: download, sign in, chat, without a terminal

> **As built (2026-12-25):** phases 1 to 5 are built, phase 6 is not begun: no hosted server, no published release.
> Different from the plan: the app asks in dialogs of the system in place of `agree.html`; the download page is
> `/download` of the dashboard in place of `site/index.html`; the app registers AIs with `POST /v1/ais`. A code is
> shown only to somebody who asks for it (the founder: "don't require code unless necessary"). How it works:
> `docs/app.md`.

## Unverified

| ID  | Claim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | What verifies it                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | **The providers accept this for other people.** Anthropic lets a person sign in to the unmodified Claude Code with their own plan, but forbids others "to offer Claude.ai login into their own applications" and asks products that run Claude Code to accept its Commercial Terms [S1]. OpenAI allows the login of Codex' app server in local or open-source apps, and says it "has never been permitted for commercial or hosted services" [S2]. Our app is local, its server is not. | Written answers from both (questions: `docs/provider-compliance.md`, section 4). Needed before the link goes to people outside the team. |
| U2  | Grok's sign-in without a terminal prints its address in a form we can read. Its server is blocked in the test container.                                                                                                                                                                                                                                                                                                                                                                | Phase 1, on the founder's Mac.                                                                                                           |
| U3  | After "Open Anyway" an ad-hoc signed app opens on macOS 27. Apple documents the button [S3], not this kind of signature.                                                                                                                                                                                                                                                                                                                                                                | Phase 5, on the founder's Mac with a file downloaded by a browser.                                                                       |
| U4  | The four installers run without asking anything in a terminal. Two did on the founder's Mac (Gemini, Grok).                                                                                                                                                                                                                                                                                                                                                                             | Phase 3, on a fresh macOS account.                                                                                                       |

## Objective

Somebody who never opened a terminal downloads Agentycs, signs in with GitHub, presses **Connect** beside
Claude, ChatGPT, Gemini or Grok, signs in on that provider's own page, and chats. Whoever works in the same
repository is in the same team without doing anything more.

**Done when** two people on two Macs, one of them without our repository, Node, or any AI program, get from the
download to an answer without typing a command, and the AI of one answers a question of the other's.

**Tier L**: a new app, a hosted server, a changed sign-in.

## References

- **R1** Sentence in the request: "login and put a code or wtv", as similar products do. Found:
  - Conductor (Mac app) brings the programs along and uses their sign-ins, but sends people to a terminal for
    `claude /login` and `codex login` [S4]. T3 Code also asks for a terminal [S5].
  - Zed installs an AI from a list, and each AI does its own sign-in inside the app [S6].
  - Nobody found signs people in to Claude with a login of their own making; Anthropic stopped that [S7].
  - So: **the provider's own program, installed and signed in by a click.** F2 to F4.
- **R2** `/master-plan`: this document.

## Context

- **What is tedious today.** Every AI is added with `pnpm ycs add …` "in the Agentycs folder on your computer"
  (`apps/dashboard/src/components/cloud-ais.tsx`, `OwnAis`). It refuses without a terminal
  (`packages/client/src/cli.ts:755-792`), and so does the agreement (`cli.ts:642`). Before that somebody needs
  git, Node, pnpm and the repository.
- **It works without a terminal.** Started with plain pipes, Claude Code, Antigravity (Gemini) and Cursor each
  print their sign-in address; the first two take a code as input (tried 2026-12-25). Codex' app server gives
  `authUrl` and reports `account/login/completed` (its own generated schema, `LoginAccountResponse`). Grok has
  `login --oauth` for the browser and `--device-auth` for a code (`grok login --help`).
- **The same idea exists for cloud computers:** page, "Open Claude", "Paste the code"
  (`cloud-ais.tsx`, `SignIn`; `packages/backend/src/computers/service.ts:166-257`). There the code passes our
  server. Here it must not.
- **Joining by repository exists:** sign-in with GitHub; who can push is a member, checked every ten minutes
  (`docs/github-app.md`). It needs one server that all members reach.
- **Cloning without git settings exists** for cloud computers: `cloneRoot` with a token from the server
  (`runtime/worker.ts:352-377`).
- A browser's session ends after 12 hours (`identity/session.ts:20`).
- Rules: AGENTS.md; `docs/design.md`; protocol additive and announced on issue 1; packages 7 days old.

**Decisions of 2026-12-25:** simple app first, mirror of Claude Code and Codex later. Teams form by repository,
without a join code (left to us; why: D1). No Apple account: "Open Anyway". Cursor is hidden, its code stays.

**D1** Repository instead of code: it is built, a code can be passed on to strangers, and access ends by itself
when push access ends. For somebody without push access the existing invitation stays.

This plan replaces phases 4 to 6 of [2026-12-24-download-app.md](2026-12-24-download-app.md). Its mirror
(phases 1 to 3) stays saved for afterwards. The decision there "just you, no account" is replaced: teams need one.

## Requirements

**Connecting an AI**

- **F1** The Connect page lists Claude, ChatGPT, Gemini, Grok, each with one button and one word of state:
  Connect, Connected, Sign in again. No command anywhere on it.
- **F2** Connect finds the program. If it is missing, one question of the app, "Install Claude Code from
  claude.ai?", then the maker's own installer [S8][S9], unchanged.
- **F3** If the person is already signed in to Claude Code or Codex, that counts. Otherwise their normal browser
  opens the provider's page. Where the provider returns by itself, nothing is typed (Claude, ChatGPT, Grok).
  Where it shows a code (Gemini; Claude when the way back fails), one field takes it.
- **F4** Before the first use the app asks in a window of its own, not of the page, whether this AI may answer
  here, in two sentences; the full text of `CONSENT_STATEMENT` is behind "Details". Same record as today.
- **F5** After that the AI answers at once and after every start of the app. Disconnect stops it, and withdraws
  the agreement; the person's own sign-in in Claude Code or Codex is not touched.
- **F6** A sign-in that ended shows "Sign in again" there and in the chat that needed it, which then goes on.

**The app and the team**

- **F7** A Mac app: a window with the pages of the team server, and the AIs' workers behind it. Closing the window
  keeps them running; Quit asks only when something is being answered. "Start with this Mac" is a switch, off.
- **F8** Sign-in with GitHub happens in the normal browser, which then returns to the app; if it does not, the page
  shows a code to paste. It lasts 90 days from the last use, on this app only.
- **F9** First start is three screens at most: Sign in with GitHub; the team, chosen by itself from the
  repositories; Connect your first AI. Then a chat.
- **F10** Chats about a repository work without a checkout or GitHub settings of the person's own.
- **F11** The app looks once a day whether there is a new version and offers "Update", which opens the download page.
- **F12** One web page: a Download button and three pictured steps for "Open Anyway".
- **F13** A tag `v*` builds the file and puts it with its checksum into a draft release; a person publishes it.

**The server**

- **F14** Server and pages run as one service at one address, with its data on a disk that stays, and a backup
  every night, seven kept.

**Cursor**

- **F15** Cursor appears nowhere for people: not on Connect, in menus or in help. Code, tests and protocol stay; one
  constant turns it on. Somebody who connected it still sees it and can disconnect it.

**Non-functional**

- **N1** No password, token or sign-in code of a provider reaches our server, our logs or the page's storage.
- **N2** From the download to the first answer: 5 minutes at most with an AI already signed in, not counting the
  download itself.
- **N3** The page can do only what F1 to F6 name, and only from the team server's address.
- **N4** Keyboard, screen reader, 360 to 1,280 px, both themes, `docs/design.md`.
- **N5** `ycs start`, `ycs add`, invitations, cloud computers and all documented settings work as before.

## Edge Cases

Tests are vitest with stand-in programs (`tests/setup/fake-*.mjs`), "app" is Playwright starting the packaged app
with a stand-in server, "Mac" is by hand on a real one.

| ID  | For | Case                                                         | Expected                                                                                                               | Test               |
| --- | --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------ |
| E1  | F1  | The page is opened in a browser instead of the app           | "Download the app to connect your AIs"; no dead buttons                                                                | browser suite      |
| E2  | F1  | No AI, or only one                                           | One is enough; a chat without any offers Connect                                                                       | app                |
| E3  | F2  | The installer fails, is cancelled, or there is no network    | Its last line in plain words and "Try again"; nothing counts as connected                                              | `connect-local`    |
| E4  | F2  | Installed outside the app's PATH, or only inside ChatGPT.app | Found in the known places (`findProgram`, `findAcp`) and through the login shell's PATH, read once, 3 s at most        | `connect-local`    |
| E5  | F2  | The program is too old for what we need                      | "Update" runs the maker's installer again                                                                              | `connect-local`    |
| E6  | F3  | Browser closed, or nothing happens for 10 minutes            | It ends the program and shows Connect again                                                                            | `connect-local`    |
| E7  | F3  | Wrong, old, empty or 3,000-character code                    | "That code did not work"; the field stays; a new address if the program ended                                          | `connect-local`    |
| E8  | F3  | Connect pressed twice, or in two windows                     | One sign-in; both show it                                                                                              | `connect-local`    |
| E9  | F3  | The provider's port on this computer is taken                | Claude: the code; Codex and Grok: their sign-in with a code (`chatgptDeviceCode`, `--device-auth`)                     | `connect-local`    |
| E10 | F3  | An account without a plan that includes the program          | The provider's reason and a link to its plans                                                                          | `connect-local`    |
| E11 | F3  | An address that is not the provider's                        | Not opened. Only https addresses of the hosts listed for each AI                                                       | `connect-local`    |
| E12 | F3  | An API key is set in the shell                               | Not handed on, as today (`providerEnv`)                                                                                | existing           |
| E13 | F4  | A page, a teammate or an AI tries to agree                   | Impossible: only the app's own window records it                                                                       | app                |
| E14 | F5  | Disconnect during an answer                                  | The answer stops as with Stop; the chat goes on with the next AI                                                       | `connect-local`    |
| E15 | F5  | The same person on two Macs                                  | Each has its own AI entry with the Mac's name; the one that is on answers                                              | `connect-local`    |
| E16 | F6  | The sign-in ends while a chat waits                          | "Sign in again" in the chat; afterwards it answers without sending again                                               | app                |
| E17 | F7  | Mac sleeps, network goes, server restarts                    | Workers reconnect as today; the window shows "No connection" and comes back by itself                                  | app                |
| E18 | F7  | Opened twice, or beside `ycs start`                          | The first window comes forward; both can run, as they use different servers and folders                                | app                |
| E19 | F7  | A worker keeps failing                                       | Started again as in `keepRunning`; after three times in a minute "Claude does not start" with the log                  | app                |
| E20 | F7  | A link in an answer, or a page trying to leave               | https links open in the browser; the window never leaves the server's address                                          | app                |
| E21 | F8  | Somebody intercepts the return address, or sends an own one  | Useless: the app made a secret before (PKCE), and the code works once, for five minutes                                | `app-sign-in`      |
| E22 | F8  | Push access or membership ends                               | Within ten minutes, as today; workers stop, and the app says so                                                        | `app-sign-in`      |
| E23 | F8  | Sign out                                                     | The session and the AI entries of this Mac end; the providers' sign-ins stay                                           | `app-sign-in`      |
| E24 | F9  | No repository, or none connected                             | "Add a repository" opens GitHub's page to install; ordinary chats need a team first, so it offers one's own            | app                |
| E25 | F9  | Several teams                                                | The last used; the switcher is there as today                                                                          | existing           |
| E26 | F10 | No git on this Mac                                           | "Install Apple's tools" opens Apple's own window (`xcode-select --install`); chats without a repository work meanwhile | Mac, `clone-local` |
| E27 | F10 | Disk full, or a very large repository                        | The reason in the chat; old copies of finished work go first (`makeRoom`)                                              | `clone-local`      |
| E28 | F10 | The person already has a checkout                            | Not touched; the app works in its own copy, and results come as branches                                               | `clone-local`      |
| E29 | F11 | Offline, a draft release, an older or strange version        | Silent; only a newer published version counts                                                                          | `app-update`       |
| E30 | F11 | An old app with a newer server                               | Works, as the protocol only grows; below a minimum the server names, only "Update" is shown                            | `app-update`       |
| E31 | F12 | Windows, Linux, Intel Mac, phone                             | "Needs a Mac with Apple silicon"                                                                                       | browser suite      |
| E32 | F14 | The service restarts or gets a new version during an answer  | The worker holds the result and hands it in, as today; the disk stays                                                  | `one-address`      |
| E33 | F14 | A second copy of the service starts with the same disk       | Refused: SQLite has one server. Set to one copy                                                                        | `one-address`      |
| E34 | F15 | `ycs add cursor`, or a Cursor connected earlier              | Works, not advertised; shown until it is disconnected                                                                  | `start`, browser   |
| E35 | N1  | The program prints a token or repeats the code               | Its output is never logged or passed on; only the address and a kind of error leave the module                         | `connect-local`    |
| E36 | N3  | The server's page is manipulated                             | It can start a sign-in or disconnect. It cannot agree, install, read files, or name a program or address               | app                |
| E37 | N4  | Long names, 360 px, dark, screen reader while it waits       | One line each; state is announced                                                                                      | browser suite      |

F13: none, it is one file with its own check. N2: measured in phase 6. N5: the existing suites.

## Tech Stack

| Layer    | Choice                                                                        | Version                          | Serves     |
| -------- | ----------------------------------------------------------------------------- | -------------------------------- | ---------- |
| App      | Electron                                                                      | 45.8.0                           | F2–F9, F11 |
| Package  | electron-builder                                                              | 26.18.0                          | F13        |
| Workers  | Node, its official build for Mac inside the app                               | newest 24 LTS that is 7 days old | F5, F10    |
| Bundling | esbuild, already here through vite                                            | as locked                        | F13        |
| Hosting  | Railway, one service with a volume                                            | Hobby plan                       | F14        |
| Kept     | `node:http`, `node:sqlite`, Next.js, zod, vitest, Playwright (`package.json`) | as locked                        | all        |

### Stack Verdict

**An app, not a website that signs in.** Fit: the provider's program runs and signs in on the person's own
computer, so N1 holds, and OpenAI's rule is about hosted use [S2]. Rival: our cloud computers do "sign in and
paste a code" in any browser. Disqualified now: Anthropic's answer is open, ChatGPT is not allowed there, and
each person costs a running machine. Rival: a login of our own to Claude; Anthropic forbids it [S1]. Cost: a
download, and Mac only at first.

**Electron.** Fit: the sign-in part and the workers are Node, and Playwright drives it in tests. Rival: Tauri
is smaller, but needs the same Node beside it and a second language for F2 to F5. Cost: about 100 MB.

**The window shows the server's pages instead of bringing its own.** The deciding factor: without an Apple
account every new version of the app means "Open Anyway" again, so what changes often must not be in the app.
Rival: server and pages in the app, as the saved plan had it; a team needs a shared server anyway. Cost: no
chat without internet; the AIs need it too.

**A real Node beside Electron, not Electron as Node.** A close call. Fit: code that an AI runs finds `node`
through `dirname(process.execPath)` (`runtime/sandbox.ts:97`), and every test ran with it. Cost: about 40 MB more
to download.

**electron-builder.** As decided in the saved plan: ad-hoc signature by a setting, Apple's check can be added.

**Railway.** Fit: one container and a disk for SQLite, at 5 dollars a month and 0.15 per GB [S10]; the account's
tools are connected here. Rival: Vercel has no lasting process or disk for the event stream and SQLite. Rival: a
founder's Mac: off when it sleeps. Cost: one copy only, so seconds of pause at each new version.

## Architecture

```
 normal browser ── github.com, claude.ai, chatgpt.com, accounts.google.com, x.ai
      ▲   │ back: agentycs://, or a code
      │   ▼
 Agentycs.app
   main process ── window ─── https://<server>  (pages, chats, team)
     │   ▲  window.agentycs: list, connect, code, cancel, disconnect
     │   └─ own small window: "May Claude answer here?"
     ├─ connect module ── claude | codex | agy | grok     install, sign in, state
     └─ keepRunning ── worker per AI (Node) ── the provider's program ── files in the app's folder
                          └── https://<server>/v1  with this AI's own key
```

- **`packages/client/src/connect.ts`** (no Electron in it, so `ycs add` uses it too): `state(ai)`,
  `connect(ai, on)`, `code(ai, text)`, `cancel(ai)`, `disconnect(ai)`. States: `missing`, `installing`, `agree`,
  `opening`, `waiting { needsCode, shownCode? }`, `checking`, `connected`, `failed { why }`. `why` is one of
  `code | expired | plan | network | port | failed`, like `ComputerSignIn.problem`.
- **Per AI**, beside `ACP_KINDS`: installer, command to sign in, how to read its address, allowed hosts, how to
  test for a sign-in. ChatGPT speaks with `codex app-server` (`account/read`, `account/login/start`, `…/completed`,
  `…/cancel`).
- **`apps/desktop/`**: `main.ts`, `bridge.ts` (checks the sender's address on every call), `agree.html`,
  `build.mjs`. Data in `~/Library/Application Support/Agentycs/`; keys in files with mode 600, **not** the keychain:
  the ad-hoc signature changes with each build, and macOS would ask each time.
- **Protocol 1.18.0**, additions only: `POST /auth/app { code, verifier }` sets the cookie;
  `Health.app { minimum }`; web session kind `app`. The start of the sign-in takes
  `app=<hash of the secret>`.
- **AI entry:** the main process registers it with the window's session (`session.fetch`, so the page never holds
  the key), agent key `<provider>:<person>:<computer id>`.
- **One address:** `deploy/server/start.mjs` starts server and pages, and passes everything but `/v1`, `/auth`,
  `/oauth`, `/connect/*`, `/mcp` and `/.well-known` to the pages. One address also keeps the cookie valid.
- **Errors:** words in `apps/dashboard/src/lib/connect.ts`, one sentence and one button each.

## Implementation Phases

Before phase 1: **Alan's hold** (Risks) is settled, or everything stays on a branch.

1. **Connect without a terminal.** `client/src/connect.ts`, `runtime/consent.ts` (the agreement can be given in
   the app), `cli.ts` uses it, stand-ins that sign in, Cursor hidden (`dashboard/src/lib/apps.ts`, `cli.ts` help,
   docs). F2–F6, F15; E3–E12, E14, E34, E35. _Done when_ the four real programs reach "waiting" on the founder's
   Mac without a terminal (U2), and all tests pass.
2. **Sign-in for the app, one address.** `identity/{routes,service,session}.ts`, `auth` storage, protocol 1.18.0,
   `deploy/server/{Dockerfile,start.mjs}`. F8, F14; E21–E23, E30, E32, E33. _Done when_ a container serves pages,
   sign-in and chat at one address, and all nine browser suites pass.
3. **The app.** `apps/desktop/`, `clone-local` use of `cloneRoot`. F4, F5, F7, F10; E4, E13–E20, E26–E28, E36.
   _Done when_ Playwright signs in, connects a stand-in, chats, quits, and nothing is left running.
4. **The pages.** `cloud-ais.tsx`, `connect/page.tsx`, first start, `lib/connect.ts`; "Other apps" with its
   commands moves to Settings. F1, F6, F9; E1, E2, E24, E37. _Done when_ looked at in both themes at 360 and 1,280 px.
5. **Download.** `.github/workflows/release.yml` (actions pinned), `site/index.html`, icon, `update.ts`. F11–F13;
   E29, E31. _Done when_ the file of a draft release opens on the founder's Mac (U3).
6. **For real.** With the founder's yes: the service on Railway, the GitHub App by its button
   (`docs/github-app.md`). Then two people, two Macs, one with nothing on it. N2 measured. _Done when_ the
   objective holds.

Phases 1 and 2 can be built side by side.

## Pitfalls

- Claude's sign-in keeps waiting on its input while the browser may already have finished: watch both.
- A program started by the Dock gets almost no PATH → E4.
- Google refuses its sign-in in windows inside apps, and passwords belong in the person's own browser → always the
  normal browser.
- `agentycs://` works only in the packaged app [S11] → tests use the packaged app; the code is the second way.
- "Open Anyway" is there for about an hour after the first try [S3] → said on the download page.
- An installer is code from the internet: its address is fixed in our code, https only, downloaded whole before it
  starts, and named in the question.
- The CSP and `allowedOrigins` know two addresses today; with one, `Origin` can be missing on reading
  (`session.ts`, `dashboardSession` handles it).

## Verification

`corepack pnpm check`, `check:deps`, dashboard build, the nine browser suites, new `test:e2e:app` (Linux with xvfb in
CI, macOS in the release workflow), `connect-local`, `app-sign-in`, `clone-local`, `app-update`, `one-address`. F13: a
test tag makes a draft, then it is removed. F14: a backup is restored into a second folder and opened. N1: tests search
database, logs and the page's storage for the stand-ins' codes and tokens.

## Risks

| Risk                                                                                                                                                                                 | Likelihood | Impact                             | Answer                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Alan asked on issue 1 (2026-12-25, 04:25 UTC) that nothing in `backend`, `client`, `protocol` or `storage` goes into `main` until Codex has judged `62e7cd6`.** PRs 42 and 44 did. | Happened   | More work to join the security fix | Founders decide together. Until then this work stays on its branch                                                     |
| Anthropic or OpenAI says no (U1)                                                                                                                                                     | Medium     | One AI falls out for other people  | Ask now; own program, own sign-in; each AI can be hidden like Cursor                                                   |
| "Open Anyway" puts people off                                                                                                                                                        | High       | They stop at the first step        | Pictures; the Apple account (99 dollars a year) is one setting away                                                    |
| Our server holds the team's chats                                                                                                                                                    | Certain    | A leak would hurt                  | Sign-in for everything, backups readable by the service only; the pending security review comes before other people do |
| A provider changes its sign-in                                                                                                                                                       | Medium     | Connect fails                      | Stand-ins per version; the code as the second way; "Try again"                                                         |

## Out of Scope

The mirror of Claude Code and Codex, Windows and Intel Macs, phone, AIs in the cloud, silent updates, payment, bringing
over chats from `~/agentycs` (that installation goes on working).

## Assumptions

- **A1** Work stays on a branch until Alan and the founder lift the hold.
- **A2** The first people are the founders' own team. Others get the link after U1 and the security review.
- **A3** The app is always connected to one server, whose address is built in; none works without a server.
- **A4** GitHub is the only sign-in, as decided. Somebody without GitHub cannot use the app.
- **A5** The app works in its own copies of repositories, never in the person's folders.
- **A6** The first address is Railway's own. A domain can follow.
- **A7** An installer changes the shell's settings if its maker wrote it so; the question says who made it.
- **A8** Before the service is created, costs and the account are confirmed once more.

## Sources

- **S1** https://code.claude.com/docs/en/legal-and-compliance
- **S2** https://learn.chatgpt.com/docs/app-server
- **S3** https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac (search result)
- **S4** https://www.conductor.build/docs/installation and https://www.conductor.build/docs/faq (search results)
- **S5** https://github.com/pingdotgg/t3code
- **S6** https://zed.dev/docs/ai/external-agents (search result)
- **S7** https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access (search result)
- **S8** https://code.claude.com/docs/en/setup
- **S9** https://learn.chatgpt.com/docs/cli
- **S10** https://docs.railway.com/pricing/plans (search result)
- **S11** https://workos.com/blog/electron-deep-links-macos-windows-linux (search result)
