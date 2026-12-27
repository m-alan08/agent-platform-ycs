# Master Plan: show what the AI's own app shows

Tier L. Goes on from [2026-12-25-mirror-every-ai.md](2026-12-25-mirror-every-ai.md); its decisions stay ("Same content, our look").

## Unverified

| ID  | Claim                                                                                              | What verifies it                                                                 |
| --- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| U1  | Which step takes the 0.6 to 5.1 s before an answer (see Context)                                   | Phase 1: a time for each step, on the founder's Mac                              |
| U2  | Why the hook `userPromptSubmit` failed, and whether it fails in the ChatGPT app too                | Phase 5: the text that the hook gave, in "Show everything"                       |
| U3  | How Claude, ChatGPT and Grok write the cases that were tried only with Gemini's program            | Phase 5: the same list with each. Grok needs its person's sign-in on the Mac     |
| U4  | What each directive of the ChatGPT app beside file links, git and review comments looks like there | Phase 5, side by side. Until then an unknown one is a plain line, never raw code |
| U5  | The version of PDF.js inside `unpdf` 3.1.0, which reads PDFs on the person's computer              | Phase 3. Below 6.2.108 it has CVE-2026-16633 [S6] and is replaced or updated     |

## Objective

A person who asks any of their AIs for something sees in Agentycs all that the AI's own app would show, with real files and nothing
raw, at most 0.5 s later. Done when the case list (Verification) passes with real Claude, ChatGPT and Gemini, and the PDF request
of R1 shows its first page in the chat.

## References

- **R1**, screenshot of a ChatGPT answer in Agentycs, dark. Raw `:codex-file-citation{…}` in place of the PDF (F1, F2, F4);
  "Hook userPromptSubmit failed" on top (F7); the person's wrapper `…/bin/rtk` in two commands (F6); five lines of steps
  (F5); a yellow "Everyone can see this repository." under every answer (F8); "4 files changed +0 −70" for four deleted files (F8).
  It leaves out: light, phone width, loading, failure, other AIs, the opened file. All are under Edge Cases.
- **R2**, the request: every edge case; Gemini's plan may be used; at most 0.5 s slower; overlaying the makers' messages is fine too.

## Context

What was found on 2026-12-27:

- **The PDF.** Only files in one folder reach the chat (`packages/client/src/runtime/made-files.ts:23`, called at `worker.ts:710`).
  ChatGPT put it in `/private/tmp` and named it in a directive, which its PDF skill tells it to do [T1]. Nothing here reads
  directives. The PDF is still on the Mac.
- **Gemini has the same hole.** Seven real tasks with `agy -p` [T2]: it links files as `[tea.pdf](file:///…/tea.pdf)`, lines as
  `calc.py#L2`, and a drawn picture as `![…](/Users/…/.gemini/antigravity-cli/brain/<id>/….jpg)`. `safeUrl`
  (`apps/dashboard/src/lib/chat-text.ts:34`) drops all but web and mail, so names stay as dead text and the picture is gone.
- **Raw marks.** Gemini also wrote `> [!WARNING]`, `<details>` and single-dollar formulas. `prose.tsx` shows the first two as text
  and leaves `$x$` alone on purpose.
- **Speed.** From taking a message to a ready folder: 3.1, 5.1 and 0.6 s in the log of the installed app (14:19 to 14:23). Only then
  is the AI asked. Before that, one after the other: `getTask`, `runFiles` with a download per file, `startTask`, a push token,
  a fetch from GitHub, git (`worker.ts:878–960`). One request to our server takes 0.26 to 0.32 s from there, one to GitHub 0.4 s.
  After the AI is done, five or more requests go by before the answer counts as finished (`worker.ts:1369`).
- **What works.** Gemini's existing live check passed on the Mac (6.2 s for a first answer, same session both ways).

Conventions: `docs/design.md` (one thing per screen, labels, 360 and 1,280 px), parts in `packages/protocol/src/mirror.ts`,
stand-ins in `tests/setup`, additive protocol with an entry in `docs/protocol.md`, English of the existing code.
`packages/client/src/runtime/own/codex.ts` is reviewed with Codex. All stays on `claude/modest-bohr-0t3ycz`.

## Requirements

