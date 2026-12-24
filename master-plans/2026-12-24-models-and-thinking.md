> **DRAFT: not confirmed. Do not implement.**

# Master Plan: choose the model, see the thinking, answers like Claude and ChatGPT

## Unverified

| #   | Claim                                                                                                                                                                         | What verifies it                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| U1  | Everything below works with a real subscription. Claude Code was run here against a stand-in server, Codex without a login.                                                   | One chat with each, on a person's computer, with their go-ahead         |
| U2  | How Claude Code names a limit of one model. Its program contains `seven_day_opus` and `seven_day_sonnet`, but the documented event has no field for them [S3].                | A real event. Until then anything unclear counts as the whole plan (F8) |
| U3  | `codex exec` returns thinking summaries for the person's plan with `model_reasoning_summary="auto"`. The setting is accepted (tested), but users report empty summaries [S8]. | One real Codex answer. Without text there is no thinking row (E12)      |
| U4  | Cursor's model list and thinking output. Its documentation now forwards to a host this session cannot open.                                                                   | Its docs, when Cursor gets its login. Nothing here depends on it        |

## Objective

A person picks the model of any of their AIs in the message box, watches the answer being written, and opens the thinking with one click. Answers show tables, code, math and diagrams. Done when that works in a chat with Claude Code and with Codex, automatic switching still works, and every row under Edge Cases has a passing test.

Tier **M**: one feature across protocol, server, worker and dashboard. The new packages are one Markdown family plus the diagram library.

## Context

- One model per worker: `ycs worker --model` is fixed at start (`packages/client/src/cli.ts:2159`, `runtime/claude.ts`, `runtime/codex.ts`). A chat chooses only the AI (`packages/protocol/src/chats.ts`, `SendToChatRequest.agentId`).
- Answers arrive whole, as `RunOutput.reply`. No field for a model or for thinking exists.
- Every message is a new run that is given the chat so far (`instructionsOf`, `packages/backend/src/services/chats.ts`). So changing the model loses no context.
- A limit belongs to the whole agent (`agent_usage`, `services/usage.ts`). At 95 % the work is saved and goes to the next AI.
- `components/prose.tsx` and `lib/blocks.ts` know paragraphs, headings, flat lists, bold and code only.
- Conventions: `docs/design.md` (one thing per screen, labels not explanations), additive protocol changes announced on issue 1, append-only migrations, logic in `lib/*.ts` because vitest cannot import `.tsx`, `packages/client/src/runtime/codex.ts` is reviewed with Codex.
- Decided by the founder on 2026-12-24: copy answers, thinking and models, in our own look. Claude and Codex first, others through the same interface. Thinking is readable by everyone who can read the chat. A model that runs out goes to the next model of the same AI, and a plan that runs out goes to the next AI as today.
- Builds on `2026-12-23-connect-ais-and-organizations.md`. **Departure from its N7** ("never stores transcripts"): thinking summaries of chats are now stored, by the decision above. `docs/security.md` changes with it.

## Requirements

| ID  | Requirement                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | The worker reads the list of models from the provider's own app when it starts, every 6 hours, and after a "model not found". No model name is written in our code.                                                                         |
| F2  | One menu in the message box: Auto, then each AI with its models (four, then "More models"), then the effort levels the chosen model accepts. The button shows the choice. New chat and reply use the same menu.                             |
| F3  | The choice is saved per chat and per AI, so it is there on another device. A new chat starts with the last choice made in that browser. It can change at any message and applies from the next answer.                                      |
| F4  | Each answer names the model that really wrote it, as the provider reported it.                                                                                                                                                              |
| F5  | While the AI works: "Thinking" with a running time, and the text of it when opened. Afterwards: "Thought for 12s", closed, one click to open.                                                                                               |
| F6  | Claude's answer appears while it is written. Codex shows its thinking step by step and its answer whole (see Assumptions).                                                                                                                  |
| F7  | Answers show tables, nested lists, links, quotes, task lists, coloured code with language and copy button, math, and Mermaid diagrams. The whole answer can be copied.                                                                      |
| F8  | A limit of one model: the answer goes on with the next model of the same AI, the chat says so, and the picked model returns at the first message after its reset. A limit of the plan, or one that is unclear: the next AI, as today.       |
| F9  | A model that costs extra money is marked, is never chosen automatically, and asks once per chat before it is used.                                                                                                                          |
| F10 | An answer that is stopped or cut off keeps the text and thinking it had, marked as unfinished. The next AI is told that text.                                                                                                               |
| F11 | Another AI plugs in by implementing three things of the executor: list models, accept model and effort, report live text. Grok already documents all three [S9].                                                                            |
| N1  | Security: answers and thinking are untrusted. No raw HTML, no remote images, links only `http`, `https` and `mailto`, diagrams in a sandboxed frame.                                                                                        |
| N2  | Privacy: credentials are removed on the person's computer and again on the server, before anything is shown. Thinking is readable by people who can read the chat, never by agents, and is never part of a prompt, handoff or team message. |
| N3  | Limits: at most 2 live updates per second per answer, 20,000 characters of answer and 40,000 of thinking. Live text is held in memory only.                                                                                                 |
| N4  | The diagram library loads only when an answer has a diagram. Highlighting covers the common languages only.                                                                                                                                 |
| N5  | Accessible: menu and thinking work by keyboard and screen reader, live text is not read out word by word, reduced motion is respected, no sideways scrolling at 360 px.                                                                     |
| N6  | Old and new versions of worker, server and dashboard work together.                                                                                                                                                                         |

