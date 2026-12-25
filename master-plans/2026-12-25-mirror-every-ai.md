> **DRAFT: not confirmed. Do not implement.**

# Master Plan: every chat mirrors the AI's own app, both ways

## Unverified

| ID  | Claim                                                                                                                                                                                                                    | What verifies it                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| U1  | A chat that is being answered in the ChatGPT app can be read by another Codex while it grows. Two servers on one home did list and read each other's threads; how much of an unfinished turn is in it was not looked at. | Phase 4, first step, on the founder's Mac. If not: it appears after each answer. |
| U2  | Threads made by us appear in the ChatGPT app. They have the source `vscode`, which default lists include [T].                                                                                                            | Phase 4, on the Mac.                                                             |
| U3  | Chats of Claude's desktop app (Code tab) lie beside those of the terminal and look the same. Documented for chats begun in a terminal [S5].                                                                              | Phase 4, on the Mac.                                                             |
| U4  | Gemini's to-do list, helpers and plan approval, and Grok's plan approval (`x.ai/exit_plan_mode`), as they arrive.                                                                                                        | Phase 2 and 3 with the real programs. Unknown ones show as E4.                   |
| U5  | Claude's plan approval (`ExitPlanMode`) arrives like its questions. Documented [S3], not run.                                                                                                                            | Phase 1.                                                                         |
| U6  | xAI's policy allows an app around Grok. Its page is blocked here.                                                                                                                                                        | A person reads it, as `docs/provider-compliance.md` already asks.                |
| U7  | Reading the files in which Claude Code and Grok keep a person's own chats is accepted by both makers. Grok documents its file; Claude calls its format internal and subject to change [S5].                              | Added to the questions in `docs/provider-compliance.md`, section 4.              |

## Objective

A chat in Agentycs with Claude, ChatGPT, Gemini or Grok shows and does what that AI's own program shows and does, in
our look and as fast. And a chat that the person has in the AI's own program on the same computer, about a connected
repository, appears in Agentycs while it happens, and can be continued there.

**Done when**, on the founder's Mac and for each of the four AIs: the recorded events of one session all appear in
Agentycs in the same order; and a chat begun in the AI's own program appears in Agentycs within 3 seconds.

**Tier L**: four programs, a new way to run chats, new data, a privacy change.

## References

- **R1** The request (2026-12-25): "mirror every single AI in every single chat", for Claude, ChatGPT, Gemini and Grok, not
  as a small screen; "whatever you're doing here should be exactly what's happening in our other chat"; after the
  connecting and the app, which are done (PR 45). → F1 to F16.
- **R2** Answers of 2026-12-25: **both ways**; **connected repositories only**. → F9 to F14.
- **R3** Answers of 2026-12-24, in `project` memory and the plan below: "Same content, our look"; "Yes, exactly the
  same" (the person's own setup and the provider's own questions). → F1, F4, F5.
- **R4** [2026-12-24-download-app.md](2026-12-24-download-app.md), a draft for Claude and Codex. Its phases 1 to 3 are
  taken over here and widened; its app part was built differently. **This plan replaces it.**

## Context

- **Today is not a mirror.** Chats run in a locked mode with a fixed format and without the person's setup
  (`packages/client/src/runtime/claude.ts`, `args()`). Shown are four kinds of steps, without output
  (`packages/protocol/src/models.ts:39`). `codex-app.ts` and `acp.ts` drop or refuse everything else: plans, questions,
  output, changes. Gemini and Grok get homes of ours, so nothing the person set up applies (`acp-kinds.ts:1-6`).
- **Today is delayed**: text goes out twice a second (`runtime/live.ts`, `EVERY_MS`), and the page fetches it after a notice.
- **What each program gives** (tried on 2026-12-25 with stand-in models [T], Claude Code 2.1.358, Codex 0.178.0, agy
  1.6.4, grok 1.0.116):