| ID  | What                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | A file that the AI made in this answer shows in the chat by itself, wherever on the computer the AI put it (decided). See "Which files" [R1]                                               |
| F2  | A picture, PDF, Word, Excel or PowerPoint file, web page or table shows its beginning in the answer, where the AI names it. A click opens all of it beside the chat (decided) [R1]         |
| F3  | A file that the AI only names is a name with "Show". Only the owner of the chat has the button; one click brings it (decided). A code file of this answer opens its changes instead        |
| F4  | Nothing raw: each directive of ChatGPT is what it means: file, git action, review comment, suggested question. An unknown one is a plain line. Notes, `<details>`, formulas are drawn [R1] |
| F5  | Steps are one line. While it works: the current step. Then: "Ran 5 commands, changed 1 file". A click opens all, as today (decided) [R1]                                                   |
| F6  | A command is shown as the AI wrote it: a program by its name, not by its path; a wrapper of the person's own hook is left out. All of it stays in the opened step [R1]                     |
| F7  | Messages of hooks are only in "Show everything". One that stopped the message says why, in one line [R1]                                                                                   |
| F8  | The card of changes: "4 files removed" when only that happened. "Everyone can see this repository." comes when "Push" is clicked, not before [R1]                                          |
| F9  | The same for all four AIs, for chats begun here and in their apps, for every reader of the chat, live and later                                                                            |
| N1  | From "send" to the AI's program having the message: at most 0.5 s in 95 % of messages, in a chat that is going on and in a new one [R2]                                                    |
| N2  | From the last word of the AI to an answer that counts as finished: at most 0.5 s in 95 %. A large file may come later in its place, and says so [R2]                                       |
| N3  | A line of the AI is on the screen within 0.15 s, as today                                                                                                                                  |
| N4  | No file leaves the computer against "Which files"; none runs a script in our page or fetches anything                                                                                      |
| N5  | Keyboard, screen reader, 360 px, dark and light, no jump when a preview arrives                                                                                                            |

### Which files

A file goes by itself only if **all** of this holds, checked on its real path after links are followed:

1. The AI names it in its answer, or its drawing tool made it. A code file of the repository does not count: it is in the changes.
2. It was written after the message was taken (birth or change), and it is an ordinary file with one hard link.
3. It lies in the chat's folder, a temporary folder, the AI's own folder for pictures, or in Desktop, Documents or Downloads if it
   was not there before. No part of the path begins with a dot, other than that picture folder.
4. It is of a kind in `FileKind`, not empty, at most 30 MB; at most 20 per answer; text without credentials (`redactSecrets` finds none).

All else is F3. "Show" passes 2 and 3, never 4, and `.ssh`, `.aws`, `.env`, key files and the AIs' sign-ins are never offered.

## Edge Cases

Vitest with stand-ins that replay recorded answers, unless named. "browser" is `tests/e2e/mirror.e2e.ts` at 360 and 1,280 px.

