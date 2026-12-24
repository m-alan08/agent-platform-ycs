# Master Plan: everything people use in ChatGPT and Claude, in our chat

## Unverified

| #   | Claim                                                                                                                                                                                                                                                                                                                                                           | What verifies it                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| U1  | All of this works with a real subscription. Here Claude Code 2.1.357 and Codex 0.178.0 ran against stand-in servers.                                                                                                                                                                                                                                            | One chat with each on a person's computer, with their go-ahead |
| U2  | Codex draws pictures on the person's plan when started by us. Its own instructions say the built-in tool needs no key and saves under `$CODEX_HOME` [S10], and its events have `imageGeneration.savedPath` (generated schema). Pictures use the plan 3 to 5 times faster, according to a search summary of OpenAI's page, which this session cannot open [S11]. | One real picture                                               |
| U3  | Claude's locked-in commands work on a Mac. Tested on Linux only; the documentation says macOS, Linux and WSL2 [S4].                                                                                                                                                                                                                                             | One run on a Mac                                               |
| U4  | The "no reading the home folder" profile holds inside Codex's app server. It held in `codex sandbox` (tested); the app server started with it but reported only "workspaceWrite".                                                                                                                                                                               | First step of phase 5; without it Codex runs no code           |
| U5  | ChatGPT's upload limits (512 MB a file, 80 files in 3 hours). Search summary only; the help site is blocked here.                                                                                                                                                                                                                                               | Not needed: our own limits are below                           |

## Objective

Someone who moves from ChatGPT or Claude to Agentycs keeps the everyday features and gains three: the chat goes on with their next AI when one runs out, teammates' AIs pass on information and files, and the founder sees everything.

Done when, in a chat with Claude Code and one with Codex: a PDF is uploaded and answered about; the AI searches the web, runs code and returns a Word file that opens; the first AI runs out and the next one still has every file; an earlier message is edited and both versions remain; and every Edge Cases row has a passing test.

Tier **L**: new kind of stored data, new rights for the AI on people's computers, several packages.

## References

- **R1** Founder's request: "the exact same experience as chatting in their normal AI service", no lost features, uploads such as PDF, and the three differences.
- **R2** Pages of both services, compared below [S1] [S2] [S3].