|                              | Claude Code                             | Codex (ChatGPT)                         | agy (Gemini)                                                  | grok                                                                                    |
| ---------------------------- | --------------------------------------- | --------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Way                          | stream-json both ways [S1]              | `app-server` [S6]                       | ACP [S8]                                                      | ACP + `_x.ai/*`                                                                         |
| Questions                    | `can_use_tool`: worked                  | `requestApproval`, `requestUserInput`   | permission; a form (`elicitation/create`): worked             | permission; `_x.ai/ask_user_question`: seen                                             |
| Commands and skills          | list at `initialize`: 44                | `skills/list`                           | `available_commands_update`                                   | the same                                                                                |
| Other chats on this computer | files, one per chat                     | `thread/list`, `thread/read`: worked    | `session/list`, `session/load`: worked, its command line only | file documented as the log [S10]                                                        |
| Two windows on one chat      | no lock: one side's turn is lost        | refused: "already has an active writer" | splits without a word                                         | splits; shared only in leader mode, which is off by default: tried, both saw everything |
| Ours in their program        | `claude --resume <id>`; not in its list | in its lists (U2)                       | in its list                                                   | in its list                                                                             |

- **Cannot be mirrored: no maker offers a way, and terms forbid collecting it by a program** [S11][S12]: chats on claude.ai,
  chatgpt.com, gemini.google.com and grok.com; Claude Code in the cloud (such as the session that wrote this plan); the
  Antigravity desktop app, whose chats its own command line does not list.
- On the founder's Mac the ChatGPT app runs a Codex server of its own over stdio, with no shared daemon (`pgrep`, 2026-12-25).
- The app has a bridge for native dialogs (`packages/protocol/src/desktop.ts`), one worker per AI (`apps/desktop/src/ais.ts`).
- Rules: AGENTS.md; additive protocol, announced on issue 1; Codex files reviewed with Codex; packages 7 days old;
  `docs/design.md`. Conventions: `services/*.ts` + routes in `app.ts`; append-only `schema.ts`; stand-ins in `tests/setup`.

## Requirements

**A chat in Agentycs is that AI**

- **F1** For a chat's owner on their own computer, the maker's unmodified program answers with that person's settings, skills,
  connectors, hooks and the project's rules. No format for the answer, no hidden instructions but the person's own
  "instructions" and "memory", if there are any. (R3)
- **F2** Everything it reports appears in its order: text, thinking as the maker gives it, each tool with input, output and
  result, changes as a diff, plan or to-do list, helpers under their task, notices, compaction, errors. (R1)
- **F3** Tools show as one line each and open on a click. "Show everything" opens all; the choice is remembered.
- **F4** Its questions appear in the chat and are answered there: allow once, always as the program offers it, deny; choices
  with own text; forms; a plan to approve. (R3)
- **F5** Its own modes can be chosen (such as Plan or Accept edits), beginning with the person's own default. A mode that asks
  nothing any more needs a yes in the app's own dialog.
- **F6** `/` lists the commands and skills that the program reports.
- **F7** Stop stops at once. What is written during an answer waits, and is sent after it.
- **F8** Switching to the next AI goes on in the same chat, with what was done and which files changed, as today.

**What happens in the AI's own program appears here**

- **F9** A switch per AI, off at first: "Show my Claude chats here". The app's own dialog says who can read them. (R2)
- **F10** From then on, chats in the AI's own program on this computer whose folder belongs to a connected repository appear in
  that project, with the same parts as F2, while they happen. Others never leave the computer, not even their names. (R2)
- **F11** They look like every chat, with one word more: where they run ("In Claude").
- **F12** The person continues such a chat by writing in it: in the same session when no other program holds it, else in a copy, and
  the chat says so.
- **F13** "Open in Claude" (ChatGPT, Gemini, Grok) opens an Agentycs chat in the maker's own program, where there is a way.
- **F14** The switch off, a repository disconnected, "Remove from Agentycs": nothing more is sent, and what came in can be deleted.
  The maker's own chat is never changed or deleted by that.

**All**

- **F15** The team and the founder see these chats as they see others; only the owner can write, answer questions or change modes.
- **F16** Teammates' questions, tasks, reviews and cloud computers keep today's locked mode.

