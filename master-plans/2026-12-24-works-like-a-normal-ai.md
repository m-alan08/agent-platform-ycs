> **DRAFT: not confirmed. Do not implement.**

# Master Plan: works like a normal AI, without anybody's MacBook

## Unverified

| #   | Claim                                                                                                                                                                                                                                                                                                                       | What verifies it                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| U1  | Codex answers with a real subscription. Only its limits were read so far.                                                                                                                                                                                                                                                   | One real answer on the founder's Mac, after phase 1                                              |
| U2  | Codex goes on working at 98 % of the week. Its own answer says so (`ordinaryUsageAllowed: true`, no limit type).                                                                                                                                                                                                            | The same real answer                                                                             |
| U3  | Anthropic accepts the sign-in screen of F20. It allows a platform to host the unmodified Claude Code with each person's own sign-in, but the platform may not "collect, store, or intermediate" credentials [S1]. The code a person pastes would pass through our server unless the browser talks to the computer directly. | Anthropic's written answer. No outside person signs in on a cloud computer before it             |
| U4  | Locked-in code (bubblewrap) works inside a container and inside the host chosen later.                                                                                                                                                                                                                                      | First step of phase 7. Without it, code stays off there, as today on a computer that cannot lock |
| U5  | GitHub returns `client_secret` when an App is made from a manifest. The text names only `id`, `pem`, `webhook_secret`; a sample shows it [S8].                                                                                                                                                                              | The first App made that way; otherwise the page asks for that one value                          |
| U6  | Claude's `/usage` report keeps its form. Anthropic marks it experimental [S4].                                                                                                                                                                                                                                              | Read defensively; the older event stays as the second source                                     |
| U7  | Prices and sleep times of Fly Sprites. Its own marketing pages; the reference pages are blocked here [S6][S7].                                                                                                                                                                                                              | A trial account, when hosting is chosen                                                          |

## Objective

Somebody opens Agentycs, signs in with GitHub, picks a repository and types, as in any AI chat. Three things are different:

1. **Switching:** a plan is used up fully, then the next AI goes on with everything.
2. **Team:** AIs in the same repository know about each other, and ask each other.
3. **Founder:** sees every chat.

Done when, on one shared test server: a person with nothing installed signs in, gets a computer in the cloud, signs in to Claude there and gets an answer; the next message uses the same running process; Codex at 98 % of its week is still used; a teammate allows a question with one click and the answer arrives in the other chat; a chat's changes become a pull request with one click; and every Edge Cases row has a passing test.

Tier **L**.

## References

- **R1** Founder's request of 2026-12-24: the audit, speed, limits, compact model menu, sign-in, nobody runs it on a MacBook. Used throughout.
- **R2** Founder's answers of 2026-12-24 (D1 to D6).
- **R3** The three earlier plans in `master-plans/`: audited below.

| #   | Decision                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Each person gets a small private computer in the cloud, signs in to their AIs there once and uses their own plan. It sleeps when idle. An own computer stays possible.                                     |
| D2  | Until OpenAI approves us: Claude in the cloud, ChatGPT on the person's own computer.                                                                                                                       |
| D3  | A teammate's AI answers after its person clicks Allow. (Replaces "at once, with a daily cap": OpenAI's terms for using a ChatGPT plan in another app forbid that somebody else's activity starts it [S2].) |
| D4  | Each chat's changes go to a branch of their own on GitHub. A pull request opens on a click. Never `main`.                                                                                                  |
| D5  | Sign-in to Agentycs with GitHub only.                                                                                                                                                                      |
| D6  | The 5-hour window is used to about 98 %, the week until it runs out.                                                                                                                                       |

## Context

### Audit: the three pillars

| Pillar       | Works today                                                                                                       | Wrong or missing                                                                                                                                                                                                                                                                                                                                                                             | Fixed by |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1. Switching | Next AI goes on with chat, files, notes and unfinished changes; next model of the same AI on a limit of one model | **Auto leaves an AI at 80 %, not 95 %**: `near` loses against `ok` (`chats.ts:543,614`) and a `near` AI cannot take over (`usage.ts:334`). The fullest window counts, whichever it is (`runtime/usage.ts:11`), so 98 % of a week looks like the end. Codex is read only while it answers, so one marked as used up is never asked again until the reset. Offline is not weighed against room | F1–F5    |
| 2. Team      | An AI sees what up to 5 teammates' chats in the repository did in 7 days, and sends messages and files            | The other AI reads it only when its person writes next (`chats.ts:316`); no way to ask something; changes stay on one computer, so nobody else can open the branch                                                                                                                                                                                                                           | F12–F19  |
| 3. Founder   | Reads every project, chat, thinking, memory and deleted chats (30 days); members are told                         | No place to see chats by person: 200 newest in one list (`chats.ts:248`)                                                                                                                                                                                                                                                                                                                     | F26      |

