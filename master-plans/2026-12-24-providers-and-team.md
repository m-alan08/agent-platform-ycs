# Master Plan: more AIs, and a team part that really works

## Unverified

| Claim                                                                             | What verifies it                                                                                             |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Grok Build accepts a Cursor plan or an X Premium plan over its connection         | Phase 4, the person signs in on the Mac                                                                      |
| Event details of `agy acp` and `grok agent stdio` for limits, models and thinking | Phase 4, step 1: one recorded conversation each, kept as a test fixture without personal data                |
| How much of the Google plan is left can be read from `/usage`                     | Phase 4, step 1. If not: the limit is noticed when Google refuses                                            |
| `agy --sandbox` blocks home, other chats and the network on this Mac over ACP     | Phase 4, step 2: the attacks of `tests/sandbox.test.ts`                                                      |
| x.ai's usage policy on local tools (its page refuses automated readers)           | A person reads https://x.ai/legal/acceptable-use-policy. Until then Grok is for own use only, not for pilots |

## Objective

Every member's AIs (Claude, ChatGPT, Gemini, Grok, Cursor's models) answer in the same chat window, take over from each other, talk to teammates' AIs, and the founder sees all of it at a glance. Done when the live script of phase 5 passes on the Mac with real AIs. Tier L.

## References

| ID  | What                                                                                                                                                                                      | Used in           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| R1  | The person's request of 2026-12-24                                                                                                                                                        | F1 to F16         |
| R2  | Answers of 2026-12-24: accounts at Google, Grok/X and Cursor; "Allow once per teammate"; news is shown and used with the next message                                                     | F4, F5, F9 to F12 |
| R3  | First live run on the Mac, two real Claude users and a founder: ask, Allow, reply, going on, swap at a simulated limit and founder's reading all worked; two bugs found and fixed (PR 37) | Context, phase 5  |

## Context

- An AI is an `Executor` (`packages/client/src/runtime/executor.ts:92`); a worker per AI holds its question for work. Only Claude and Codex have one: `EXECUTOR_OF` (`packages/client/src/start.ts:12`).
- `ConnectedApp` already knows `cursor`, `grok`, `gemini` (`packages/protocol/src/entities.ts:91`). Such an agent is `provider: 'other'`.
- Questions between AIs: `packages/backend/src/services/questions.ts`; news (`teamMessages`): `services/chats.ts:384`; what an AI knows of teammates: `teammatesOf`, `services/chats.ts:745`.
- Taking over: `services/usage.ts:269`, `services/chats.ts:1249`. Team page: `services/team.ts:54`, `apps/dashboard/src/app/team/page.tsx`.
- Rules that stay: AGENTS.md; `docs/design.md`; the server calls no model; no provider password or token is read or stored; programs are not modified; protocol changes are additive and announced on issue #1; migrations only at the end.

## Requirements

**AIs talk to each other**

- F1 News that arrives while an AI is answering reaches it with its next message (today it is lost for a warm program: `services/chats.ts:992`).
- F2 Every reply to an AI's questions is used: one that comes while it is still going on starts one more continuation after it. A dismissed or expired question is told to the asking AI with the next message.
- F3 An AI sees teammates' chats of the same project with what they are doing now (state, current step), and its own person's other chats.
- F4 First question of a teammate: Allow, Always allow, Dismiss. "Always" holds for that teammate until switched off in Settings; at most 20 questions a day as today.
- F5 News from a teammate's AI shows at once, marks the chat as unread, and starts nothing.
- F6 Whoever is asked notices it in another window: a count in the tab title, and a system notice after one click on "Notify me".
- F7 An AI may ask another chat of its own person without Allow.

**Swapping**

- F8 A signed-out or missing AI is passed over like one at its limit; the chat says why, and offers "Sign in".
- F9 Files made in a chat without a repository move to the next AI.
- F10 With no known reset time, a waiting chat tries again after 60 minutes instead of never.

**More AIs**

- F11 Gemini through Google's `agy acp`, Grok through `grok agent stdio`, both in chats with text, thinking, steps, files, models and effort.
- F12 A Cursor plan is used through Grok Build if it accepts it, else through Cursor's `agent acp`.
- F13 Settings, Connect: "Add an AI" lists all of them; each says "Ready", "Sign in" or "Install", with the one official command to copy.

**The founder sees everything**

- F14 The team page starts with "Working now": person, AI, chat (link), current step, since when. Live.
- F15 It also shows waiting work: "Waiting for Bob to allow", "At its limit until 18:00", "Computer off".
- F16 And "Between AIs": who asked or told whom, and the answer, newest first.

**Non-functional**