| ID  | For    | Case                                                                                     | Expected                                                                                               | Test                      |
| --- | ------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------- |
| E1  | F1, F4 | R1 word for word                                                                         | The PDF's first page stands where the directive was                                                    | `refs`, browser           |
| E2  | F4     | A directive in pieces while it is written                                                | Held back until whole; at the end of the answer half of one is text                                    | `refs`                    |
| E3  | F4     | In a code block, with a backslash before it, four colons, no path, broken quotes         | Text, as in OpenAI's own reader [S1, S2]                                                               | `refs`                    |
| E4  | F4     | Single quotes, spaces round `=`, `}` and quotes inside a value, one to three colons      | Read as OpenAI does [S1]                                                                               | `refs`                    |
| E5  | F4     | 100,000 colons or brackets                                                               | Reading stays linear: under 50 ms                                                                      | `refs`                    |
| E6  | F4     | Directive with a web address (Google Docs), or `purpose="source"`                        | A link; a source is a name in the sentence, no preview                                                 | `refs`                    |
| E7  | F1     | Names with spaces, brackets, umlauts, `%20`, `#L2`, `:12`, emoji; `~`; a relative path   | Found; a line number belongs to the label                                                              | `refs`                    |
| E8  | F1     | The same file named three times, or as link and picture                                  | One preview, at the first place; then names that open it                                               | `refs`, browser           |
| E9  | F1     | Moved, renamed or deleted after it was named                                             | The newest one; if it is gone: "No longer there"                                                       | `made-files`              |
| E10 | F1     | Still being written when the answer ends                                                 | Read when its size stays; after 5 s "Show"                                                             | `made-files`              |
| E11 | F1, N4 | Old file; link to `~/.ssh/id_rsa`; hard link; device; folder; path with `..`             | Not sent. Old and allowed: "Show"                                                                      | `made-files`              |
| E12 | N4     | A web page tricks the AI into naming a private file                                      | As E11: naming is not enough                                                                           | `made-files`              |
| E13 | F1     | A copy of a private file made by the AI in this answer                                   | Text with credentials is stopped by 4. Other contents can pass: see Risks                              | `made-files`              |
| E14 | F1     | 0 bytes, 31 MB, 21 files, a zip, a video, storage full                                   | Its name with the reason in few words; the others come                                                 | `made-files`              |
| E15 | F1     | macOS does not let the app into Desktop                                                  | "Show"; a click makes macOS ask                                                                        | on the Mac                |
| E16 | F1     | The person made the file themselves while the AI worked, and the AI names it             | It is sent, as made in this answer: cannot be told apart; see Risks                                    | none, stated              |
| E17 | F1     | A later answer changes the same file                                                     | The new one under the new answer; the old stays with the old                                           | `made-files`              |
| E18 | F3     | "Show" when the computer is off, the app is old, or the file is gone                     | "Your Mac is off" and it comes when it is on; "Update Agentycs"; "No longer there"                     | `show-file`               |
| E19 | F3     | Clicked twice, in two windows, by a teammate, the founder or an AI                       | Once; others get 403 and have no button                                                                | `show-file`               |
| E20 | F3     | Lost access, deleted chat, revoked computer after the click                              | Nothing is sent                                                                                        | `show-file`               |
| E21 | F2     | PDF: damaged, with a password, 500 pages, with scripts, tall or wide pages               | First page, or the plain card; pages are drawn when near; scripts are off                              | `preview`, browser        |
| E22 | F2     | Word, Excel or PowerPoint: damaged, macros, pictures from elsewhere, 100,000 rows        | Nothing runs or is fetched; the first 500 rows; the plain card if it cannot be read                    | `preview`, browser        |
| E23 | F2     | Web page with scripts, SVG with scripts                                                  | In a frame without network, as today (`lib/preview.ts:60`)                                             | browser                   |
| E24 | F2     | Slow or lost network                                                                     | The room is there from the start; the name shows; "Try again"                                          | browser                   |
| E25 | F2, N5 | Phone browser without a PDF viewer                                                       | Works: it is drawn by us                                                                               | browser                   |
| E26 | F4     | HTML other than `<details>`, `<summary>`, `<br>`, `<sub>`, `<sup>`, `<kbd>`              | Text, as today                                                                                         | `chat-text`               |
| E27 | F4     | "$5 and $10", `$x$`, `$$…$$`, `$HOME`                                                    | Money and code stay text; a formula is one only with no space inside and no digit after                | `chat-text`               |
| E28 | F4     | Suggested question, review comment, git action done or failed                            | A button that fills the box and sends nothing; the comment with file and line; a line of what was done | `refs`, browser           |
| E29 | F5     | 1 step; 300 steps; a failed, denied or stopped one; helpers; steps between two texts     | One line per stretch between texts; "1 failed" in it; an open question is never folded                 | `parts`, browser          |
| E30 | F5     | A reader opened it, and more comes                                                       | It stays open                                                                                          | browser                   |
| E31 | F6     | Quoted path with spaces, `~`, `env X=1`, pipes, `bash -lc`, a program really named `rtk` | Only a program's own path is shortened; a wrapper is left out only if the hook changed the command     | `commands`                |
| E32 | F7     | Hook fails, blocks the message, blocks a tool, prints a lot                              | "Show everything"; the reason; the step says "Not allowed"; cut at 20,000                              | `own-codex`, `own-claude` |
| E33 | F9     | Chats from before this version; chats from the AI's own app                              | The text is read anew, raw marks go; a file still there is "Show"                                      | `follow`, browser         |
| E34 | F9     | New app with old server, old app with new server, two AIs in one chat                    | Names without previews, never an error                                                                 | `compat`                  |
| E35 | F9     | Answer copied, or given to the next AI                                                   | The file's name and address in the chat, no directive                                                  | `refs`                    |
| E36 | N1     | First message after a night; repository changed on GitHub; first use of a repository     | Starts from the copy that is there, at most 10 min old; the first use says "Getting the repository"    | `speed`                   |
| E37 | N1     | Two messages at once, stop at once, limit reached                                        | Order kept, none twice, as today                                                                       | `speed`, runs             |
| E38 | N1, N2 | Server slow or away for a moment                                                         | What the AI does not need waits behind it, and is tried again; nothing is lost                         | `speed`                   |
| E39 | N2     | The app ends between the answer and the upload                                           | After the start the file is sent; the answer was whole                                                 | `made-files`              |
| E40 | F1, N4 | Path of the person's home in names                                                       | Others see the file's name only                                                                        | `refs`                    |