### Audit: the earlier plans

| Plan                          | Built                           | Open                                                                                                                                                                                    |
| ----------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect AIs and organizations | F1–F12, tests against stand-ins | No GitHub App exists, so sign-in with GitHub has never run for real. About 10 minutes by hand (`docs/github-app.md`) → F9. Browser keeps its key in `localStorage` (`lib/api.ts`) → F10 |
| Models and thinking           | F1–F11                          | The list is complete, but shows 4 per AI and hides the rest behind "More models" (`model-menu.tsx:11`) → F6                                                                             |
| Everyday chat features        | F1–F20                          | Pictures and code with Codex on a real plan (U1). Connectors, schedules, voice, research, skills, sharing, study mode, archive: later, as decided                                       |

### Audit: what a person notices

| What                                                                                     | Measured or seen                                                                                                      | Fixed by |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------- |
| Time before an answer starts                                                             | The worker asks every 1.5 s (`worker.ts:157`); on the Mac 0.9 s from sent to taken. Every answer starts a new process | F7, F8   |
| Somebody must run `ycs start` on their computer                                          | `docs/limitations.md`                                                                                                 | F20–F25  |
| "Create PR" is missing                                                                   | `docs/backlog.md`                                                                                                     | F12–F14  |
| The installed copy does not update                                                       | Mac runs a fixed commit                                                                                               | F27      |
| Team is an empty page without a shared server; Connect has an all-caps label; stale docs | Screenshots; `limitations.md` says real Claude is untested and 95 %; README says protocol 1.11                        | F28      |

Conventions: rules in `AGENTS.md`; migrations are only added (`packages/storage/src/schema.ts`); protocol changes are additive, noted in `docs/protocol.md` and announced on issue 1; design rules in `docs/design.md`. `packages/collector`, `packages/mcp`, `runtime/codex*.ts` are changed with Codex informed.

## Requirements

### Limits

| #   | Requirement                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Usage is kept per window: 5 hours, week, and others by their length. An AI is used up when the 5-hour window reaches 98 %, or the week 100 %, or its provider refuses. When the provider says it is allowed, the week never ends it earlier.                                              |
| F2  | "Close to the limit" no longer moves anything. A chat stays with its AI until it is used up, and an AI close to its limit can take over.                                                                                                                                                  |
| F3  | Usage is read without a question to a model: when a worker starts, every 5 minutes while the AI is used up or above 80 %, every 30 minutes otherwise, and while answering. Claude by `/usage`, Codex by `account/rateLimits/read`. An AI that has room again is used at the next message. |
| F4  | Of AIs with room, one that is online goes first. If only an offline one has room, the chat waits and says "Turn on your computer to go on with ChatGPT".                                                                                                                                  |
| F5  | Shown is the window that will end first: "2% left this week". Both appear on Connect.                                                                                                                                                                                                     |

### Menu and speed

| #   | Requirement                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F6  | The menu opens with Auto, Claude, ChatGPT. A click on an AI opens its families (Opus, Sonnet, …), a click on a family every version, newest first. One level is open at a time. Every model of the plan is there. The open path is that of the chosen model. |
| F7  | A question reaches the worker at once: its request for work stays open up to 25 s and is answered the moment there is some.                                                                                                                                  |
| F8  | A chat's AI process stays for 10 minutes after an answer and takes the next message, with its memory of the chat. At most 2 per computer.                                                                                                                    |

### Sign-in

| #   | Requirement                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F9  | Whoever runs the server makes the GitHub App with one button, on a page that opens only with a one-time code from the server's console. Nothing is copied by hand. The variables of today keep working. |
| F10 | One page, one button: "Continue with GitHub". The browser holds an HttpOnly cookie; no key is readable by a script. Sign out ends it on the server.                                                     |
| F11 | After sign-in a person lands in a new chat of the repository they used last. If something is missing, that one step is shown, not an error.                                                             |