- **N1** From the program's line to the screen: at most 150 ms (95 %) against a server on the same computer.
- **N2** From Send to the program: at most 150 ms (95 %) when it waits. It is started when the chat is opened.
- **N3** A chat in the maker's program appears, and grows, within 3 s. Looking costs under 1 % of a processor while nothing changes.
- **N4** Credentials are taken out before anything leaves the computer. No sign-in of a maker is read.
- **N5** 5,000 parts in a chat scroll without a visible stop; at most 100,000 characters of one output are kept.
- **N6** `docs/design.md`, keyboard, screen reader, 360 to 1,920 px, both themes, reduced motion.
- **N7** No model is asked for the mirror: looking at other programs uses nothing of the plan.

## Edge Cases

Tests are vitest with stand-ins that replay recorded lines (`tests/setup/fake-*.mjs`), unless named.

| ID  | For     | Case                                                                                        | Expected                                                                                                                                                                                              | Test                      |
| --- | ------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| E1  | F1      | First chat with the person's own setup                                                      | The app's own dialog, once per AI: "Use your own Claude setup here?" No: the locked mode of today                                                                                                     | `app-ais`, `test:e2e:app` |
| E2  | F1      | A project brings hooks or connectors that start programs                                    | Nothing starts before "Trust acme/lab?" in the app's own dialog; asked again when these files change                                                                                                  | `trust`                   |
| E3  | F1      | A program too old for an option or not signed in                                            | "Update Claude" or "Sign in"; never silently the locked mode                                                                                                                                          | `native-*`                |
| E4  | F2      | A kind of event that we do not know                                                         | One plain line with its name; its data in "Show everything"                                                                                                                                           | `parts`                   |
| E5  | F2      | A part lost, doubled, late; the network gone for minutes                                    | Numbered; a gap is asked for again; the worker keeps what is not sent yet, up to 5 MB                                                                                                                 | `parts`                   |
| E6  | F2, N5  | Output of 50 MB, binary, terminal codes, HTML                                               | The end is kept, with a note; colours are removed; always text                                                                                                                                        | `parts`, browser          |
| E7  | F2      | The app or program dies during an answer                                                    | What came stays, "It stopped here", and the next message goes on in the same session                                                                                                                  | `native-crash`            |
| E8  | N4      | A credential in output, also in two halves                                                  | Shown and stored without it                                                                                                                                                                           | `parts`                   |
| E9  | F4      | Nobody answers a question                                                                   | It waits; a notice of the system and a dot in the list; Stop ends it. Gemini takes the next message as the answer: so a message waits until the question is answered                                  | `asks`                    |
| E10 | F4      | Answered twice, in two windows, or after the program ended                                  | The first counts; the others see it, or "No longer needed"                                                                                                                                            | `asks`                    |
| E11 | F4, F15 | A teammate, an AI or the founder answers, writes or changes a mode                          | 403 by the server, and no buttons                                                                                                                                                                     | `asks`                    |
| E12 | F4      | "Always"                                                                                    | Exactly what the program offered goes back; we keep no list                                                                                                                                           | `asks`                    |
| E13 | F5      | The hosted server is taken over, or a page is faked                                         | It cannot turn on own setup, trust or a mode without questions: the worker checks the app's own record of the dialogs. It could still answer single questions: see Risks                              | `trust`                   |
| E14 | F6      | A command only for a terminal (`/login`)                                                    | Not in the list; typed anyway: the program's own reply                                                                                                                                                | `native-*`                |
| E15 | F7      | Stop during a command; two quick messages                                                   | The maker's own interrupt; what it started ends; order kept, none twice                                                                                                                               | `native-*`                |
| E16 | F8      | The limit comes in the middle                                                               | What was shown stays; the next AI gets it and the changes                                                                                                                                             | `native-switch`           |
| E17 | F9      | Consent and what is there already                                                           | Chats from before the switch are not brought in; "Bring in earlier chats" lists those of connected repositories to pick from                                                                          | `follow`                  |
| E18 | F10     | The folder has no git, another remote, several remotes, a worktree, a subfolder, or is gone | Only its `origin`, compared as `repo.ts` does today; worktrees and subfolders count; else it is left out                                                                                              | `follow`                  |
| E19 | F10     | A repository in two organizations of the person                                             | The one that is open in the app when the chat begins; it stays there                                                                                                                                  | `follow`                  |
| E20 | F10     | Our own chats are also in the makers' lists                                                 | Known by their session id and left out: no chat appears twice                                                                                                                                         | `follow`                  |
| E21 | F10     | A chat moves to another, private folder                                                     | From there on nothing is sent                                                                                                                                                                         | `follow`                  |
| E22 | F10     | A line half written, a damaged file, a new format after an update                           | Read again at the next change; lines not understood are skipped; if no line is understood: "Update Agentycs to see your Claude chats"                                                                 | `follow`                  |
| E23 | F10     | The chat was rewound, forked or cleared in the maker's program                              | The newest branch shows; the earlier one stays as a version                                                                                                                                           | `follow`                  |
| E24 | F10     | Twenty chats at once, or one of 200 MB                                                      | Only changed ones are read, from where reading ended; the newest 5,000 parts                                                                                                                          | `follow`                  |
| E25 | F10     | The computer sleeps, the app was closed meanwhile                                           | What happened since is read at the next start, in order, with its real times                                                                                                                          | `follow`                  |
| E26 | F12     | The chat is open in the maker's program                                                     | Claude: a fork (`claude agents --json` shows it). Codex: refused as "active writer", so `thread/fork`. Gemini: `session/fork`. Grok: its leader if one runs, else a new session with the chat as text | `continue`                |
| E27 | F12     | Both sides write at the same moment                                                         | Ours looks once more right before it sends; in doubt a copy                                                                                                                                           | `continue`                |
| E28 | F12     | Continuing means working in the person's own folder                                         | Said once, in the app's own dialog; no: a copy of the repository, as chats of today                                                                                                                   | `continue`                |
| E29 | F13     | The program is not there, or has no way to open one chat                                    | No button; Gemini and Grok: the command to copy, under "More"                                                                                                                                         | browser                   |
| E30 | F14     | Deleted here, but still growing there                                                       | It does not come back                                                                                                                                                                                 | `follow`                  |
| E31 | F15     | Losing access to the repository, signing out, another person at the same window             | Reading stops at once; as E22, E23 of the app's plan                                                                                                                                                  | `app-ais`                 |
| E32 | F2, N6  | Narrow window, long lines, reading above while it grows, screen reader                      | Lines wrap or scroll inside; no jump; a new answer is announced once, not each word                                                                                                                   | browser                   |
| E33 | F16     | `ycs start`, older apps (0.1.0), older workers, all documented settings                     | Work as before, in the locked mode; the server gives new work only to who says that it can                                                                                                            | existing suites           |