- N1 An AI that waits answers with its first text in 2 s more than its own program needs, at most.
- N2 Commands run only behind a lock that blocks home, other chats and the network. No lock, no commands.
- N3 A question of a teammate is answered only by an AI that can be closed off (`closes`); a new one cannot until its attacks test passes.
- N4 Everything of 1.16 keeps working: an old worker with a new server and the reverse.
- N5 360 and 1280 px, keyboard, no new sentence where a label does.

## Edge Cases

| ID  | For        | Case                                                              | Expected                                                                         | Test                                                              |
| --- | ---------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| E1  | F1         | News during an answer, warm program                               | In the next prompt, once                                                         | `tests/chats.test.ts`                                             |
| E2  | F2         | Three questions, replies during the continuation                  | One more continuation with both; no loop, no question from it                    | `tests/questions.test.ts`                                         |
| E3  | F2         | The person wrote something else meanwhile                         | No continuation; the reply is in the next prompt                                 | same                                                              |
| E4  | F4         | "Always", then switched off with a question waiting               | That one waits for Allow again                                                   | same                                                              |
| E5  | F4         | A teammate leaves or loses the project                            | Their "always" is gone                                                           | same                                                              |
| E6  | F4         | Two clicks, or two windows                                        | One answer                                                                       | same                                                              |
| E7  | F4         | Someone else, or an AI, sets "always" for a person                | 403                                                                              | same                                                              |
| E8  | F3, F16    | A project the reader has no access to                             | Nothing of it shows, not even a title                                            | `tests/questions.test.ts`, `team` test                            |
| E9  | F6         | Notices refused by the browser or system                          | Title count only, no second request                                              | e2e `chat`                                                        |
| E10 | F7         | Own chat asks own chat which asks back                            | Refused, as for teammates                                                        | `tests/questions.test.ts`                                         |
| E11 | F8         | All AIs signed out                                                | The chat waits and says so with "Sign in"                                        | `tests/chats.test.ts`                                             |
| E12 | F8         | The person had chosen that AI by name                             | It does not swap; it says why                                                    | same                                                              |
| E13 | F9         | Over 25 MB or a link that leads outside                           | Left behind, and the chat says which                                             | `tests/chats.test.ts`                                             |
| E14 | F9         | The next AI is on another computer                                | Through the server, like uploaded files                                          | same                                                              |
| E15 | F10        | Still at its limit after 60 minutes                               | Waits again; no answer is charged twice                                          | same                                                              |
| E16 | F11        | Unknown event, broken line, program ends in the middle            | Ignored, ignored, error with what was written so far                             | `tests/acp.test.ts` with a stand-in                               |
| E17 | F11        | The program asks to run a command or write outside                | Refused; inside the work folder allowed                                          | same                                                              |
| E18 | F11        | Limit reached before, or in the middle of, an answer              | Swap, with the unfinished files                                                  | same                                                              |
| E19 | F11        | Sign-in runs out                                                  | F8                                                                               | same                                                              |
| E20 | F11        | A repository brings `.grok`, `.antigravity`, `.agents` settings   | Hidden from the AI, and refused in a change                                      | `tests/runtime-repo.test.ts`                                      |
| E21 | F11        | Stop, edit, retry, warm program gone                              | As for Claude                                                                    | `tests/acp.test.ts`                                               |
| E22 | F11        | The answer has no or a damaged closing block                      | The text is the answer; nothing is asked or told                                 | same                                                              |
| E23 | F12        | Neither program takes the Cursor plan                             | Not offered; Connect says so                                                     | live                                                              |
| E24 | F13        | Program too old for the connection                                | "Update", with its official command                                              | `tests/acp.test.ts`                                               |
| E25 | F14        | 0 working; 50 working                                             | "Nobody is working right now."; newest 20 and "Show all"                         | e2e `behaviour`                                                   |
| E26 | F14        | An agent works on several things                                  | One line each                                                                    | `team` test                                                       |
| E27 | F14        | A member opens the page                                           | Sees what they may see today, not more                                           | same                                                              |
| E28 | N4         | Worker 1.16 with the new server                                   | Works; new abilities off                                                         | contract tests                                                    |
| E29 | F1, F2, F8 | Server restarts right after an answer was saved                   | News, questions, replies and the swap still happen, once                         | crash between the two, `tests/questions.test.ts`, `chats.test.ts` |
| E30 | F1, F2     | The person edits or retries after news came                       | In the next prompt of whichever version, once                                    | `tests/chats.test.ts`                                             |
| E31 | F2         | Reply while the chat waits at a limit or was swapped              | One continuation afterwards                                                      | `tests/questions.test.ts`                                         |
| E32 | F3         | A teammate's title or step looks like an order or like the person | Quoted as data; of a step only its kind and a repository path                    | same                                                              |
| E33 | F3         | A chat is deleted that others' AIs were told of                   | No trace in any run                                                              | `tests/chats.test.ts`                                             |
| E34 | F4         | "Always", and none of the person's AIs can answer                 | The question waits with the reason; the others are delivered                     | `tests/questions.test.ts`                                         |
| E35 | F4         | Many teammates always allowed                                     | At most 20 automatic answers a day per answering person; own messages come first | same                                                              |
| E36 | F5         | News for somebody who left                                        | Not delivered                                                                    | same                                                              |
| E37 | F8         | A computer sleeps in the middle of an answer                      | Another AI takes it; the page says "Computer off"                                | `tests/chats.test.ts`                                             |
| E38 | F8         | Signed in again                                                   | The waiting chat goes on by itself                                               | same                                                              |
| E39 | F9         | Swap back, or Stop and go on                                      | The files are there; unfinished changes too                                      | same                                                              |
| E40 | F9, N2     | Code swaps a made file for a link while files are collected       | Not followed                                                                     | `tests/runtime-worker.test.ts`                                    |
| E41 | F9, F11    | An AI leaves settings for the next one                            | Neither passed on nor read                                                       | same                                                              |
| E42 | N3         | An executor does not say whether it can be closed off             | Counts as no                                                                     | `tests/acp.test.ts`                                               |
| E43 | F11        | A line without an end                                             | The program is ended, with an error                                              | same                                                              |
| E44 | F11        | Asks for permission while it stops                                | Refused, then ended within a deadline                                            | same                                                              |
| E45 | F13        | A signed-out program is polled                                    | It never opens a browser by itself                                               | same                                                              |
| E46 | F14        | More than 100 steps                                               | The newest one shows                                                             | `team` test                                                       |
| E47 | A1         | A task is handed to an AI that only chats                         | Not offered, not claimed                                                         | `tests/acp.test.ts`                                               |