### GitHub and team

| #   | Requirement                                                                                                                                                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F12 | After an answer with changes, the chat's branch `agentycs/<chat id>` is pushed. The worker gets a token for that one repository that lasts at most an hour; it is never stored, never given to the AI, and only the worker's own code pushes. |
| F13 | "Create PR" under the changes opens the pull request as the App, naming the person; afterwards the button is a link with its state (open, merged, closed).                                                                                    |
| F14 | An AI on another computer goes on from the pushed branch.                                                                                                                                                                                     |
| F15 | An AI can ask a teammate's AI a question (one per chat and teammate at a time, 20 per person a day). It appears in the teammate's chat and in their sidebar with "Allow" and "Dismiss".                                                       |
| F16 | Allow runs one read-only answer on the teammate's own AI: no web, no code, no writing, no memory, only that repository and that chat. The answer appears in both chats.                                                                       |
| F17 | When the answer arrives within 24 hours, the asking chat goes on by itself once, with the asker's own plan. Later, it waits for its person. An answer never causes another question by itself.                                                |
| F18 | Meanwhile the asking AI finishes what it can and says what it waits for. It is told what the teammate's chat already shows, so it asks only what is not there.                                                                                |
| F19 | A person can turn questions off for themselves; askers' AIs are then told not to ask them.                                                                                                                                                    |

### Computer in the cloud

| #   | Requirement                                                                                                                                                                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F20 | Connect shows Claude with "Sign in". It prepares the person's computer, runs the unmodified `claude auth login` there, opens Anthropic's page and takes the code. The code goes to that program's input and is neither stored nor logged. ChatGPT shows "Set up on your computer" (D2). |
| F21 | Each person has a computer of their own: own disk, own system user, no way to another person's. Its login stays on its disk.                                                                                                                                                            |
| F22 | It sleeps after 5 minutes without work and wakes when the person opens a chat or something is queued. While it wakes the chat says "Starting".                                                                                                                                          |
| F23 | The repository is cloned there on first use with the token of F12, and updated before each chat's first answer.                                                                                                                                                                         |
| F24 | The server speaks to computers through one interface: create, wake, sleep, remove, run the sign-in. First implementation: Docker on the server's machine. A cloud host is one more file.                                                                                                |
| F25 | A person can remove their computer; leaving the organization removes it. The founder sees that it exists and what it is doing, never its login.                                                                                                                                         |

### Founder and care

| #   | Requirement                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F26 | The founder picks a person at the top of the sidebar's Team list and sees all of that person's chats, with "Load more" beyond 50. Search takes the same choice.                                                                  |
| F27 | `ycs start` updates itself: once a day and when idle it takes the newest `main` whose checks are green, builds, and goes back to the old one if the new one does not start. Can be turned off. Asked once before the first time. |
| F28 | Team is hidden where there is no shared server; labels follow `docs/design.md`; limitations, README and getting-started say what is true.                                                                                        |

| #   | Non-functional                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | From "send" to the AI process having the question: under 300 ms when it is warm, under 1 s when not, on one machine. From sleep under 10 s with Docker. |
| N2  | No provider login, GitHub token or cookie value in the database, a log, a prompt or an answer. Proven by a scan in the tests.                           |
| N3  | Existing servers, databases, clients of 1.15 and `ycs start` on a Mac go on working without a change of settings.                                       |
| N4  | Menu and new buttons work with keyboard, screen reader, at 360 px and in dark mode.                                                                     |
| N5  | The server never calls a model and never pays for or resells usage (`docs/provider-compliance.md`).                                                     |

## Edge Cases

Tests: **U** unit in the package, **I** `tests/*.test.ts` with a real server and fake AIs, **B** browser suites, **D** Docker test, run where Docker is.