F3, F11: none beyond E32, one switch and one label. N1, N2, N3, N7 have measurements under Verification.

## Tech Stack

| Layer                           | Choice                                                                          | Version                  | Serves |
| ------------------------------- | ------------------------------------------------------------------------------- | ------------------------ | ------ |
| Claude                          | `claude -p` stream-json with `--permission-prompt-tool stdio`                   | installed; tried 2.1.358 | F1–F8  |
| ChatGPT                         | `codex app-server`                                                              | installed; tried 0.178.0 | F1–F10 |
| Gemini, Grok                    | ACP, with Grok's `_x.ai/*`                                                      | agy 1.6.4, grok 1.0.116  | F1–F10 |
| Claude's and Grok's other chats | An own reader of their files                                                    | –                        | F10    |
| Kept                            | zod, `node:sqlite`, SSE, Next.js, Electron, vitest, Playwright (`package.json`) | as locked                | all    |

No new dependency.

### Stack Verdict

**The programs' own line protocols.** Fit: events with kinds, which F2 to F4 need, for all four. Rival: their terminal in a
window: identical by itself, but characters, not events, and the user does not want "a mini screen". Cost: they change; hence E4
and recorded lines per version.

**An own reader for Claude's files: a close call.** Rival: `getSessionMessages` of Anthropic's Agent SDK, the official
way [S4]. Its disqualifiers here: "All rights reserved", so it cannot go into a public download, 74 MB, and it gives past
chats without following. Rival: hooks in the person's settings [S3]: live, but we would write into `~/.claude`, and their
terminal waits for us. The rows we need (`user`, `assistant`) have the shape that stream-json gives us anyway [T]. Cost:
the format may change with any version: E22.