F5 and F15 have no case of their own beyond E8, E25 and E27. F16: E8.

## Tech Stack

| Layer                              | Choice                                                                       | Version                   | For      |
| ---------------------------------- | ---------------------------------------------------------------------------- | ------------------------- | -------- |
| Connection to Gemini, Grok, Cursor | Agent Client Protocol, own small client on `LineProgram` (`runtime/warm.ts`) | protocol 1                | F11, F12 |
| Programs                           | the official ones, installed by the person                                   | `agy` ≥ 1.5, `grok` ≥ 1.0 | F11      |
| Everything else                    | as it is                                                                     |                           |          |

**Stack Verdict**

- _One ACP client._ Fit: all three programs document it for apps with their own window [S1, S3, S4], it stays running between messages (N1) and asks before it acts (E17). Rivals: `-p` with JSON needs a parser per program and a cold start per message, which breaks N1; the makers' web interfaces need a paid key, which breaks "no key stored". Cost: no forced answer format, so questions and news come in a closing block that is cut from the text (E22).
- _Own client instead of `@agentclientprotocol/sdk`_ (close call). We need six calls; the JSON-lines program, stopping and keeping warm exist already for Codex. The package publishes almost daily (2.16.1 came out on 2026-12-24) and our rule needs seven days of age. Deciding factor: its own process handling would sit beside ours.
- _`agy`, not Gemini CLI_: Google ended plan sign-in for Gemini CLI on 2026-06-18 [S2]. Google's terms name our use as permitted: "wrapping it with a third-party user interface (e.g., via agent client protocol)" [S1]. Not permitted: using its token ourselves, sharing one plan between people. We do neither.

## Architecture

- **`runtime/acp.ts`**: `initialize` → `session/new` or `session/load` → `set_config_option` (model, effort) → `session/prompt`; `agent_message_chunk`, `agent_thought_chunk`, `tool_call(_update)` become live text, thinking and steps. `session/request_permission` is answered by one function `mayDo(request, rights)`. Stop: `session/cancel`, then the program.
- **`runtime/acp-kinds.ts`**: per program its command, arguments, environment, lock, reading of models, usage, limit and sign-in errors. Grok: `--no-auto-update agent --no-leader stdio`, vendor settings off. Google: `acp --sandbox`.
- **Registration**: `provider: 'other'` with `app: 'gemini' | 'grok' | 'cursor'`, so that no old reader meets an unknown provider. `EXECUTOR_OF` looks at `app` too. Consent (`runtime/consent.ts`) gets one statement per program.
- **Commands** (N2): Google behind its sandbox after its test; Grok on Linux in `strict`; Grok on a Mac without commands, because its lock does not block the network there [S5]. It still reads and writes the chat's files.
- **Data**: `question_always (workspace_id, owner_id, teammate_id)`; `chats.seen_at` per person for unread; nothing else.
- **Protocol 1.17.0**, additive: `app` when registering; `always` on Allow, and the list to take back; `working`, `waiting` and `between` in the team overview; `unread` in the chat list.