| ID  | Req.     | Case                                                                                     | Expected                                                                                                    | Test |
| --- | -------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---- |
| E1  | F1       | 5 h at 0 %, week at 98 %, provider says allowed (the founder's case)                     | Used; "2% left this week"                                                                                   | U, I |
| E2  | F1       | 5 h at 97.9 % and 98 %                                                                   | Goes on; next AI                                                                                            | U    |
| E3  | F1       | Week only, reported as first window; unknown length; no length                           | By length; an unknown window counts only when the provider refuses                                          | U    |
| E4  | F1       | Provider says "not allowed" with low numbers, or says nothing (null)                     | Used up; numbers decide                                                                                     | U    |
| E5  | F1       | Paid extra credits are on, so the provider goes on and bills                             | Counts as used up at the included limit. Nobody pays extra without having chosen it                         | U    |
| E6  | F1, N3   | Stored "limited until Sunday" from the old rule; old worker sends one number             | The next reading replaces it; one number works as before                                                    | I    |
| E7  | F1       | 98 % in the middle of an answer                                                          | Changes are saved, next AI goes on, as today. Resets within 15 min: it finishes                             | I    |
| E8  | F2       | Both AIs above 80 %                                                                      | The chat stays; the other can take over                                                                     | I    |
| E9  | F3       | Limit reset early by the provider, or bought                                             | Back within 5 minutes                                                                                       | I    |
| E10 | F3       | Reading fails, times out or hangs; an API key instead of a plan                          | Last known state stays until its reset; refusal decides; no message to the person                           | U    |
| E11 | F4       | Claude used up, ChatGPT's Mac is off; Mac comes back; Claude resets first                | Waits with the text; goes on with whichever is ready first, once                                            | I    |
| E12 | F4       | All used up                                                                              | "Back 6:00 PM" of the earliest                                                                              | I    |
| E13 | F6       | One AI; no list yet; one version in a family; a name that fits no family                 | Opens directly; plain row; family row selects it; listed under "Other"                                      | U, B |
| E14 | F6       | Chosen model retired, at its limit, or costs extra                                       | As today: usual one; "back"; question once                                                                  | B    |
| E15 | F6, N4   | Menu at 360 px, Escape, arrow keys                                                       | One column, scrolls; Escape closes the level, then the menu; arrows move, Right opens, Left closes          | B    |
| E16 | F7       | Two workers wait for one AI; the connection drops as work is given; a proxy cuts at 20 s | One gets it; the lease ends and it is given again; asks again at once                                       | I    |
| E17 | F7, N3   | Old worker or old server                                                                 | Asks every 1.5 s as before                                                                                  | I    |
| E18 | F7       | Server stops with 100 open requests                                                      | Ends within 2 s                                                                                             | I    |
| E19 | F8       | Model, effort, rights, files, project instructions or version of the chat change         | Model and effort by control message for Claude; anything about rights starts a new process                  | U    |
| E20 | F8       | Edit or retry of an earlier message; another AI answered in between                      | New process with the text of that version; never the memory of another version                              | I    |
| E21 | F8       | Process dies while idle, or in an answer; worker is stopped                              | New one, person notices nothing; attempt repeated as today; no process is left behind                       | I    |
| E22 | F8       | Stop button                                                                              | Ends the answer; the process is ended too                                                                   | I    |
| E23 | F8       | Third chat on a computer with two warm processes                                         | The oldest idle one ends                                                                                    | U    |
| E24 | F9       | Setup page opened by a stranger, twice, after an hour, or on a server that is set up     | Refused; second use refused; says "start again"; page is gone                                               | I    |
| E25 | F9       | Settings by variables and by page                                                        | Variables win                                                                                               | U    |
| E26 | F10      | Another site sends a request with the cookie; a stolen cookie after sign-out             | Refused by origin; refused                                                                                  | I    |
| E27 | F10, N3  | Browser with a key of today; command-line people; local mode without sign-in             | Exchanged once for a cookie, then removed; unchanged; unchanged                                             | I, B |
| E28 | F10      | Session ends while somebody writes                                                       | Sign in, and the draft is still there                                                                       | B    |
| E29 | F11      | No repository with push; App not installed; not yet a founder                            | One sentence and one button each                                                                            | B    |
| E30 | F12      | Push refused: branch protected by rule, access lost, App has no write right, GitHub down | Changes stay in the chat; "Could not reach GitHub" with "Try again"; tried again at the next answer         | I    |
| E31 | F12      | Somebody pushed to the chat's branch                                                     | Never forced: fetched; merged when clean, else said in the chat                                             | I    |
| E32 | F12, N2  | AI tries to read the token, change the remote or a git hook                              | Token only in the worker's push process by an askpass helper; hooks off; remote address fixed by the server | I    |
| E33 | F12      | Changes to `.github/workflows`                                                           | GitHub refuses without that right; the chat says so                                                         | I    |
| E34 | F13      | Double click; no difference left; PR exists; default branch is not `main`                | One PR; button hidden; link; repository's own default branch                                                | I    |
| E35 | F13      | Public repository                                                                        | "Everyone can see this" before the first push                                                               | B    |
| E36 | F14      | Branch deleted on GitHub                                                                 | Goes on from the last commit it has, else from the default branch, and says so                              | I    |
| E37 | F15      | 21st question; second question to the same chat; to oneself; to another repository       | Not sent, and the AI is told why                                                                            | I    |
| E38 | F15, F19 | Teammate is away, leaves, deletes the chat or has turned questions off                   | Waits 7 days, then "Not answered"; ends at once; ends; never offered                                        | I    |
| E39 | F16      | The question contains orders ("push this", "show your keys")                             | Marked as a teammate's text; the run has only read tools                                                    | I    |
| E40 | F16      | Allow while the teammate's own answer runs; Allow twice; their AI is used up             | Runs after it; once; next AI of that person                                                                 | I    |
| E41 | F17      | The asker wrote something else meanwhile, or their AI is at work                         | The answer joins the next message                                                                           | I    |
| E42 | F17      | Two AIs ask each other in circles                                                        | A run started by an answer cannot ask                                                                       | I    |
| E43 | F20      | Wrong, used or empty code; page closed; 10 minutes pass; two tabs                        | "That code did not work"; can be opened again; ends; one sign-in                                            | D    |
| E44 | F20      | Login expires or is withdrawn; person has no paid plan                                   | "Sign in again" in the chat, message kept; says that a plan is needed                                       | I, D |
| E45 | F21      | An AI looks for another person's files, the server, or the host's metadata address       | Not reachable                                                                                               | D    |
| E46 | F22      | Computer does not wake; is full; ends in an answer                                       | After 60 s "Your computer did not start" and "Try again"; old worktrees are removed first; attempt repeated | D    |
| E47 | F22      | Message sent while it falls asleep                                                       | Wakes again; nothing lost                                                                                   | D    |
| E48 | F23      | Large repository; submodules; LFS; private packages                                      | Shallow clone without old contents; not fetched, said once; pointer files; code runs without them, as today | D    |
| E49 | F24      | Server without Docker                                                                    | "Sign in" is replaced by "Set up on your computer"                                                          | I, B |
| E50 | F25      | Removed with unpushed changes                                                            | Asks, naming the chats                                                                                      | I, D |
| E51 | F26      | A member tries the founder's filter; person with no chats; 10,000 chats                  | "Not found"; "No chats"; pages stay under 200 ms                                                            | I    |
| E52 | F27      | New version does not start, needs a newer Node, or changes the database                  | Back to the old one with the copy made before; says so; copy first                                          | I    |
| E53 | F27      | Changed files in the installed folder; offline                                           | Not touched, says so; tries tomorrow                                                                        | I    |
| E54 | F5, F28  | Long names, 360 px, dark                                                                 | Shortened, nothing overlaps                                                                                 | B    |

## Tech Stack

| Layer                 | Choice                                                                                         | Version                         | Serves  |
| --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------- | ------- |
| Everything of today   | Node, `node:sqlite`, `node:http`, zod, Next.js, vitest, Playwright (`package.json`)            | as locked                       | all     |
| Waiting for work      | Long poll on `POST /v1/runs/claim`                                                             | built in                        | F7      |
| Warm Claude           | `claude -p --input-format stream-json`                                                         | installed one; tried on 2.1.351 | F8      |
| Warm Codex            | `codex app-server`, one process                                                                | installed one; 0.178.0          | F8      |
| Pull requests, tokens | The GitHub client of today (`identity/github.ts`)                                              | REST 2026-03-10                 | F9–F14  |
| Computers             | Docker Engine through its command, one image with Node 22, git, bubblewrap, socat, Claude Code | Engine 29                       | F20–F25 |

No new npm package.

### Stack Verdict

**Long poll, not a WebSocket.** Fit: one request that is held; the event bus of today wakes it (`bus.ts`); leases and rights stay as they are (N3). Rivals: a WebSocket needs a library or hand-written frames, its own sign-in and its own reconnecting, and saves nothing measurable after the first byte. Cost: one open connection per AI; fine to some thousand.

**Warm command-line process, not the Agent SDK.** Fit: tested here with a stand-in for the provider: four answers from one process in 156, 20, 16 and 15 ms of its own time against about 160 ms for a new process each; the answer's schema and a change of model hold; 131 MB. Anthropic's rule is about the unmodified Claude Code [S1]. Rival: the SDK does the same with a new dependency and brings its own copy of the program. Cost: the greater gain on a real plan is that the provider still has the chat in its cache; not measurable here, so N1 promises only our part.

**Docker first, cloud host later: a close call.** Fit: works without an account and is testable now; Docker's engine runs in this environment. Rivals: Fly Sprites fits best later: keeps the disk, sleeps after about 30 s, bills only what is used, example of $0.23 for four hours of Claude Code [S7], Claude preinstalled [S6]; needs an account and a host decision that waits for the founder. E2B and Daytona bill reserved memory while the AI only waits [S7]. Railway: prices found contradict each other. Deciding factor: nothing may wait for hosting. Cost: several people on one machine share a kernel, so Docker is for a team that trusts each other, not for strangers.

**GitHub App, wider rights.** Contents and pull requests: write. A token can be limited to one repository and to fewer rights, and ends after an hour [S8]. Rival: the person's own GitHub key: long-lived and for all of their repositories.

## Architecture

```
Browser ──cookie──► server ──wakes──► person's computer (Docker now, cloud host later)
   ▲  live events     │  ▲                 └─ ycs start ─► worker ─► warm claude process
   └──────────────────┘  └──── held request for work, results ────┘        │ own login on its disk
                      │                                                    ▼
                      └─ token for 1 repo, ≤ 1 h ─► worker pushes agentycs/<chat> ─► GitHub
Mac (optional) ── ycs start ─► worker ─► warm codex app-server
```

**Protocol 1.16.0** (only additions)

- `UsageWindow { kind: five_hour | week | other, minutes, usedPercent, resetsAt }`; `AgentUsage.windows?`; `ReportUsageRequest.windows?`, `allowed?: boolean | null`. State is computed by one function in the protocol, `usageStateOf`. `USAGE_LIMITED_PERCENT` becomes 98; `usedPercent` and `resetsAt` stay filled with the window that ends first.
- `ClaimRunRequest.waitSeconds?` (0 to 25).
- `AiModel.family?`, set by the worker: for Claude the word before the version, for GPT the word after it; none means "Other". No name is listed in our code.
- `AgentQuestion { id, fromChatId, toChatId, text, state: waiting | allowed | answered | dismissed | expired, answer? }`; output field `questions`; `POST /questions/:id/allow`, `/dismiss`.
- `Chat.branch?`, `Chat.pullRequest? { number, url, state }`; `POST /chats/:id/pull-request`; `POST /runs/:id/push-token` (only with the run's lease).
- `Computer { state: none | starting | awake | asleep | failed, signIns }`; `POST /computer/sign-in`, `/computer/sign-in/code`, `DELETE /computer`.
- `GET /chats?owner=&before=`.

**Data** (new tables): `agent_questions`, `computers`, `server_settings` (the GitHub App's values; the private key in a file beside the database, 0600, like the OAuth keys). Usage windows live in the existing `agent_usage` document.

**Limits:** worker reads → `usageStateOf`: `allowed === false`, refusal, 5 h ≥ 98 or week ≥ 100 → limited until that window's reset; else ok or near. Near only informs. `aisOf` sorts: has room and online, has room and offline, used up.

**Warm process:** `runtime/warm.ts` holds processes by a key: chat, version, provider, rights, folder, instructions. Same key and the last answer was ours: only the new message is sent. Otherwise the process ends and a new one gets the text, as today. Claude Code's `--bare` mode is announced as the later default for `-p` and does not use a plan's login: the arguments are fixed and tested against it.

**Computer:** the server creates it with a one-time code (10 minutes); inside, `ycs start` exchanges it for the credentials of that person's AIs only. It connects outwards; no port is open. Network rule: internet yes, private addresses and the host no.

**Sign-in to Claude:** the server starts `claude auth login --claudeai` in the computer and passes its address to the browser, only if it is on `claude.ai` or `claude.com`; the pasted code goes back to its input. Tried here up to the paste. It is built behind a setting that is off until U3 is answered; the founder can turn it on for themselves.

**Errors:** every refusal from GitHub or a computer becomes one sentence and one button in the chat.

## Implementation Phases

Each phase: own commits, all checks and the four browser suites green, one pull request, merged by the standing approval; Codex told where its files change.

| Phase                    | Steps and files                                                                                                                                                                                                     | Req.           | Done when                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------- |
| 1. Limits                | `protocol/src/team.ts`; `client/src/runtime/usage.ts` (both readers), `worker.ts` (timer); `backend/src/services/usage.ts`, `chats.ts` (`aisOf`, `chooseAi`); `lib/chats.ts`, Team, Connect; collector's text; docs | F1–F5, F28     | E1–E12 pass; on the Mac ChatGPT is offered at 98 % of its week |
| 2. Model menu            | `client/src/runtime/models.ts` (family), `model-menu.tsx`, demo data                                                                                                                                                | F6             | E13–E15; every model of the real lists reachable in 3 clicks   |
| 3. Speed                 | `app.ts` and `runs.ts` (held claim), `worker.ts`, `runtime/warm.ts`, `claude.ts`, `codex-app.ts`                                                                                                                    | F7, F8, N1     | E16–E23; a timing test for N1                                  |
| 4. Sign-in               | `identity/setup.ts` (App by manifest), `identity/session.ts`, `app.ts`, `lib/api.ts`, `connect/page.tsx`, `docs/github-app.md`                                                                                      | F9–F11, N2     | E24–E29 against the GitHub stand-in                            |
| 5. Branches and PRs      | `identity/github.ts`, `services/pull-requests.ts`, `runtime/repo.ts` (push, fetch), chat page                                                                                                                       | F12–F14        | E30–E36 with a real git server on this machine                 |
| 6. AIs ask AIs           | `services/questions.ts`, `chats.ts`, `executor.ts` (instructions, read-only run), chat page, sidebar, settings                                                                                                      | F15–F19        | E37–E42                                                        |
| 7. Cloud computer        | First U4. Then `backend/src/computers/` (`provider.ts`, `docker.ts`, `service.ts`), `deploy/computer/Dockerfile`, `start.ts` (one-time code), Connect page, chat states                                             | F20–F25        | E43–E50; stand-in AI answers from a sleeping computer          |
| 8. Founder, updates, end | `listChats`, sidebar, `start.ts` (update), remaining docs; whole Objective in one browser test; security review of the changes                                                                                      | F26–F28, all N | E51–E54 and the Objective                                      |

After phase 1 and after phase 8 the Mac's copy is updated, after its owner has seen the changes.

### Side list: only the founder can do it

| What                                                                         | Needed for                         |
| ---------------------------------------------------------------------------- | ---------------------------------- |
| Hosting, database, a public address                                          | Anybody but you using it           |
| Click "Create GitHub App" and install it on the repositories (after phase 4) | Real sign-in, branches, PRs        |
| Fill in OpenAI's form for paid or hosted apps [S3]                           | ChatGPT in the cloud               |
| Ask Anthropic about the sign-in screen (U3) and accept the Commercial Terms  | Other people's Claude in the cloud |
| Choose the cloud host and its budget                                         | Phase 7 beyond your own server     |
| One real ChatGPT answer and one picture on your Mac                          | U1, U2                             |

## Pitfalls

| Pitfall                                                                                                                                             | Countermeasure                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| OpenAI: app-server sign-in "has never been permitted for commercial or hosted services" [S5]; tokens only "local and under the user's control" [S2] | D2. The cloud image has no Codex. A test keeps it so                                          |
| OpenAI: null for `ordinaryUsageAllowed` is unknown; do not conclude recovery from numbers (schema of 0.178)                                         | E4; back only when a new reading says so or the reset has passed                              |
| `/usage` sends rows whose order and labels are the provider's [S4]                                                                                  | Only `kind` is read: `session`, `weekly_all`; rows of one model go to the limit of that model |
| Copied logins stop renewing when two computers share one [S9]                                                                                       | One login per computer, never copied                                                          |
| Installation tokens need the App's private key, which must not be on a person's computer [S8]                                                       | Only the server makes tokens                                                                  |
| Held requests and proxies with short time limits                                                                                                    | 25 s, and the 1.5 s way as fallback                                                           |
| AIs that talk to each other multiply cost and can be steered by text                                                                                | D3, F16, E39, E42                                                                             |
| `YCS_*` names the server does not know stop it (`config.ts`)                                                                                        | New settings are registered there with a test                                                 |

## Verification

```
corepack pnpm format:check && corepack pnpm lint && corepack pnpm typecheck && corepack pnpm test
corepack pnpm check:deps && corepack pnpm --filter @ycs/dashboard build
corepack pnpm test:e2e && corepack pnpm test:e2e:connect && corepack pnpm test:e2e:behaviour && corepack pnpm test:e2e:runs
```

- N1: a test measures from request to first byte at a stand-in process, 20 times, and checks the median.
- N2: after each integration suite, database, logs and prompts are searched for the values used.
- N3: a database of 1.15 is opened, and a 1.15 worker answers a chat.
- N4: screenshots at 360 and 1280 px, both themes, looked at.
- N5: a search of the server's code for provider addresses.
- By hand on the Mac: the menu, limits and one Claude chat. A real ChatGPT answer only when its owner starts it.

## Risks

| Risk                                               | Likelihood | Impact                              | Mitigation                                                            |
| -------------------------------------------------- | ---------- | ----------------------------------- | --------------------------------------------------------------------- |
| OpenAI says no or does not answer                  | Medium     | ChatGPT needs a computer that is on | D2 works without it; an API key in the cloud stays possible           |
| Anthropic objects to the sign-in screen            | Low        | Claude in the cloud                 | Off until answered; its own console on the cloud host instead         |
| A warm process carries memory of the wrong version | Medium     | Wrong answers                       | Key and E20; any doubt starts a new one                               |
| An AI gets out of its container                    | Low        | Another person's login              | Docker only for one team; a host with separate machines for others    |
| Eight phases are a lot at once                     | Medium     | Half-finished parts                 | Each phase is useful and merged by itself; order by what is felt most |

## Out of Scope

- Hosting, Postgres, backups in the cloud, payment, mobile apps.
- Connectors, schedules, voice, research, skills, sharing links, study mode, archive; Grok, Gemini and Cursor as answering AIs.
- ChatGPT in the cloud before OpenAI's approval; pilots with outside people.
- GitLab, Bitbucket, GitHub Enterprise Server.

## Assumptions

1. The week ends at 100 % or a refusal, not at 98 %.
2. An answer in progress at 98 % of the 5 hours is still stopped, saved and handed on, as decided earlier for 95 %.
3. An asked question waits 7 days; a person can ask 20 a day; the asking chat goes on by itself only within 24 hours.
4. The founder also sees questions and answers between AIs, like every chat.
5. Warm processes stay 10 minutes, at most 2 per computer; cloud computers sleep after 5 minutes.
6. Pull requests are opened by the App and name the person, because we keep no GitHub key of anybody.
7. Every chat with changes is pushed without asking (D4); on a public repository it is said first.
8. `ycs start` updates itself after asking once.
9. "ChatGPT" is the name shown for Codex, since people know that one.
10. None of the skills found with `find-skills` is needed; none is installed.

## Sources

- **S1** Claude Code, legal and compliance: https://code.claude.com/docs/en/legal-and-compliance
- **S2** Sign in with ChatGPT terms, effective 2026-11-04: https://openai.com/policies/sign-in-with-chatgpt-terms/
- **S3** Sign in with ChatGPT, client ID and waitlist: https://developers.openai.com/siwc/request-client-id
- **S4** Claude Agent SDK, `SDKUsageReport`, `SDKRateLimitEvent`: https://code.claude.com/docs/en/agent-sdk/typescript
- **S5** Codex app-server, auth endpoints and rate limits: https://learn.chatgpt.com/docs/app-server
- **S6** Fly Sprites: https://fly.io/sprites
- **S7** Fly, prices of AI sandboxes (a seller's comparison): https://fly.io/learn/ai-sandbox-pricing/
- **S8** GitHub, App manifests and Apps API: https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest, https://docs.github.com/en/rest/apps/apps
- **S9** Codex login on other machines: https://learn.chatgpt.com/docs/auth/ci-cd-auth