**`thread/read` for ChatGPT, not a shared daemon.** The daemon would give both sides live [T], but the ChatGPT app on the Mac
does not use it. If one runs, it is joined.

**Polling files' times every second, not watching.** `fs.watch` misses changes on network drives and tells nothing of Codex and
Gemini, which are asked. Cost: up to 1 s; N3 allows 3.

## Architecture

```
claude | codex | agy | grok ──lines──► adapter ──► parts ──► server ──SSE with the data──► page
        (started by us)                 (one per AI)   ▲        ◄── answers, stop, mode ◄──
their own chats: files, thread/read, session/load ─► follower ┘   (only connected repositories)
```

**Protocol 1.19.0**, additive

- `ChatPart { id, n, parent?, kind, at }`, kind `text | thinking | tool | todo | ask | notice`.
  `tool`: `name, title, input, output, state (running | done | failed | denied), files? [{ path, diff }]`.
  `ask`: `about (tool | choice | form | plan), detail, options, state (open | answered | closed), answer?`.
- `POST /runs/:id/parts { leaseToken, seq, changes: [{ add | append | set }] }`; a gap: 409 with the last number.
- SSE `chat.parts { chatId, seq, changes }`, only to who may read the chat; not in the replay buffer.
- `GET /chats/:id/parts?after=`, `POST /chats/:id/asks/:askId` (owner), `GET /runs/:id/orders?wait=25` (answers, stop, mode).
- `ClaimRunRequest.native?`, `Run.native?`: set only for a message of the chat's owner to their own AI.
- `POST /ais/:id/followed { app, session, repository, title, startedAt }` → `{ chatId }`, then `POST /chats/:id/followed-parts`;
  only with that AI's own key. `Chat.from? { app, live }`. `AgentCommands`, `AgentModes` as the program reports them.
- `Health.app.minimum` stays: 0.1.0 goes on in the locked mode.

**Data:** `chat_parts (chat_id, n, run_id, doc)`; `followed (agent_id, session, chat_id, removed_at)`. Deleting a chat deletes
its parts and keeps the row with `removed_at` (E30). Search gets text and titles, not output.

**On the computer:** `state/own-setup.json`: per AI whether own setup, mirror and each trusted repository (with a hash of its hook
and connector files) were agreed to; written only after the app's own dialogs, read by the worker (E1, E2, E13).

**Adapters** `runtime/native/{claude,codex,acp}.ts` turn events into parts; `runtime/follow/{claude,codex,gemini,grok}.ts` use the
same functions for what was stored. Gemini and Grok get their real homes there, without our deny rules.

**Errors:** as today; a follower that fails says so on the Connect page and tries again after 1, 2, 4 … 60 s.

## Implementation Phases

Each is a pull request, merged when green. 2 and 3 can be built side by side by subagents after 1.

1. **Parts, questions, Claude.** Protocol 1.19.0; `services/{parts,asks}.ts`, routes, migration;
   `runtime/native/{parts,claude}.ts`, `worker.ts`; the app's dialogs and `own-setup.json`. F1, F2, F4–F8, F15, F16; E1–E16, E33.
   _Done when_ a recorded session gives the same parts in order, a question is answered, and all suites pass.
2. **ChatGPT.** `runtime/native/codex.ts`; announced to Codex. F1–F8. _Done when_ the tests of phase 1 pass with its lines.
3. **Gemini and Grok.** `runtime/native/acp.ts`, their questions first. F1–F8; U4. _Done when_ the same tests pass with both.
4. **Their own chats appear.** U1 to U3 first; `runtime/follow/*`, `services/followed.ts`, the switch on the Connect page.
   F9–F14; E17–E31. _Done when_ for each AI a chat of a stand-in home appears, grows and is continued.
5. **The screen and speed.** `components/parts/*`, `asks.tsx`, chat page, `composer.tsx`, `lib/live.tsx`. F3, F6, F11, N1–N3, N5,
   N6; E6, E29, E32. A plain first version comes with phase 1. _Done when_ the measurements hold at 360 and 1,280 px.