## Edge Cases

Tests: **C** `tests/chats.test.ts`, **X** `packages/client/test/runtime-executors.test.ts` (fake CLIs), **M** `packages/client/test/models.test.ts` (new), **D** `tests/chat-text.test.ts` (new, for `lib/*.ts`), **E** `tests/e2e/dashboard-behaviour.e2e.ts`.

| ID  | For    | Case                                                                                        | Expected                                                                                                        | Test |
| --- | ------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---- |
| E1  | F1, F2 | No list yet, an empty one, or an older worker                                               | The AI is one row without models and works as today                                                             | C, E |
| E2  | F1     | The app is missing, signed out, slow, or answers nonsense                                   | No list after 15 s; the worker starts anyway; the previous list stays                                           | M    |
| E3  | F1     | Very long list, very long names, duplicates                                                 | At most 50 models, names cut at 80 characters, first of a duplicate counts                                      | M, E |
| E4  | F1, N1 | A model id built to look like an option (`--resume`) or with spaces                         | Refused by the protocol pattern; must also be in the AI's own list. Programs are started without a shell        | C, M |
| E5  | F1, F4 | Picked model was retired or is not in the plan                                              | The list is read again; one retry with the AI's default; the chat says which model went on                      | C, X |
| E6  | F4     | The provider itself uses another model (safety or availability fallback)                    | The answer names the model from the provider's result, not the picked one                                       | X    |
| E7  | F3     | Model changed while an answer is being written                                              | The answer finishes with its model; the new one starts with the next message                                    | C, E |
| E8  | F3     | Existing chats, chats without a choice, a choice for an AI that was removed                 | AI's default, no error                                                                                          | C    |
| E9  | F3, N6 | `ycs worker --model x` is set                                                               | Stays that worker's default; a choice in the chat wins                                                          | X    |
| E10 | F2     | Effort level the new model does not accept                                                  | Falls back to that model's default level                                                                        | C, D |
| E11 | F3     | Two browsers send different choices, double send                                            | The one sent with the message counts; a second send while busy is refused as today                              | C    |
| E12 | F5     | No thinking, or an empty summary                                                            | No thinking row                                                                                                 | X, E |
| E13 | F5, N3 | Very long thinking                                                                          | The newest 40,000 characters are kept, the cut is stated; the box scrolls                                       | X, E |
| E14 | F5, F6 | The answer is given twice because the first did not match the format                        | Live text starts again; the final answer replaces it. The internal tool call is never shown                     | X    |
| E15 | F6     | Live text ends in half a table, code block, formula or `\u` escape                          | Shown as text until complete; no error, no jump of earlier parts                                                | D, E |
| E16 | F6, N3 | Live update fails, arrives late, or twice                                                   | Each one is the whole text so far with a number; older numbers are ignored; the run never fails for it          | C, X |
| E17 | F6     | Page opened in the middle, connection lost, server restarted                                | Next update brings everything back; without one, the state line still shows                                     | C, E |
| E18 | F6     | Reader has scrolled up                                                                      | The page does not move. At the end it follows, as today                                                         | E    |
| E19 | F6, N2 | A password or key appears in the middle of live text                                        | The last unfinished word is held back, the whole text is cleaned each time                                      | X, C |
| E20 | F10    | Stopped, failed, computer switched off, or limit at 95 %                                    | Text and thinking so far stay, marked "Stopped" or by the switch line                                           | C, E |
| E21 | F8     | Opus runs out, Sonnet has room                                                              | Changes saved, "Opus reached its limit. Sonnet is continuing.", Opus again at the first message after its reset | C    |
| E22 | F8     | All models of the AI run out one after the other, or the plan runs out                      | Next AI, with its own saved model or its default; no loop, each model tried once                                | C    |
| E23 | F8     | Limit of one model today counts as the whole plan (`usageFromClaudeEvent` takes any window) | Kept apart when the name says so, otherwise the whole plan                                                      | M    |
| E24 | F8     | Limit without a reset time                                                                  | Treated as one 5-hour window, as for plans                                                                      | C    |
| E25 | F8, F9 | Only a model that costs extra has room                                                      | It is not used; the next AI, or the chat waits                                                                  | C    |
| E26 | F9     | Model that costs extra is picked                                                            | One question with the provider's own words; "Cancel" keeps the old model; the server refuses it without the yes | C, E |
| E27 | F7, N1 | `<script>`, `<img onerror>`, `javascript:` link, tracking image                             | Text, or nothing; no request leaves the page                                                                    | E    |
| E28 | F7, N1 | Link whose text shows another address than it opens                                         | The real host is shown behind it; opens in a new tab without referrer                                           | D, E |
| E29 | F7     | `$5 and $10`, `\(x\)`, `\[x\]`, broken formula                                              | Money stays text; both formula forms work; a broken one shows as text                                           | D, E |
| E30 | F7, N1 | Broken, huge or hostile diagram                                                             | Its code is shown instead; 20,000 characters at most; frame has no scripts and no network                       | E    |
| E31 | F7, N5 | Wide table, long code line, 360 px, dark mode, right-to-left text                           | Only the table or code scrolls; colours follow the theme; `dir="auto"`                                          | E    |
| E32 | F7     | Single line breaks, which today are kept                                                    | Still kept                                                                                                      | E    |
| E33 | F7     | Copy without permission or outside https                                                    | The button says it did not work; text can still be selected                                                     | E    |
| E34 | N2     | Teammate, founder, somebody outside the project, an agent's credential                      | First two can open the thinking, the others are refused, also for live text                                     | C    |
| E35 | N2     | Thinking in other places                                                                    | Not in run lists, MCP answers, prompts, handoffs or teammates' notes                                            | C    |
| E36 | N6     | New worker with older server, older dashboard with newer server                             | Unknown fields are ignored; without the live address the worker stops sending                                   | X, C |
| E37 | N6     | The installed app does not know an option (`--thinking-display`, `--effort`)                | One retry without the extras; remembered until the worker restarts                                              | X    |
| E38 | F5, N5 | Screen reader, keyboard only, reduced motion                                                | "Answer ready" is announced once; everything reachable; no pulsing                                              | E    |
| E39 | F11    | none: an interface, proven by the simulated executor using it                               |                                                                                                                 | C    |
| E40 | N4     | Diagram library does not load                                                               | The code is shown                                                                                               | E    |