F8 has none beyond its two texts.

## Tech Stack

| Layer             | Choice                                     | Version              | For        |
| ----------------- | ------------------------------------------ | -------------------- | ---------- |
| Drawing PDFs      | `pdfjs-dist`                               | 6.5.438              | F2, N5     |
| Drawing Word      | `docx-preview`, in a frame without scripts | 0.4.1                | F2         |
| Excel, PowerPoint | our `file-text.ts` with `fflate`           | 0.8.4, there         | F2         |
| Markdown          | `react-markdown`, `remark-gfm`             | 10.1.0, 4.0.1, there | F4         |
| Directives, links | own reader in `packages/protocol`          |                      | F1, F4, F9 |

### Stack Verdict

- **`pdfjs-dist`.** Fit: draws one page small and all pages large, on phones too, inside our policy (own origin, worker file served by
  us). Rivals: the browser's viewer in a frame, as today: no small first page, no iPhone viewer inside a page. A picture made on the
  Mac by `qlmanage`: no other systems, nothing for uploaded files. `react-pdf`: a layer over the same, with open worker trouble [S7].
  Cost: about 1.5 MB, loaded only when a PDF is there. CVE-2026-16633 is fixed from 6.2.108 [S6]; scripting stays off.
- **`docx-preview`.** Fit: Word with its layout, which ChatGPT's app shows [S3]. Rivals: text only, as our reader gives: no layout.
  Converting on the server with LibreOffice: hundreds of MB, and our server never converts files (`packages/protocol/src/files.ts:3`).
  Cost: a version below 1.0 with gaps in page breaks. A close call; it is behind the plain card if it fails.
- **PowerPoint** has no small reader that keeps the layout. It shows the text of each slide and says "Download for the layout".
- **Own reader** in place of `remark-directive`: that takes `:name` in ordinary text ("at 10:30", "::before") as a directive, which
  E3 forbids; the worker needs the same reader without React. It follows OpenAI's [S1, S2].
- **Two new dependencies**, both over 7 days old, Apache-2.0.

## Architecture

```
AI's program ─ text ─▶ reader (protocol/refs.ts) ─▶ refs of the part ─▶ server ─▶ chat
                          │ worker: which files?
                          ├─ made now ─▶ upload ─▶ ref gets the file's id
                          └─ else ─▶ ref "ask" ─ click ─▶ POST …/show ─▶ next claim ─▶ worker ─▶ upload
```

- **Protocol 1.21.0, additive.** A `text` part gets `refs: [{ id, kind: file|git|comment|followup|other, name, line?,
state: coming|here|ask|gone|changed|refused, why?, file? }]`, and its text a link `[name](ycs-ref:id)` in that place. No path of the computer is in it (E40): the worker keeps
  `ref → path` in its own state, erased with the chat. `POST /chats/:id/refs/show`, owner only. The answer to a claim can
  carry `file: { runId, part, n }`, as it carries `push` today (`worker.ts:413`).
- **Order.** The text comes at once with `coming`. Files go up beside it and never hold the answer (N2).
- **Screen.** `prose.tsx` draws refs in place; `components/file-preview.tsx` the small form; `preview.tsx` the large one;
  `components/steps.tsx` the one line. `lib/chat-text.ts` keeps the only list of what HTML may be.