6. **For real.** App 0.2.0 on the founder's Mac: the same request in each AI's program and in Agentycs, compared part by part, both
   ways. `docs/{app,security,provider-compliance,runtime}.md`, README principle on transcripts. _Done when_ the objective holds.

## Pitfalls

- Claude's `-p` loads a project's hooks and connectors without asking [S2] → E2.
- Helpers' text comes only with `--forward-subagent-text` [T].
- `turn/diff/updated` is the whole diff each time → `set`, never `append`.
- A Codex thread that another server answers is reported as `interrupted` [T] → its state is not shown, only its growth.
- Codex' `exec` threads are hidden from default lists [T] → native chats never fall back to `exec`.
- Gemini's `session/resume` does not replay, and replayed parts carry no mark [T] → `session/load`, and all before the first
  prompt is history.
- A refused question to Grok makes its tool fail [T] → never answer with an error.
- Grok's leader refuses a sandbox profile [T].

## Verification

- `corepack pnpm check`, `check:deps`, dashboard build, all browser suites, `test:e2e:app` on Linux and the Mac.
- N1, N2: `tests/speed.test.ts` with 200 parts a second. N3: a stand-in home with 500 chats, processor time over 60 s.
- N7: a proxy in the test records every address while following: only our server.
- F3, F5, F6, F13: browser and app test. F10: a private folder's marker text is in no request and not in the database.

## Risks

| Risk                                                                                                                       | Likelihood    | Impact                              | Answer                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **The hosted server answers questions for the person.** With their own setup, "allow" can run a command on their computer. | Low           | High                                | E13; modes without questions only by the app's dialog; own copy of the repository by default; written in the dialog and in `docs/security.md` |
| A maker changes a format                                                                                                   | High          | Parts or chats missing              | E4, E22; recorded lines per version                                                                                                           |
| Something private in a mirrored chat is read by the team                                                                   | Medium        | High                                | F9, F10, N4, E17, E21; the sentence on who can read stays visible                                                                             |
| A maker does not accept it                                                                                                 | Low to medium | One AI goes back to the locked mode | U6, U7; per AI a switch                                                                                                                       |

## Out of Scope

Everything under "Cannot be mirrored" in Context. A later way for Claude Code in the cloud: a hook in the repository that reports to
the hosted server. Cursor (hidden), Windows, phone.

## Assumptions

- **A1** It starts now; hosting and the first release do not wait for it. The first release may come before it, with today's chats.
- **A2** The mirror of a person's own chats is off until they switch it on, per AI.
- **A3** Chats from before that are brought in only when picked.
- **A4** When a chat is still open in the maker's program, writing here continues in a copy.
- **A5** Chats begun in Agentycs work in their own copy of the repository, as today; continued ones in the person's folder.
- **A6** Order: Claude, then ChatGPT, Gemini and Grok side by side, then the way in.
- **A7** "Exactly" means the same content in our look, not the same pixels.

## Sources

- **[T]** Tried on 2026-12-25 with stand-in models; `claude`, `codex`, `agy`, `grok` in the versions above
- **S1** https://code.claude.com/docs/en/agent-sdk/typescript
- **S2** https://code.claude.com/docs/en/headless
- **S3** https://code.claude.com/docs/en/hooks
- **S4** https://code.claude.com/docs/en/agent-sdk/typescript (`getSessionMessages`); licence and size: npm, 0.3.352
- **S5** https://code.claude.com/docs/en/sessions and https://code.claude.com/docs/en/desktop
- **S6** https://learn.chatgpt.com/docs/app-server and `codex app-server generate-json-schema`
- **S7** https://agentclientprotocol.com/protocol/v1/schema.md
- **S8** https://antigravity.google/docs/ide/extensions/acp
- **S9** https://antigravity.google/terms (wrapping over ACP is permitted)
- **S10** Grok's own guide, `~/.grok/docs/user-guide/17-sessions.md`
- **S11** https://support.claude.com 9450526, https://support.google.com/gemini/answer/16920332 (export by hand only)
- **S12** Consumer terms of Anthropic and OpenAI on automated access, as quoted by the research of 2026-12-25