## Tech Stack

| Layer           | Choice                                                   | Version               | Serves     |
| --------------- | -------------------------------------------------------- | --------------------- | ---------- |
| Everything else | As it is (`package.json`, `apps/dashboard/package.json`) | unchanged             | all        |
| Markdown        | `react-markdown`, `remark-gfm`                           | 10.1.0, 4.0.1         | F7, N1     |
| Math            | `remark-math`, `rehype-katex`, `katex`                   | 6.0.0, 7.0.1, 0.18.11 | F7         |
| Code colours    | `rehype-highlight`                                       | 7.0.2                 | F7, N4     |
| Diagrams        | `mermaid`, loaded on demand                              | 12.4.1                | F7, N1, N4 |

All are older than the 7-day rule. An override in `pnpm-workspace.yaml` pins every copy of KaTeX to 0.18.11: `rehype-katex` alone would bring 0.16, which has a known flaw (low) that `check:deps` refuses. Installed and run together here on 2026-12-24: one KaTeX, no known flaws, and formulas, tables, code, half-written text, money and hostile HTML came out as E15, E27, E29 and E32 expect.

### Stack Verdict

- **react-markdown**. Fit: builds elements and never HTML, and each element is ours, so N1 and our look come from one place [S10]. Rivals: _Streamdown_ handles half-written text better, but brings its own controls and 16 dependencies, and links and images would have to be locked down against its defaults. _Our own `lib/blocks.ts`_ would need tables, nesting, links and math written by hand. Cost: it reads the whole text again on every update, which is acceptable at 2 updates per second and 20,000 characters (N3).
- **KaTeX**. Fit: renders at once, so it works in live text. Rival: _MathJax_, larger and slower to load. Cost: `rehype-katex` 7 asks for 0.16, so the override must be tested at each update.
- **rehype-highlight**. Close call. Fit: small, runs at once, coloured by our own CSS. Rival: _Shiki_ is more exact, but loads grammars afterwards, so live code would flicker (E15). Deciding factor: live text.
- **mermaid 12.4.1**. No serious rival: it is the syntax AIs write. 13.0.0 is 8 days old and splits the package, so not yet. Cost: large, and it had several injection flaws in 2026 [S11], hence the sandboxed frame. 12 changed the default layout, so `layout: dagre` is set.
- **Snapshots over the existing event stream**, no WebSocket. A snapshot can be lost or repeated without harm (E16, E17).