- **Speed.** (1) The claim brings the task, the list of files and the addresses, so three requests go. (2) Marking the task as begun,
  and everything after the answer, runs beside it, in order, with retries. (3) The folder of the next answer is made when an answer
  ends and when a repository is chosen for a new chat. (4) GitHub is asked every 5 min while the app is open, and beside an
  answer, no longer before it. (5) Files of the chat that are here already are not loaded again. (6) The program of the chosen AI
  starts when the person begins to type.
- **Failure.** Whatever cannot be shown is its name and a short reason. Never raw marks, never an empty place.

## Implementation Phases

1. **Speed.** `worker.ts`, `repo.ts`, `push.ts`, `chat-files.ts`, claim in `services/runs.ts`, `scripts/live-speed.ts`: the same 20
   messages straight to the program and through Agentycs. First the times (U1), then (1) to (6). N1 to N3; E36 to E38.
   _Done when_ `tests/speed.test.ts` holds with a server that takes 0.3 s for each request, and N1 and N2 on the Mac.
2. **Refs and files.** `protocol/src/refs.ts`, `mirror.ts`, `runtime/{made-files,refs}.ts`, `own/*.ts`, `services/{parts,files,shown}.ts`,
   migration at the end of `schema.ts`. F1, F3, F9, N4; E1 to E20, E33 to E35, E39, E40. _Done when_ R1 and Gemini's seven answers,
   replayed, give the right files, and E11 to E13 pass.
3. **Previews.** `file-preview.tsx`, `preview.tsx`, `lib/preview.ts`, U5. F2, N5; E21 to E25. _Done when_ each kind is seen in
   screenshots, dark and light, at 360 and 1,280 px.
4. **Text, steps, noise.** `prose.tsx`, `chat-text.ts`, `steps.tsx`, `parts.tsx`, `branch.tsx`, `own/{codex,claude,acp-parts}.ts`.
   F4 to F8; E26 to E32. _Done when_ R1 replayed shows no line of its noise.
5. **For real.** `scripts/live-cases.ts`: the case list with real Claude, ChatGPT and Gemini on the Mac, compared with what each
   program wrote. What differs is mended, with a test first. U2 to U4. Docs: `protocol.md`, `limitations.md`, `security.md`,
   `runtime.md`. _Done when_ the objective holds and the report says what was real.

Phases 2 and 4 can go side by side after the protocol of phase 2 is there.

## Pitfalls

- A blob of a PDF has an origin of ours: PDF.js only gets bytes, and its links get `safeUrl` and no targets inside our app.
- `docx-preview` builds HTML from an untrusted file: only as text for a frame with `sandbox=""` and the policy of `framed`.
- `/tmp` and `/private/tmp` are the same place on a Mac: compare real paths only.
- The time of a file can be set by anyone, so it is never the only check.
- The worker cuts what is still growing at the last space (`own/book.ts`, `settled`): refs are read from the whole text, not the cut one.
- An AI could write `ycs-ref:` itself: such a link only finds what its own part has.
- Next.js: the worker file of PDF.js is served from our origin; `import.meta.url` alone breaks in some builds [S7].
- A fetch from GitHub beside an answer must not move the base of a chat that is going on.

## Verification

- `corepack pnpm check`, dashboard build, all e2e suites, `node scripts/check-commit-range.mjs origin/main..HEAD`.
- Each fix has a test that fails before it.
- **Case list**, each with every signed-in AI: short answer; long answer; code; table, formula, diagram, list; web search with
  sources; PDF; Word, Excel and PowerPoint; web page; table file; drawn picture; picture in, question about it; file in, file out;
  a file on the Desktop; edit with a link to the line; failed command; command that needs a yes; question with choices; plan;
  to-do list; helpers; long command; stop in the middle; second message at once; refusal; missing file; other language and
  right-to-left; slash command; model that is gone; limit (simulated: a real one cannot be had on purpose).
- Speed: `live-speed.ts`, 20 messages each, median and 95 % against the bare program. Reported as measured.

## Risks