| Feature in ChatGPT or Claude                                                                                | Here today           | This plan                  |
| ----------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------- |
| Text, model choice, thinking, tables, math, diagrams, stop, copy                                            | yes                  |                            |
| Upload PDF, Word, Excel, pictures, code; paste; drag                                                        | no                   | F1 to F5                   |
| Web search with links to sources                                                                            | no                   | F6                         |
| Running code, data analysis                                                                                 | no                   | F7                         |
| Files made by the AI: Word, Excel, PowerPoint, PDF, web pages, with preview                                 | no                   | F8, F9                     |
| Edit a message, retry, versions                                                                             | no                   | F11, F12                   |
| Rename, pin, delete, search chats                                                                           | no                   | F13 to F15                 |
| Memory, personal instructions                                                                               | no                   | F16                        |
| Projects with instructions and files                                                                        | half (team projects) | F17                        |
| Making pictures                                                                                             | no                   | F18                        |
| Answer appears while it is written                                                                          | Claude only          | F19                        |
| Connectors, skills, scheduled tasks, deep research, voice and dictation, sharing links, study mode, archive | no                   | Later part                 |
| Private chats                                                                                               | no                   | Never (founder's decision) |

## Context

- A chat is a task with runs. Every message starts a new run that is given the chat as text, at most 20,000 characters (`instructionsOf`, `packages/backend/src/services/chats.ts:490-590`). Older text is dropped: "[Earlier messages left out]".
- The worker on the person's own computer starts the unmodified app with its own login (`packages/client/src/runtime/worker.ts:365-440`). Without a repository it works in `<tmp>/ycs-runs/<run>`, with one in a git worktree on its own branch.
- Claude gets file tools only and Codex no web; the prompt forbids the network (`runtime/claude.ts`, `runtime/executor.ts`, `runtime/codex.ts`).
- The server accepts JSON up to 1 MB (`packages/backend/src/app.ts:222, 843, 1071`). It stores no file contents (`docs/security.md`, "Never collected at all").
- `ChatEntry` is a flat list ordered by time (`packages/protocol/src/chats.ts`). AIs can already send teammates' AIs text (`deliverTeamMessages`, `chats.ts:215`).
- Conventions: `docs/design.md`; protocol changes additive and announced on issue 1; migrations appended in `packages/storage/src/schema.ts`; logic in `lib/*.ts` because vitest cannot import `.tsx`; `runtime/codex.ts` is reviewed with Codex.
- **Founder's decisions, 2026-12-24:** everyday features first; uploads are kept on our server; web and code without asking, code locked in; no private chats; both versions stay after an edit; a deleted chat stays readable for the founder for 30 days; memory is visible to the person and the founder; ask before using ChatGPT for a picture.
- Builds on `2026-12-24-models-and-thinking.md`, whose Out of Scope listed uploads, edit, retry and search. **Departure** from "Never collected: file contents": files that people upload or an AI makes for them in a chat are now stored. Nothing else changes there.

## Requirements

| ID  | Requirement                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | A "+" in the message box, drag and drop, and paste add files, also in a new chat and from a phone's camera. Each shows name, progress and a remove button.                                              |
| F2  | Readable kinds: PDF; PNG, JPEG, GIF, WebP; DOCX, XLSX, PPTX; every text file (code, CSV, JSON, HTML, Markdown). 30 MB a file, 20 files a message.                                                       |
| F3  | Pasted text over 10,000 characters becomes a text file.                                                                                                                                                 |
| F4  | The AI that answers can open every file of the chat, whoever added it and whichever AI came before. Word, Excel, PowerPoint and PDF also come as text.                                                  |
| F5  | The whole chat reaches the AI: the newest part in the prompt, everything as `chat.md` beside the files.                                                                                                 |
| F6  | The AI may search the web without asking and links its sources. In a chat without a repository it may open any page; in one with a repository only search results and addresses the person wrote.       |
| F7  | The AI may run code without asking, locked in: no internet, no reading the home folder, writing only in the chat's work folder. Where the computer cannot lock it in, there is no code tool.            |
| F8  | Files the AI makes for the person appear under the answer and can be downloaded. Word, Excel, PowerPoint and PDF work without installing anything.                                                      |
| F9  | One click opens a preview beside the chat (over it on a phone): pictures, PDF, web pages in a locked frame, text, code, tables.                                                                         |
| F10 | An AI's message to a teammate's AI can carry files of its chat. The other AI can open them with its next answer.                                                                                        |
| F11 | Edit an own message, and retry an answer, also with another model. Both versions stay, with arrows "2 / 2".                                                                                             |
| F12 | The next answer goes on from the version shown, including its code branch.                                                                                                                              |
| F13 | Rename, pin and delete from a menu on the chat. Only its owner can.                                                                                                                                     |
| F14 | A deleted chat leaves every list at once. The founder can open it for 30 days under Settings. Then it is erased with its files, thinking, runs' text and search entries.                                |
| F15 | Search in the sidebar finds titles, messages, answers and file names in the chats the person can read.                                                                                                  |
| F16 | Settings has "Instructions" (one text) and "Memory" (a list). Every AI of the person gets both. AIs add to the memory; the person can add, delete and turn it off. The founder can read it.             |
| F17 | A project has instructions and files, given to every chat in it.                                                                                                                                        |
| F18 | Asked for a picture, Claude's answer offers a button "Draw with Codex" (the person's own AI's name). One click makes that one answer with it; then the chosen AI is back.                               |
| F19 | Codex's answer appears while it is written.                                                                                                                                                             |
| F20 | While working, the thinking row names the steps: "Searched the web for …", "Ran code", "Made report.docx". They stay with the answer.                                                                   |
| N1  | Safety: files are untrusted. The server decides the kind from the content, never runs or converts a file, and always sends it as a download. Previews cannot reach our page, the login or the internet. |
| N2  | Access: a file is readable by exactly those who can read its chat or project, checked at every request. An unsent one only by its uploader.                                                             |
| N3  | Size: 5 GB of files per organization (`YCS_FILES_MAX_BYTES`), 200 MB given to one answer. Extracted text at most 2 million characters a file.                                                           |
| N4  | Speed: a 30 MB file is stored in under 1 s after it arrived (measured here: 104 ms). Search under 200 ms with 10,000 messages.                                                                          |
| N5  | Backups contain the files and work as today.                                                                                                                                                            |
| N6  | Old and new server, worker and dashboard work together. An old worker is never given a chat with files.                                                                                                 |
| N7  | Minimal screens: at rest the chat gains one "+" and nothing else. Keyboard, screen reader, 360 px, dark mode, reduced motion.                                                                           |
| N8  | The server never calls a model; provider apps stay unmodified and use the person's own login on the person's own computer.                                                                              |

## Edge Cases

Tests: **C** `tests/chats.test.ts`; **F** `tests/files.test.ts` (new); **V** `tests/chat-versions.test.ts` (new); **M** `tests/person-memory.test.ts` (new); **X** `packages/client/test/runtime-executors.test.ts` with fake apps; **W** `packages/client/test/chat-files.test.ts` (new); **S** `packages/client/test/sandbox.test.ts` (new, real `bwrap`, skipped where there is none); **D** `apps/dashboard/test/*.test.ts`; **E** `tests/e2e/dashboard-behaviour.e2e.ts`; **B** existing backup tests.

| ID  | For     | Case                                                                             | Expected                                                                                                                                         | Test                   |
| --- | ------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| E1  | F1, F2  | Empty file, over 30 MB, a 21st file, unknown kind                                | Refused in the box before sending, with the reason; the other files stay                                                                         | D, E, F                |
| E2  | F2, N1  | A program named `x.pdf`; HTML named `.png`; wrong type sent by the browser       | Kind comes from the content. Unreadable content is refused                                                                                       | F                      |
| E3  | F1      | Name with `../`, control characters, 300 characters, emoji, two of the same name | Name is cleaned and cut to 120; a second one becomes `name (2).pdf`                                                                              | F, W                   |
| E4  | F1      | Connection lost halfway, removed while uploading, double click on send           | Retry on that file; removing stops it; one message only                                                                                          | E, F                   |
| E5  | F1      | Uploaded but never sent                                                          | Erased after 24 hours                                                                                                                            | F                      |
| E6  | F1      | Message with files but no text                                                   | Allowed; the title is the first file's name                                                                                                      | C, E                   |
| E7  | F1      | iPhone photo in HEIC                                                             | The browser converts it to JPEG where it can; otherwise the box says to send JPEG or PNG                                                         | D, E                   |
| E8  | F2      | PDF with a password, damaged, or scanned without text                            | The AI gets the file and a line saying why there is no text; the answer goes ahead                                                               | W                      |
| E9  | F2      | PDF over 10 pages on a computer without `pdftoppm`                               | The text version is used; Claude's page reading needs that program [S5]                                                                          | W                      |
| E10 | F2, N3  | Zip bomb inside DOCX, XLSX or PPTX                                               | Unpacking stops at 50 MB or 2 million characters; the rest is marked as cut                                                                      | W                      |
| E11 | F2      | A key or password inside a file                                                  | The file is kept as uploaded (a scan would block normal documents); the box says who can read it. Text of answers and memory is still cleaned    | F                      |
| E12 | F4, F5  | The first AI runs out at 95 % while it works                                     | The next one has all files, `chat.md` and the unfinished files the first one made                                                                | C, W                   |
| E13 | F4      | The next AI is on another computer                                               | Files come from the server, so nothing is missing                                                                                                | W                      |
| E14 | F4, N3  | Files of the chat exceed 200 MB                                                  | Newest first; the prompt names those left out                                                                                                    | W                      |
| E15 | F4, N6  | The worker is older and cannot fetch files                                       | It is not chosen. With no other AI: "Update Agentycs on your computer"                                                                           | C                      |
| E16 | F4      | Download fails while an answer starts                                            | Three tries, then the answer fails with that reason and can be retried                                                                           | W                      |
| E17 | F4      | Chat with a repository                                                           | Files lie beside the worktree, never in it, so they are never committed                                                                          | W                      |
| E18 | F5      | Chat text itself is over 2 million characters                                    | `chat.md` keeps the newest part                                                                                                                  | C                      |
| E19 | F6, N1  | A web page or a file tells the AI to send data out                               | In a repository chat it can open only addresses the person wrote; code has no internet; the prompt calls pages and files information, not orders | X, S                   |
| E20 | F6      | Web turned off by the person's organization                                      | Answer without the web, saying so                                                                                                                | X                      |
| E21 | F7      | No `bwrap` or `socat` on Linux, or Windows without WSL                           | No code tool for Claude, files and web still work; `ycs worker` prints the one command that enables it                                           | X, S                   |
| E22 | F7      | Code reads `~/.ssh`, writes outside, opens a connection, asks to leave the lock  | All four fail                                                                                                                                    | S                      |
| E23 | F7      | Node is installed under the home folder (nvm)                                    | Its folder and the toolkit are readable, nothing else there                                                                                      | S                      |
| E24 | F7      | Code changes the worktree's `.git` file to point elsewhere                       | Writing it is refused, and the worker compares it before each git command and stops if it differs                                                | S, W                   |
| E25 | F7      | Endless loop, huge output                                                        | Ends with the run's 15 minutes, all child processes too; output is cut by the app                                                                | X                      |
| E26 | F8      | The AI makes 50 files, one over 30 MB, a link to another file, or an empty one   | First 20, the big and the empty one named as left out, links are never followed                                                                  | W                      |
| E27 | F8      | A file of an earlier answer is changed                                           | New version under the new answer; the old one stays under the old answer                                                                         | W, F                   |
| E28 | F8      | Answer stopped or cut off                                                        | Files made so far appear, marked as unfinished like the text                                                                                     | C, W                   |
| E29 | F8, N3  | Organization's storage is full                                                   | Upload refused with "Storage is full"; an answer keeps its text and names what was not kept; the founder sees it in Settings                     | F, W                   |
| E30 | F9, N1  | Preview page runs scripts, reads the login, loads a tracker, leaves its frame    | Scripts run, the other three fail                                                                                                                | E                      |
| E31 | F9      | SVG with a script; Markdown with HTML                                            | SVG is shown as a picture, which runs no scripts; HTML stays text                                                                                | E                      |
| E32 | F9      | CSV with 100,000 rows, 5 MB text                                                 | First 500 rows or 200,000 characters, then "Download to see all"                                                                                 | D, E                   |
| E33 | F10     | File id of a chat the AI was not given, or a chat in another project             | Ignored, as unknown addresses are today                                                                                                          | C                      |
| E34 | F10     | The sending chat is deleted later                                                | The other chat keeps its copy until it is deleted itself                                                                                         | F                      |
| E35 | F11     | Edit while an answer is under way                                                | Not offered until it is stopped or done                                                                                                          | C, E                   |
| E36 | F11     | Edit in two tabs; the same edit sent twice                                       | Two versions; the same key gives one                                                                                                             | V                      |
| E37 | F11     | Edit the first message; versions of versions; 50 versions                        | Works at every level; arrows count correctly                                                                                                     | V, D                   |
| E38 | F11     | Chats from before this version                                                   | Shown as today, one version each                                                                                                                 | V                      |
| E39 | F12     | Edited message sits before code changes                                          | The new version starts from the branch before it; the other branch stays                                                                         | V                      |
| E40 | F12     | A teammate's message arrives while an older version is shown                     | It belongs to the newest message at that time and shows in that version                                                                          | V                      |
| E41 | F13, N2 | Teammate, their agent, or a manager tries to rename, edit or delete              | 403 from the server                                                                                                                              | C                      |
| E42 | F13     | Empty title, 500 characters, 100 pinned chats                                    | Refused; cut at the title limit; the list scrolls                                                                                                | C, E                   |
| E43 | F14     | Delete while an answer is under way                                              | It is stopped first                                                                                                                              | C                      |
| E44 | F14     | A run reports back after the delete                                              | Dropped, nothing reappears                                                                                                                       | C                      |
| E45 | F14     | Link to a deleted chat, teammate or founder                                      | Not found for the first, readable with "Deleted, erased on …" for the second                                                                     | C, E                   |
| E46 | F14     | Server was off on day 30                                                         | Erased at the next start                                                                                                                         | F                      |
| E47 | F14     | Old backups                                                                      | They still contain it; `docs/security.md` says so                                                                                                | none: documented limit |
| E48 | F15     | Quotes, `%`, `*`, one letter, umlauts, no match                                  | Taken literally; from 3 letters for text, titles from 1; "No chats found"                                                                        | C                      |
| E49 | F15, N2 | Match in a chat the person may not read, or a deleted one                        | Not in the result, not in a count                                                                                                                | C                      |
| E50 | F16     | Memory holds a password, a duplicate, 300 entries                                | Refused; ignored; the oldest automatic one goes at 200                                                                                           | M                      |
| E51 | F16     | A web page tells the AI to remember something                                    | AIs are told to keep only what the person said; each new entry shows under the answer as "Remembered: …" with "Undo"                             | M, E                   |
| E52 | F16, N2 | Teammate or their AI asks for the memory                                         | 403; it is only in the prompts of the person's own AIs                                                                                           | M                      |
| E53 | F16     | Person belongs to two organizations                                              | A separate memory in each, so no founder reads the other's                                                                                       | M                      |
| E54 | F17     | Two people edit project instructions at once                                     | The second is told it changed and sees the new text                                                                                              | C                      |
| E55 | F17, N3 | Project files over 200 MB                                                        | Refused at upload                                                                                                                                | F                      |
| E56 | F18     | No Codex, Codex at its limit, or Codex offline                                   | "Pictures need ChatGPT" without a button; at the limit the time it returns; offline as today                                                     | C, E                   |
| E57 | F18     | Picture asked in a repository chat                                               | Made in the chat's files, not in the code                                                                                                        | W                      |
| E58 | F19     | Older Codex without the app server, or it stops halfway                          | `codex exec` as today, answer whole                                                                                                              | X                      |
| E59 | F20     | Step text holds a key or is very long                                            | Cleaned and cut to 200 characters; 100 steps at most                                                                                             | X, C                   |
| E60 | N5      | Backup and restore with files; older database                                    | Files are the same afterwards; the new tables are added                                                                                          | B                      |
| E61 | N7      | 360 px, dark mode, right-to-left names, keyboard, screen reader                  | No sideways scrolling; every step works without a mouse; upload state is read out                                                                | E                      |
| E62 | F1, N2  | Signed out or removed from the project while uploading                           | 401 or 403; nothing is kept                                                                                                                      | F                      |

N4 has no edge case of its own; it is measured under Verification. N8 is a rule that E15, E20 and E58 stay inside.

## Tech Stack

| Layer                           | Choice                                                        | Version      | For            |
| ------------------------------- | ------------------------------------------------------------- | ------------ | -------------- |
| File storage                    | SQLite, contents in a table of their own                      | built in     | F1, F4, N2, N5 |
| Search                          | SQLite FTS5 with `trigram`                                    | built in     | F15            |
| Upload, download                | Raw request body on `node:http`                               | built in     | F1, F8         |
| Text of PDFs                    | `unpdf`                                                       | 3.1.0        | F4             |
| Text of Word, Excel, PowerPoint | `fflate` and about 150 own lines                              | 0.8.4        | F4             |
| Office files made by the AI     | `docx`, `write-excel-file`, `pptxgenjs`, `pdfkit`             | see verdict  | F8             |
| Claude tools                    | Claude Code's `WebSearch`, `WebFetch`, `Bash` and its sandbox | the person's | F6, F7         |
| Codex                           | `codex app-server`, `codex exec` as fallback                  | the person's | F18, F19       |

### Stack Verdict

**File contents in SQLite.** Fit: one transaction for file, message and deletion, and the existing backup, check and restore (`packages/backend/src/backup.ts`) cover files without a change (N5). Measured: 30 MB stored in at most 104 ms, read in 18 ms, 600 MB backed up in 0.7 s. Rivals: a folder beside the database needs its own backup, restore and clean-up after a crash, and `restore` could pair a database with the wrong folder. S3 needs hosting, which is on hold. Cost: the database grows, and a 30 MB write holds the server for 0.1 s; fine at 5 GB. Above that, move the one table's contents; its interface hides where they lie.

**`unpdf`.** Fit: no dependencies, 2.5 MB, read a 7-page PDF here in 117 ms. It gives Codex, which takes pictures but not PDFs (generated schema), and Claude without `pdftoppm` the text (E9). Rivals: `pdfjs-dist` is 38 MB for the same engine; `pdftotext` is not on people's computers. Cost: no text from scans.

**`fflate` with an own reader.** Fit: no dependencies, stops while unpacking (E10). Claude Code refuses `.docx` and `.xlsx` (tested). Rivals: `officeparser` reads all kinds but brings text recognition and a second PDF engine, 38 MB, to people's computers; `mammoth` reads Word only; the `xlsx` package on npm stands still since 2022. **Close call**, decided by size and by handling untrusted files: the cost is that complex layouts lose their form, and the AI can still open the original with code.

**Office toolkit in Node.** Fit: Node is there already because `ycs` needs it. The locked-in code cannot install anything, so tools must be there before. All four made a file here. Rivals: Python with `python-docx`, `openpyxl` and `matplotlib` is what the AIs know best, but Windows and new Macs have no Python; it is used where present. Cost: about 59 MB with everything, in its own package, and charts are SVG or a web page, not `matplotlib`. Pins: newest version at least 7 days old that passes `check:deps`; `docx` 9.20.0 and `write-excel-file` 4.1.23 are 1 and 2 days old today, so an earlier one. `pptxgenjs` **4.0.0**: 4.0.1 pulls an `image-size` with an open advisory [S12]. `exceljs` stands still since 2023.

**Claude's own sandbox.** Fit: tested with our flags: code ran, the home folder was not visible, the connection failed, `dangerouslyDisableSandbox` changed nothing. Rival: a container per chat would need Docker on every computer. Cost: Linux needs `bubblewrap` and `socat`, Windows needs WSL2 [S4].

**Codex app server.** Fit: tested: the answer came in pieces, a picture and an answer schema were accepted. `codex exec` has no event for a picture and no pieces of an answer [S9]. Existing: `runtime/codex.ts` with `exec`; it fails F18 and F19 and stays as fallback. Cost: a longer conversation with the program to maintain; about one new file.

Kept: `node:http` (`app.ts`), Next.js, Tailwind, `react-markdown` (`components/prose.tsx`).

## Architecture

```text
browser ── PUT file ──▶ server (SQLite: files, file_contents)
   │  message + file ids      │
   ▼                          ▼  run
 chat ◀── answer, files ── worker on the person's computer
                             work/<run>/files   chat files, *.txt, chat.md   (read)
                             work/<run>/out     files for the person         (write)
                             worktree           code, as today
                             claude | codex     web tools, locked-in code
```

**Tables (one migration)**

- `files(id, workspace_id, project_id, chat_id, run_id, message_id, owner_id, name, kind, size, sha256, created_at, deleted_at)`. Exactly one place: unsent (`chat_id` null), chat, or project.
- `file_contents(file_id, bytes)`. Separate, so no list reads it.
- `chat_search` (FTS5: chat, entry, text), filled from existing chats in the migration, then with each write.
- `person_memory(id, workspace_id, developer_id, text, source_run_id, created_at)` and `person_settings(workspace_id, developer_id, instructions, memory_on)`.
- `project_guides(project_id, instructions, version)`.
- `chats` doc: `pinned`, `deletedAt`, `leafId`. `chat_messages` doc: `parentId`, `retry`. Run doc: `chatMessageId`.

**Versions.** Messages form a tree. A message's parent is the message before it. Edit adds a sibling; retry adds a sibling with the same text and `retry: true`, whose arrows show at the answer. `leafId` is the version shown. `entriesOf`, `instructionsOf`, `chat.md` and the code base read only the path from `leafId` to the root. Without `parentId` (old chats) the parent is the message before by `seq`; a run without `chatMessageId` belongs to the last message before it.

**As built (phase 3).** Three departures, each simpler: `leafId` is not stored, the reader's place is only in the page and `GET /chats/:id?version=` shows any version. Delete does not hide the chat but takes it out of every table at once and keeps one copy for the founder in `deleted_chats`, so no list or search can show it by mistake. The founder can erase that copy early.

**As built (phase 4).** The routes are `/people/:id/memory` and `/projects/:id/guide`, so the founder needs no special address. A run's instructions can be read by the whole project, so the memory is given to a worker with its run's files and is never stored in a run.

**As built (phase 5).** U4 holds: tested in the real app server. The plan missed that the app server loads the person's own Codex settings, which `codex exec` can be told to ignore; the worker now switches off what could start something and falls back to `codex exec` when it cannot be sure (`docs/runtime.md`). `needsPicture` is a yes or no, not a description: the click asks the same message again of the AI that draws, which reads the whole chat itself, so the first answer stays as another version.

**Whole check (phase 6).** Every row under Edge Cases has a test, except E47 (a documented limit), and E20, which needs an organization that has turned the web off. In part only: E9 and E23 (what a computer has installed, and where), and E62 (signed out is tested, removed while uploading is not). The tests stand in `tests/chats.test.ts`, `files.test.ts`, `codex-app.test.ts` and `sandbox.test.ts` more often than in the files named there. N4 measured: 30 MB stored in 451 ms, search in 10,000 messages under 200 ms. N8: no model address in our code. U1 to U3 were open then: they need a person's own subscriptions.

**First real tries (2026-12-24, the founder's Mac).** Claude Code 2.1.357 on a Pro plan and Codex 0.180.0-alpha from the ChatGPT app, on a Plus plan.

- U1, Claude: read a PDF, made a CSV with the right total, used the web, ran code. 12 seconds.
- U3: the lock tests pass on the Mac with both real apps against a stand-in server: no reading of the home folder or other chats, no connection. U4 holds there as well.
- Codex had used 98% of its week, over our 95%. Claude took over the message by itself.
- Open: an answer (U1) and a picture (U2) from Codex on a real plan.
- Found and fixed: Codex inside the ChatGPT app was not found; an idle worker looked for work only once a minute, so chats started up to a minute late.

**Protocol 1.15.0, additive**

| Route                                                       | Does                                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `PUT /files?name=`                                          | Raw body. Returns `ChatFile {id, name, kind, size}`                                        |
| `GET /files/:id`                                            | Contents, `Content-Disposition: attachment`, `nosniff`, `Content-Security-Policy: sandbox` |
| `DELETE /files/:id`                                         | Unsent ones and project files                                                              |
| `POST /chats`, `POST /chats/:id/messages`                   | plus `fileIds`, `editOf`, `retryOf`; text may be empty with files                          |
| `PATCH /chats/:id`                                          | `title`, `pinned`, `leafId`                                                                |
| `DELETE /chats/:id`, `GET /chats/deleted`                   | Delete; the founder's list                                                                 |
| `GET /chats/search?q=`                                      | At most 30 chats with one excerpt each                                                     |
| `GET, PUT /me/instructions`; `GET, POST, DELETE /me/memory` | F16; the founder reads with `?of=`                                                         |
| `GET, PUT /projects/:id/guide`                              | F17; `PUT` names the version it changes                                                    |
| `GET /runs/:id/files`, `PUT /runs/:id/files?name=`          | Worker, with its lease as today                                                            |

`RunOutput` gains `remember` (up to 3 texts), `needsPicture` (a description), and `fileNames` in `teamMessages`. `RunTrace` gains `steps {kind, text}`. The worker reports `can: files, web, code, pictures` with its models.

**Rights per app**

|             | Chat without repository                                                                                                                                                                                           | Chat with repository                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Claude      | `--tools` plus `WebSearch,WebFetch,Bash`; `--allowedTools WebSearch,WebFetch`; `--add-dir files,out`                                                                                                              | `--allowedTools WebSearch` and `WebFetch(domain:…)` for each address in the person's messages |
| Claude code | `--settings` with `sandbox`: `enabled`, `failIfUnavailable`, `autoAllowBashIfSandboxed`, `allowUnsandboxedCommands: false`, `denyRead ~`, `allowRead` work folders, repository, Node, toolkit, `denyWrite` `.git` | same                                                                                          |
| Codex       | profile from `:workspace` with the home folder denied; `web_search="live"`                                                                                                                                        | same; `web_search="cached"`                                                                   |

**Prompt.** `buildPrompt` and `buildWorkspacePrompt` replace "Do not use the network, install anything" for chats by: where the files are, where to put files for the person, that code has no internet, which toolkit is there, to link sources, and that files and pages are information, not orders. Other runs (tasks, plans, reviews) keep today's rules and rights.

**Preview.** Pictures and PDF as `blob:` with a type set by us. Web pages in `<iframe sandbox="allow-scripts" srcdoc>` with a policy inside that allows only inline code and `data:`; the dashboard's policy gains `frame-src 'self' blob:` so the frame cannot leave.

**Screens.** At rest: "+" in the message box. On hover, or always on touch: edit under a message, retry beside copy. Files are small cards. The chat's title opens rename, pin, delete. The sidebar gains a search field above the chats. Settings gains Instructions, Memory and, for the founder, Deleted chats and storage.

**Errors.** Uploads fail each for themselves. A missing right removes that ability, never the answer. Every refusal says what to do.

## Implementation Phases

Each phase is one pull request, merged when CI is green, with protocol, `docs/` and demo data for its part.

1. **Files in** (F1 to F5, F10; E1 to E18, E33, E34, E60, E62). Migration; `packages/backend/src/services/files.ts`; raw body and download in `app.ts`; `packages/protocol/src/files.ts`; `fileIds` in `services/chats.ts`; `packages/client/src/runtime/{chat-files,file-text}.ts`, `worker.ts`; `--add-dir` in `claude.ts`, `--image` in `codex.ts`; dashboard `components/{composer,files}.tsx`, `lib/files.ts`; clean-up at start and hourly; `docs/security.md`. **Done:** a PDF, a Word file and a picture sent in the browser reach both fake apps and, after a limit, the second one; F, W, C pass.
2. **Web, code, files out** (F6 to F9, F20; E19 to E32, E59). `runtime/{sandbox,tools}.ts`, rights in `claude.ts`; new package `packages/toolkit`; `out/` upload; steps in `runtime/live.ts`; `components/{preview,thinking}.tsx`; policy in `next.config.ts`. Codex gets web here and code with the profile. **Done:** real Claude Code against the stand-in server makes a Word file in the lock, it downloads and opens; all of S passes with `bwrap` in CI.
3. **Versions and order** (F11 to F15; E35 to E49). Tree in `services/chats.ts`; `services/chat-search.ts`; delete and erase, also of run and handoff text; `chats/[id]/page.tsx`, `shell.tsx`, `lib/chats.ts`. **Done:** V passes, old demo chats look the same, and after erasing no table contains a test word from the chat.
4. **Memory and projects** (F16, F17; E50 to E55). `services/{memory-person,guides}.ts`, prompt, Settings and Projects pages. **Done:** something said to one AI is known to another in a new chat; a teammate gets 403.
5. **Codex like Claude** (F18, F19; E56 to E58). First U4. `runtime/codex-app.ts`, choice in `runtime/index.ts`; `needsPicture` and its button. Reviewed with Codex. **Done:** the answer appears in pieces from the real program against a stand-in server; the fallback test passes.
6. **Whole check.** Every row above, the design check at 360 and 1280 px in both modes, `docs/backlog.md`, announcement on issue 1. **Done:** Verification below is clean.

## Pitfalls

| Trap                                                                                                                                | Countermeasure                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Without a working sandbox Claude Code still runs simple commands (tested: `echo` ran) and `failIfUnavailable` did not stop it here. | The worker tests the lock itself with one command at start and leaves `Bash` out when that fails                                                |
| Sandboxed commands can read most files by default, credentials too [S4]; so can Codex (tested).                                     | `denyRead ~`; Codex profile with the home folder denied (tested in `codex sandbox`)                                                             |
| The sandbox does not cover `Read`, `Edit`, `Write` [S4].                                                                            | `--restricted` stays; a file outside was refused (tested)                                                                                       |
| `--tools` and `--allowedTools` swallow a prompt that follows them (tested).                                                         | The prompt goes in through standard input, which also lifts the length limit of a command line (200 KB failed, 600 KB on standard input worked) |
| `--sandbox` and a Codex permission profile are two systems.                                                                         | With a profile, `--sandbox` is not passed; one test reads the resulting rights                                                                  |
| `srcdoc` takes over the page's policy, and that has no rule for connections.                                                        | The frame's own policy starts with `default-src 'none'`; E30 counts hits on a local server                                                      |
| FTS5 reads quotes and operators as commands.                                                                                        | The search text is quoted as one phrase; under 3 letters titles only, by `LIKE`                                                                 |
| Erasing a chat leaves its text in runs, handoffs and tasks.                                                                         | One function erases by chat; the test searches every table                                                                                      |
| Codex saves pictures under `$CODEX_HOME`.                                                                                           | Copy from `savedPath`, only if it lies in that folder; never write there                                                                        |

## Verification

- `corepack pnpm format:check`, `lint`, `typecheck`, `test`, `check:deps`, dashboard build, the four `test:e2e` suites.
- Real programs against stand-in servers: Claude Code with a PDF, a picture, code in the lock; Codex through the app server.
- N4: a script stores 30 MB and searches 10,000 messages, printed in the pull request.
- N7: screenshots at 360 and 1280 px, light and dark, of box with files, answer with files, preview, versions, search, Settings.
- N8: `check:deps` list and a search for model addresses in `packages/backend`.
- With a person's go-ahead only: U1 to U3.

## Risks

| Risk                                                | Likelihood | Impact | Mitigation                                                              |
| --------------------------------------------------- | ---------- | ------ | ----------------------------------------------------------------------- |
| The AI is tricked by a page or file and data leaves | low        | high   | E19, E22, web limits in repository chats                                |
| A provider changes flags or the app server          | medium     | medium | Tests with fake apps, fallback E58, abilities checked at start          |
| Plans run out faster with web, code and pictures    | high       | low    | Automatic switching; pictures ask first                                 |
| Stored files raise privacy duties when hosted       | medium     | medium | Erase after 30 days, limits, clear text in the box; settle with hosting |

## Out of Scope

- **Later part, own plan:** connectors and skills, scheduled tasks, deep research, voice and dictation, sharing links, archive, sending while an answer is under way.
- Other AIs answering (Grok, Cursor, Gemini), logins, hosting, starting the worker with the computer: on hold as decided.
- Video and audio files, `.zip`, old `.doc`, `.xls`, `.ppt`, OpenDocument, EPUB. Editing files by hand in the preview. Making video.
- Private chats.

## Assumptions

| #   | Default taken                                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | 30 MB a file, 20 a message, 5 GB per organization. Claude allows 500 MB a file in chats and 30 MB in projects [S3].                                                                     |
| A2  | In a chat with a repository the AI opens only addresses the person wrote, besides search. Slightly less than the normal apps, so that code cannot be carried out through a web address. |
| A3  | Keys inside uploaded files are not searched for or refused.                                                                                                                             |
| A4  | Every member of a project can change its instructions and files.                                                                                                                        |
| A5  | The memory is on from the start, as in the normal apps, and members are told that the founder can read it.                                                                              |
| A6  | What an AI repeats from the memory in a chat can be read by everyone who reads that chat.                                                                                               |
| A7  | Deleted chats remain in backups made before.                                                                                                                                            |
| A8  | Dates and formats in Excel text may look raw; the original is there too.                                                                                                                |
| A9  | On Windows, Claude runs no code without WSL2.                                                                                                                                           |

## Sources

- S1 https://chatgpt.com/pricing
- S2 https://claude.com/pricing
- S3 https://support.claude.com/en/articles/8241126-uploading-files-to-claude
- S4 https://code.claude.com/docs/en/sandboxing.md
- S5 https://code.claude.com/docs/en/tools-reference.md
- S6 https://code.claude.com/docs/en/settings-reference.md (`sandbox.*`)
- S7 https://code.claude.com/docs/en/cli-reference.md (`--restricted`, `--tools`)
- S8 https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md
- S9 https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/exec/src/exec_events.rs
- S10 https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/skills/src/assets/samples/imagegen/SKILL.md
- S11 https://learn.chatgpt.com/docs/image-generation.md (search summary only)
- S12 https://github.com/advisories/GHSA-w3rx-r6r6-pgpr
- "Tested" and "measured": scripts run in this session on 2026-12-24.