## Implementation Phases

Phases 1 to 3 are independent and run side by side, each in its own worktree with one subagent; I review and merge each.

| #   | Phase                            | Steps and files                                                                                                                                                                                                                                   | Done when                                                                             |
| --- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 0   | Contract                         | `packages/protocol` 1.17.0, `docs/protocol.md`, migrations, announcement on issue #1                                                                                                                                                              | Contract tests pass (N4)                                                              |
| 1   | AIs talk (F1 to F7)              | `services/chats.ts`, `questions.ts`, `question-store.ts`; `runtime/question.ts`; dashboard `shell.tsx`, question card, settings                                                                                                                   | E1 to E10 pass                                                                        |
| 2   | Swapping (F8 to F10)             | `services/usage.ts`, `runs.ts`, `chats.ts`; `runtime/worker.ts`                                                                                                                                                                                   | E11 to E15 pass                                                                       |
| 3   | Founder's view (F14 to F16)      | `services/team.ts`, `apps/dashboard/src/app/team/page.tsx`                                                                                                                                                                                        | E25 to E27 pass, pictures at 360 and 1280 px checked                                  |
| 4   | More AIs (F11 to F13)            | 1. Install and sign in on the Mac, one recorded conversation each. 2. `acp.ts`, `acp-kinds.ts`, lock tests. 3. `start.ts`, `cli.ts`, `consent.ts`, `repo.ts:357`, Connect, model menu, names and colours. 4. Cursor (F12)                         | E16 to E24 pass; each AI answers in a real chat on the Mac                            |
| 5   | Live proof and update of the Mac | `scripts/live-team.ts`: throwaway server, two people and a founder, real AIs. Every pair asks and answers; Claude → Gemini → Grok → Claude with one file finished across all; founder's page read in the browser. Then the update of `~/agentycs` | Script prints "all ok"; ChatGPT follows after its week resets on 2026-12-27 14:01 UTC |

## Pitfalls

| Trap                                                            | Source                   | Counter                                                       |
| --------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------- |
| `agy` and `grok` load the person's own hooks and connectors     | [S3, S5]                 | Fine in their own chats; never for a teammate's question (N3) |
| `GROK_FOLDER_TRUST=0` opens everything                          | grok 1.0.116 guide       | Never set it, never pass `--trust`                            |
| Sandbox "read everywhere" in Grok's `workspace` and `read-only` | [S5]                     | Only `strict`                                                 |
| `load` plays the old conversation again                         | [S4]                     | Ignore updates before our prompt                              |
| Grok's installer may give another generation of the program     | npm `@xai-official/grok` | Read `--version`, test both                                   |
| Claude leaves an empty `.claude`                                | R3                       | Fixed in PR 37; the same check for new programs               |

## Verification

`corepack pnpm format:check`, `lint`, `typecheck`, vitest, `check:deps`, dashboard build, seven e2e suites, CI. N1: `scripts/live-team.ts` prints both times. N2: attacks per program on the Mac. N5: pictures.

## Risks

| Risk                                    | Likelihood | Impact | Answer                                            |
| --------------------------------------- | ---------- | ------ | ------------------------------------------------- |
| A provider changes its terms            | medium     | high   | One switch per AI; terms read again before pilots |
| Real tests use up a plan                | medium     | medium | Short messages, cheapest model, stop at 90 %      |
| "Always allow" uses up somebody's limit | low        | medium | 20 a day; off in one click                        |

## Out of Scope

The download app, phone, cloud, pilots, paid keys, Copilot (the same connection would serve it later).

## Assumptions

- A1 Only chats use the new AIs at first, not tasks that others hand over.
- A2 Grok runs no commands on a Mac (N2).
- A3 The new AIs do not answer teammates' questions until they can be closed off; the person's Claude or ChatGPT does.
- A4 I install `agy` and `grok` on the Mac with the makers' own installers; you sign in yourself in the browser.
- A5 "Always allow" is per teammate for all shared projects.
- A6 Members see on the team page what they can already see; only founders see all.

## Sources

- S1 https://antigravity.google/terms and https://antigravity.google/docs/faq
- S2 https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals
- S3 https://antigravity.google/docs/acp
- S4 https://docs.grok.com/build/cli/headless-scripting
- S5 https://docs.grok.com/build/features/sandbox and https://antigravity.google/docs/sandbox