| Risk                                                        | Likelihood | Impact | Mitigation                                                                                                            |
| ----------------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------------------------------- |
| A tricked AI copies a private file and names the copy (E13) | Low        | High   | Credentials stop it; the AI asks before most commands; the same way exists today through its folder; in `security.md` |
| A maker changes its marks                                   | High       | Medium | Unknown ones are a plain line; the case list is run before each release                                               |
| 0.5 s cannot be held far from the server or on a slow line  | Medium     | Medium | The AI waits for no more than one request; the rest is beside it                                                      |
| Codex, who reviews `codex.ts`, sees it late                 | Medium     | Low    | Announced on issue 1 when it goes to `main`                                                                           |

## Out of Scope

Reading or overlaying the makers' websites: their terms forbid it. Changing files in the preview, notes on a page, LaTeX
[S3]. Video and sound. Merge, release, deploy: asked for one by one, and `main` waits for Codex's verdict on `62e7cd6`.

## Assumptions

- **A1** PowerPoint shows the text of its slides, not the layout.
- **A2** "Everyone can see this repository." moves behind the click on "Push".
- **A3** A new chat may start from a copy of the repository that is up to 10 min old. The AI hears of newer changes when they are here.
- **A4** A formula with one dollar sign is drawn if it cannot be money (E27). Until now it never was.
- **A5** Files the AI makes are visible to all who can read the chat, as today.
- **A6** The real tests use Gemini freely, and Claude and ChatGPT for the case list once each, about 30 messages.
- **A7** No skill is installed: the ones found had 1 to 402 installs and nothing for this.

## Sources

- **S1** OpenAI's reader of directives: https://github.com/openai/codex/blob/main/codex-rs/tui/src/assistant_directives.rs
- **S2** and where it applies: https://github.com/openai/codex/blob/main/codex-rs/tui/src/markdown_render/inline_directives.rs, git and
  review: https://github.com/openai/codex/blob/main/codex-rs/tui/src/git_action_directives.rs
- **S3** Files in the ChatGPT app: https://learn.chatgpt.com/docs/artifacts-viewer
- **S4** Claude's app: views, PDF beside the chat: https://code.claude.com/docs/en/desktop
- **S5** Others with the same bug: https://github.com/agentclientprotocol/codex-acp/pull/698, https://github.com/get-bb/bb/issues/2933
- **S6** https://advisories.gitlab.com/npm/pdfjs-dist/CVE-2026-16633/, https://security.snyk.io/vuln/SNYK-JS-PDFJSDIST-18592344
- **S7** https://github.com/wojtekmaj/react-pdf/issues/1699
- **T1** OpenAI's PDF skill 26.1221.11919 on the founder's Mac, "Final Response Citations", read 2026-12-27
- **T2** Seven tasks with `agy -p` on the founder's Mac, 2026-12-27, in a folder that is deleted

## Results

- 2026-12-27, real Gemini on a Mac, 35 cases (`scripts/live-cases.ts`): 33 as they should be. The other two are fixed and wait for a second
  run: a file made again was shown as "plan (2).md", and a link named by its whole path showed that path.
- The same run showed 1.5 to 2.8 s of waiting after each answer of Gemini: a second program was started to note where the chat had ended.
  That is done beside the answers now. Also from it: archives, sounds and videos can be given, a named file is itself the button, and
  Gemini is offered only the tools that are of use in that chat, because it reads about each before it begins.
- Second run, all three AIs. The Mac lost its internet on the way, so what failed then was asked again. In the end: Gemini 69 of 69 cases,
  ChatGPT 32 of 32, Claude 32 of 33. In that one the answer was right and the script looked only for an edit, not for a command that writes.
- Agentycs adds, in an everyday chat, at most 37 ms before the AI begins and 11 ms after it, with each of the three. In a repository it is
  about 0.1 s before and 0.1 s after. The rest of the wait is the AI's own. The bare programs were not timed beside it.
- The script said yes to a connector of the person that costs money (one picture of Claude, about 190 credits). It says no to those now.
- Without internet, the programs said "plan model not specified" or "workspace routing discovery failed", and "API Error" stayed in answers of
  Claude that went on later. Now it says that there is no internet, and nothing of that is left once the answer went on.
- A file that was made in an earlier answer, and is named again, is shown without a click.