## Architecture

```text
provider app -> executor -> worker -> POST /runs/:id/live (memory) -> event chat.live -> GET /chats/:id/live -> page
                                  \-> POST /runs/:id/complete (trace) -> run + chat_thinking -> GET /chats/:id -> page
```

**Protocol 1.14.0, additive**

- `AiModel {id, name, description, efforts[], defaultEffort?, isDefault, extraCost}`. `id` matches `^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,99}$`.
- `PUT /agents/:id/models {models}` by the agent itself. `ChatAi.models?`, each with `limitedUntil?`.
- `SendToChatRequest.model?`, `.effort?`, `.extraCostOk?`. `Chat.picks?: {[agentId]: {model, effort?, extraCostOk?}}`.
- `Run.model?`, `Run.effort?`. `CompleteRunRequest.trace? {model?, text?, thinking?, thinkingSeconds?}` and `.modelLimit?`.
- `POST /runs/:id/live {as, leaseToken, seq, text, thinking, thinkingSeconds}`. Event `chat.live` with the chat's id. `GET /chats/:id/live`.
- `ChatEntry` answer: `model?`, `thinkingSeconds?`, `hasThinking?`, `unfinished?`. `GET /chats/:id/thinking/:runId`, asked for only when opened.

**Data**, one migration: `agent_models (agent_id, doc)`, `agent_model_limits (agent_id, model, until)`, `chat_thinking (run_id, chat_id, doc)`. Thinking has its own table so that no list of runs can carry it (E35).

**Worker**. `Executor` gains `models?()`. `ExecuteInput` gains `model`, `effort` and `onLive`.

- Claude: list from the documented `initialize` request, which needs no prompt and no login (tested) [S1]. Its reply also has account data: only `models` is read. Run with `--model`, `--effort`, `--thinking-display summarized`, `--include-partial-messages`. Thinking from `thinking_delta`. Answer text from the growing `reply` inside the `StructuredOutput` call (tested) [S4]. Model from `modelUsage`.
- Codex: list from the app server's `model/list`, following `nextCursor` (tested, 12 models without a login) [S5]. Run with `-m`, `-c model_reasoning_effort`, `-c model_reasoning_summary="auto"`. Thinking from `reasoning` items.
- `extraCost` is true when the provider's description mentions usage credits. Today that is Fable [S2].

**Server**. `chooseModel`: asked for, else the chat's pick, else the AI's default; skip limited ones; the next one follows the provider's order without `extraCost`. A completion with `modelLimit` records the model's limit and asks the same AI again under the key `model:<runId>`. Without a model left it goes the existing way through `usageFromRun` and `continueChat`. The existing `switch` entry shows it.

**Dashboard**. `components/model-menu.tsx` replaces `AiChoice`. `components/thinking.tsx`. `prose.tsx` is rebuilt on react-markdown, with `lib/chat-text.ts` for formulas, link hosts and half-written text. `lib/blocks.ts` goes. Live text has its own small request, so the chat is not fetched again for every update.

```text
Claude Opus                                   Thought for 12s  >

[ Reply                                    ]
[ Claude Opus  High                      ^ ]
```

## Implementation Phases

1. **Protocol and server**. `packages/protocol/src/{chats,runtime,stream,version}.ts`, `packages/storage/src/schema.ts`, `packages/backend/src/services/{chats,runs,usage,models}.ts`, `app.ts`, `packages/client/src/index.ts`. F3, F4, F8, F9, F10, N2, N3, N6. Done when the C rows pass with the simulated executor.
2. **Worker**. `packages/client/src/runtime/{executor,claude,codex,simulated,worker,models,usage}.ts`, `cli.ts`. F1, F5, F6, F8, F11. Done when the X and M rows pass and `--model` still works.
3. **Answers**. `apps/dashboard/package.json`, `components/prose.tsx`, `lib/chat-text.ts`, `globals.css`. F7, N1, N4. Done when E27 to E33 and E40 pass, light and dark, 360 and 1280 px.
4. **Menu, thinking, live text**. `components/{model-menu,thinking,composer}.tsx`, both chat pages, `lib/{chats,updates}.ts`, `seed-demo.ts`. F2, F5, F6, F9, F10, N5. Done when the remaining E rows pass and the founder has screenshots.
5. **Docs**. `protocol.md`, `security.md`, `limitations.md`, `runtime.md`, `chat-first.md`, `backlog.md`, announcement on issue 1. Done when CI is green and it is merged.

Each phase is its own pull request, merged when its checks are green (standing approval).

## Pitfalls

| Trap                                                                                     | Countermeasure                                      |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Claude Code hides thinking in this mode unless asked; the option is not in `--help` [S7] | Pass it, and E37                                    |
| In this mode Claude Code uses paid credits for Fable without asking [S2]                 | F9, checked on the server                           |
| Names like `opus` mean another model over time [S2]                                      | Save the short name, show the model reported (F4)   |
| A mistyped model fails only at the first request (tested) [S6]                           | Only models from the list; E5                       |
| Saving live text in the run would rewrite it and refetch every page twice a second       | Memory and its own event                            |
| The dashboard hears only events it lists by name (`lib/updates.ts`)                      | Add `chat.live`; the typecheck enforces it          |
| `codex exec -c` is called deprecated in its own help (0.178.0)                           | One helper builds these options; a test covers them |

## Verification

- `corepack pnpm check`, `check:deps`, dashboard build, `test:e2e`, `test:e2e:connect`, `test:e2e:behaviour`, `test:e2e:runs`. The two known process tests that fail only in this container must pass in CI.
- F2, F5 and F7 also by eye: screenshots at 360 and 1280 px, light and dark, next to Claude.
- N3 with a test that counts updates. N4 by the build's list of files.
- U1 to U3 after the founder says yes to a real try.

## Risks

| Risk                                         | Likelihood | Impact | Mitigation                                                        |
| -------------------------------------------- | ---------- | ------ | ----------------------------------------------------------------- |
| A provider changes its output                | medium     | medium | Unknown lines are ignored; the final answer never needs live text |
| Thinking shows something private from a file | medium     | high   | N2, and the line under the box that says who can read the chat    |
| A limit is taken for the wrong kind          | medium     | low    | Unclear means the whole plan, today's behaviour                   |

## Out of Scope

Uploads, editing a sent message, retry, search in chats, sharing links. Grok, Cursor and Gemini answering, and all logins. Starting the worker with the computer. Showing each file or command the AI uses.

## Assumptions

| #   | Not confirmed                                                                                                                               | Default taken                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| A1  | Codex's answer comes in one piece: `codex exec` never sends part of it [S5]. Its app server could, but that replaces how Codex is run here. | Thinking live, answer whole. App server as a next step |
| A2  | Effort (Low to Max) is in the menu, because Claude has it there [S12]                                                                       | Yes                                                    |
| A3  | Models that cost extra ask once per chat                                                                                                    | Yes                                                    |
| A4  | What people see is the provider's summary of the thinking. The full thinking is not given out.                                              | Summary                                                |
| A5  | Thinking is kept as long as its chat                                                                                                        | Yes                                                    |
| A6  | Links in answers become clickable. Until now they were plain text on purpose.                                                               | Yes, with E28                                          |
| A7  | The next model after a limit follows the provider's own order                                                                               | Yes                                                    |

## Sources

- S1: <https://code.claude.com/docs/en/agent-sdk/typescript.md> (`ModelInfo`, `supportedModels`), and `claude` 2.1.357 run here
- S2: <https://code.claude.com/docs/en/model-config.md>
- S3: <https://code.claude.com/docs/en/agent-sdk/typescript.md> (`SDKRateLimitEvent`)
- S4: <https://code.claude.com/docs/en/agent-sdk/structured-outputs.md>
- S5: <https://github.com/openai/codex> (`Model.ts`, `ModelListParams.ts`, `exec_events.rs`, `event_processor_with_jsonl_output.rs`), and `codex` 0.178.0 run here
- S6: <https://code.claude.com/docs/en/errors.md>
- S7: <https://claudeissues.com/issue/82896-allow-display-summarized-extended-thinking-in-print-output-format-stream-json-he>, and the option tested here
- S8: <https://github.com/openai/codex/issues/34873>
- S9: <https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md>
- S10: <https://github.com/remarkjs/react-markdown#security>
- S11: <https://osv.dev/vulnerability/CVE-2026-41148>
- S12: <https://support.claude.com/en/articles/8664678-how-can-i-change-the-model-version-that-i-m-chatting-with>
