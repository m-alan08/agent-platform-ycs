# Master Plan: As good as their own apps, with voice

## Unverified

| Claim                                                                                                                                   | What verifies it                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A helper started by the app may use the microphone under the app's own permission. Sources explain the rule [S6], nobody shows our case | Phase 1, step 1, on the Mac, before anything else is built               |
| macOS asks for the microphone again after each update, because our signature names nobody [S7]                                          | Phase 6, by updating once                                                |
| An app without an Apple account can replace itself without "Open Anyway"                                                                | Phase 5, step 1, on the Mac. If not, F12 falls back to the link of today |
| macOS shows notices of an app without an Apple account                                                                                  | Phase 4. If not, the Dock shows a number instead                         |
| How ChatGPT and Claude do on the sentences of our voice test                                                                            | Only a person can speak to them: 5 sentences, phase 6                    |

## Objective

For a person who has Claude, ChatGPT or Gemini: no reason left to go back to the makers' own apps for a chat. This adds dictation, closes
the gaps found against their own documentation, and finishes what earlier plans left open. Done when Verification passes on the installed
app with the live server, and every line under "Left open" is done or waits only for a named person. Tier M.

## Context

**Found gaps** against the makers' documentation [S1][S2][S3]:

| They have                                                                                                     | We have today                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Dictation: the words appear while you speak, you edit, you send. Claude's sends the sound to its servers [S1] | None                                                                                                                             |
| A correction typed during an answer reaches the AI after its current step [S2]; ChatGPT has `turn/steer` [S4] | It waits until the answer is over (`backend/src/services/chats.ts:1838`)                                                         |
| A notice when an answer is done or needs you [S2][S3]                                                         | Only for questions between AIs (`dashboard/src/lib/notices.ts:42`), and the app refuses every notice (`desktop/src/main.ts:338`) |
| `@` names a file of the project [S2]                                                                          | None                                                                                                                             |
| Keys for search, find in chat, next chat, stop, last message, a list of keys [S2][S5]                         | ⌘N only (`desktop/src/main.ts:293`)                                                                                              |
| The app updates itself                                                                                        | A link to download, then "Open Anyway" again (`desktop/src/update.ts`)                                                           |

**Left open from before:** the app with previews and speed is not released (0.2.0 is out) · a real chat through the new server · real AIs in
a team (`scripts/live-team.ts`) · copies of the database only on the server's own disk (`deploy/server/start.mjs:148`) · Codex's verdict ·
two people on two computers · a real pull request by click · ChatGPT's pictures and Grok on a real account.

**Measured for this plan:** [T1] on the founder's Mac (macOS 27), on the device: 8 s of speech in 0.13 to 0.23 s, first words after 0.03 to
0.16 s. Four spoken test sentences by the Mac's own voices:

| Heard by                                  | Result                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SpeechTranscriber`                       | Good sentences and commas, but "Lockelhist", "RegX", "O off", "Vitus"                                         |
| `DictationTranscriber` with our word list | "localhost", "regex", "useEffect", "README", "taskAfter" right; fewer commas; lost words in one fast sentence |

[T2] The real Claude Code 2.1.358 against a stand-in model: a message sent during a step is in the very next request, in the same answer.
With priority `later` it waits. So F7 is possible for Claude without anything special.

**Conventions:** AGENTS.md; protocol additive and announced; `docs/design.md` (one main button, few words); bridge in
`protocol/src/desktop.ts` names no file or program; stand-ins in `tests/setup`; every fix has a test that failed before.

## Requirements

**Voice**

- **F1** A microphone button in the message box, only in the app and only where it can work. Press: listening. Words appear in the box where the
  cursor was, while you speak. Press again: done, the text stays to be edited. Nothing is sent by itself.
- **F2** While listening, the button shows that it hears you (it moves with the voice), Esc takes back what was dictated, Enter ends it and sends.
- **F3** It knows the names of this work: files and branch of the chat's repository, words of the chat, common terms of programming.
- **F4** The language is the Mac's own; another can be chosen in Settings. macOS loads a missing language once, and we say so.
- **F5** Refused microphone, none there, or taken away: one line that says what to do, with a button that opens the right settings.
- **F6** ⌃M starts and ends it.

**As good as theirs**

- **F7** What you write during an answer reaches Claude and ChatGPT at once and shows at that place in the answer. Gemini and Grok have no way for
  it: there it waits, as today, and the box says "Sent after this answer".
- **F8** A notice when an answer is done, failed, or needs you, if you are not looking at that chat. Click opens it. The Dock shows how many wait.
- **F9** `@` offers files of the chat's repository by name.
- **F10** Keys: ⌘K search, ⌘F find in chat, ⌘⇧[ and ⌘⇧] other chat, Esc stop, ↑ in an empty box your last message, ⌘, settings, ⌘/ the list.

**Finished**

- **F11** Every night a copy of the database goes to a separate Railway bucket; 30 are kept. A restore from it is tried for real.
- **F12** "Update" in the app loads, checks and installs the new version and opens it again.
- **F13** 0.3.0 is released, installed on the founder's Mac, and passes the live list there.
- **F14** A real team of AIs (founder and two people, one computer) passes `live-team.ts` on the released code.

**Numbers**

- **N1** Voice: first words at most 0.3 s after speaking begins, final text at most 0.5 s after the end.
- **N2** Voice: at least 95 % of words and 90 % of technical names right on the test set (40 sentences, 4 voices, plus 10 by the founder).
- **N3** Sound never leaves the Mac, is never written to disk, and no page can get it. Only the text reaches the page.
- **N4** Nothing here slows an answer: the overhead of today (≤ 0.05 s everyday, ≤ 0.2 s repository) stays.
- **N5** 20 answers streaming at once: each word is on the screen at most 0.5 s after the worker sent it.
- **N6** Every new control: keyboard, screen reader, 360 and 1280 px, dark, reduced motion.
- **N7** An app of 0.2.0 keeps working with the new server.

## Edge Cases

"app" = `test:e2e:app` with a stand-in helper; "mac" = by hand or script on the real Mac.

| ID  | For | Case                                                                      | Expected                                                                                             | Test                              |
| --- | --- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------- |
| E1  | F1  | macOS 13 to 25, a browser, an older app                                   | No button. macOS's own dictation still works in the box                                              | app, `connect` suite              |
| E2  | F1  | Text before and after the cursor; some text selected                      | Goes in at the cursor, or replaces the selection, with spaces as needed                              | unit `dictation.test.ts`          |
| E3  | F1  | You type while it listens                                                 | Your typing stays; what was heard so far is final, and it stops                                      | app                               |
| E4  | F1  | Silence for 60 s; 10 min of speech                                        | Stops, text stays, one line says why (as Claude's [S1])                                              | helper test, app                  |
| E5  | F1  | Nothing was said                                                          | The box is as before                                                                                 | app                               |
| E6  | F1  | Text would pass the longest message                                       | Stops there and says so                                                                              | unit                              |
| E7  | F1  | You open another chat, close the window or lock the screen                | Stops; the words stay in the draft of the chat they were said in                                     | app                               |
| E8  | F2  | Enter before the last words are final                                     | Waits for them at most 0.5 s, then sends once                                                        | app                               |
| E9  | F2  | Esc with nothing dictated, or while an answer runs                        | Ends listening only; the answer goes on                                                              | app                               |
| E10 | F3  | No repository, 50,000 files, private file names                           | Common terms only; at most 100 names, those of the chat first; names stay on the Mac and our server  | unit                              |
| E11 | F4  | Language not offered; no internet for the first load                      | English, and says so; "Needs internet once"                                                          | helper test                       |
| E12 | F5  | Refused once; allowed later in System Settings                            | Says so with a button; works at the next press without restart                                       | mac                               |
| E13 | F5  | AirPods connected or removed, microphone used by a call                   | Goes on with the new one, or stops and keeps the text                                                | mac                               |
| E14 | F1  | Helper crashes, hangs or does not start                                   | Stops in 2 s, text stays, one line; no process is left                                               | app                               |
| E15 | N3  | A page inside an answer, or a page of another address, asks for it        | Refused. Only the server's top page, in front, after a press                                         | `desktop/test`                    |
| E16 | F6  | ⌃M with a menu or dialog open, or no box on the page                      | Nothing                                                                                              | app                               |
| E17 | F7  | The answer ends just before the AI read it                                | It is sent as the next message, once                                                                 | `chats.test.ts`, `mirror.test.ts` |
| E18 | F7  | Two or five messages in a row; double press                               | All, in order, each once                                                                             | `mirror.test.ts`                  |
| E19 | F7  | With files, or a `/` command                                              | Waits for the end, as today                                                                          | `chats.test.ts`                   |
| E20 | F7  | The AI waits for your yes; the chat is paused for a clash; it was stopped | Waits with it; stopped: stays in the box as today                                                    | `mirror.test.ts`                  |
| E21 | F7  | AI changes (limit) while it waits                                         | The next AI gets it                                                                                  | `chats.test.ts`                   |
| E22 | F7  | Written by a teammate, old worker, computer went off                      | As today: waits                                                                                      | `chats.test.ts`                   |
| E23 | F7  | Edit or retry of that message; search; export                             | It counts as a message of yours; editing starts from the answer's first message                      | `chats.test.ts`, `behaviour`      |
| E24 | F8  | Two windows; the chat is open and in front; ten end at once               | One notice; none; one that says "10 chats are ready"                                                 | unit `notices.test.ts`            |
| E25 | F8  | Private text                                                              | The chat's name and the state, never the answer                                                      | unit                              |
| E26 | F8  | macOS says no, or Do Not Disturb                                          | The Dock number stays; Settings says "Off in macOS"                                                  | mac                               |
| E27 | F9  | An e-mail address, `@` in code, no match, file with spaces                | No list, no list, closes, quoted                                                                     | unit                              |
| E28 | F9  | GitHub not reachable; private repository; no right to it                  | No list; only for people who may read it                                                             | `connect` tests                   |
| E29 | F10 | Keys while a menu, dialog or IME is open; German keyboard for `[`         | The menu has them; by position of the key                                                            | `behaviour`                       |
| E30 | F10 | Find: none, 1,000 hits, a closed step                                     | "0"; next and previous; closed steps are opened when hit                                             | `behaviour`                       |
| E31 | F11 | Bucket down, wrong key, half an upload, 5 GB                              | The night's local copy stays, the log says it, it tries again; a half file never replaces a good one | `deploy/server` tests             |
| E32 | F11 | No bucket set (own server)                                                | As today                                                                                             | same                              |
| E33 | F11 | Someone deleted a chat                                                    | Gone from copies after 30 days, as the 30 days of today                                              | docs                              |
| E34 | F12 | Wrong signature, older version, damaged or half file, no space            | Refused, old app goes on, one line                                                                   | `desktop/test`                    |
| E35 | F12 | Opened from the disk image, or the folder may not be written              | The link of today                                                                                    | `desktop/test`, mac               |
| E36 | F12 | An AI is answering; power lost in the middle                              | Asks first; the old app is still there and opens                                                     | `desktop/test`                    |
| E37 | F12 | From 0.2.0                                                                | Once more by hand: 0.2.0 has no updater                                                              | mac                               |
| E38 | F13 | Old app and new server; new app and old server                            | Both work; what is missing is not shown                                                              | `appe2e`, 0.2.0's own tests       |

F14 has no cases of its own: the script holds them.

## Tech Stack

| Layer         | Choice                                                           | Version             | Serves       |
| ------------- | ---------------------------------------------------------------- | ------------------- | ------------ |
| Speech        | Apple `SpeechAnalyzer` with `DictationTranscriber` and our words | macOS 26+           | F1–F4, N1–N3 |
| Helper        | One Swift file, compiled at packaging                            | Swift 6 of Xcode 26 | F1           |
| Build machine | `macos-26` instead of `macos-15` [S8]                            | GitHub, fixed label | F1           |
| Copies        | Railway bucket, S3 `PUT` signed with `node:crypto`               | none added          | F11          |
| Update        | Own: Ed25519 with `node:crypto`, GitHub release                  | none added          | F12          |

No new package. The rest stays: Electron 45.8.2, Next.js, `node:sqlite`.

**Speech.** Fit: on the device, so faster than sending sound (T1), free, private (N3), takes our words (F3), and a file for macOS 13 still builds
with it (55 KB, tried). Rivals: the browser's own recognition fails in Electron with "network" and sends the sound to Google [S9]; OpenAI's
or another paid service costs money per minute and needs a key, which the team would pay; Whisper turbo adds about 560 MB to load [S10] and
was measured slower than Apple's by others [S11]; `SpeechTranscriber` misses technical names, and our words had no effect on it (T1). Cost:
macOS 26 only, fewer commas. **Close call**, decided by measuring: phase 1 runs both on the test set. If neither reaches N2, both listen at
once and names from the word list win over the other's sentence. If that fails too: stop and ask.

**The helper records, not the page.** The page would need the microphone for good; so it gets only text (N3).

**Bucket.** $0.015 per GB and month, uploads $0.05 per GB [S12]. Litestream would copy every second, but is one more program in the server and
0.5.0 had restore errors [S13]; a night's copy exists already and only needs to leave the disk. Cost: up to a day can be lost.

**Update.** Electron's updater needs an Apple signature [S14], which we do not have. Sparkle would do the same as ours with a framework to embed.
Cost: about 150 lines that must be right; hence E34 to E36.

## Architecture

```
box ── window.agentycs.dictate() ──> app (asks macOS once) ──> helper "dictate" (microphone → words)
 ^                                        |  JSON lines: listening · level · text(final?) · end(why)
 └──────────── text only ─────────────────┘

message during an answer ─> server: kept as "next", offered in /runs/:id/orders ─> worker ─> Claude: stdin · ChatGPT: turn/steer
                                     └─ taken: a part `said` in the answer · not taken when it ends: sent as next
```

- `AppBridge` (additive): `dictation?: { can(), start({ words, language? }), stop(), cancel(), languages() }`, event `onDictation`; `update?()`;
  `find?(text, next)`; `waiting?(n)` for the Dock.
- Protocol 1.22.0 (additive): order `say { id, text }`, `POST /runs/:id/said { ids }`, `PartOf<'said'>`, `ChatDetail.takesMore`,
  `GET /projects/:id/repositories/:name/files?q=` (names from GitHub, kept 2 min, only for who may read the repository).
- A message is given to the AI by one owner at a time: the server marks it offered under the run's lease, and only `said` or the end of the
  run settles it. So it is never lost and never twice (E17, E18).
- Update: the release has `Agentycs.zip` and `Agentycs.zip.sig`. The public key is in the app, the private one is a secret of the release job. Unpacked
  beside the app, checked (`codesign --verify`, name, version), then two renames; the old one is kept until the new one has started.

## Implementation Phases

1. **Voice, the heart** (F3, F4, N1, N2). First try the microphone from a helper inside the packaged app on the Mac. `apps/desktop/speech/dictate.swift`,
   `build.mjs`, `scripts/voice-cases.ts` with the test set. _Done: N1 and N2 measured on the Mac, table in this plan._

   Measured on 2026-12-27 on the founder's Mac (macOS 27), 40 sentences read by four voices of macOS, not by people:

   | Voice    | Words  | Technical names |
   | -------- | ------ | --------------- |
   | Daniel   | 97.0 % | 92.6 %          |
   | Karen    | 92.2 % | 77.8 %          |
   | Moira    | 94.9 % | 92.6 %          |
   | Samantha | 97.3 % | 96.3 %          |
   | All      | 95.3 % | 89.8 %          |

   First words after 0.44 s, a whole sentence after 0.62 s (95 %, with the start of the program). So N2 holds for words and is missed by
   0.2 points for names. The rules were not fitted to these sentences any further.

2. **Voice in the box** (F1, F2, F5, F6). `desktop/src/{dictation,main,bridge,preload}.ts`, `protocol/src/desktop.ts`,
   `dashboard/src/components/{composer,dictate}.tsx`, `lib/dictation.ts`, Settings row. _Done: E1 to E16._
3. **Speak into an answer** (F7). `protocol`, `backend/services/chats.ts`, `own/{claude,codex,answer}.ts`, `worker.ts`, `parts.tsx`. _Done: E17 to E23,
   with the real Claude Code and Codex programs before stand-in models._
4. **Notices, `@`, keys** (F8, F9, F10). `lib/notices.ts`, `main.ts` (permission for our address only), `composer.tsx`, `shell.tsx`, a small
   find bar. _Done: E24 to E30._
5. **Copies and updates** (F11, F12). First try replacing an app on the Mac. `deploy/server/{start,bucket}.mjs`, `desktop/src/update.ts`, `release.yml`.
   _Done: E31 to E36, and a copy from the bucket opened with all its chats._
6. **Everything together** (F13, F14, N4 to N7). All suites, all real cases, load, merge, server, release 0.3.0, install, live list. _Done: Verification._

Phases 3 to 5 do not depend on each other. One helper agent may take 4 and 5.

## Pitfalls

- `SpeechAnalyzer` shows early words and corrects them: replace the early text, never append. [T1]
- Our words had no effect on `SpeechTranscriber`. [T1]
- A signature that names nobody makes each version a new app for macOS, which may ask for the microphone again [S7]: E12's line covers it.
- Electron puts texts for camera and Bluetooth into the app (`Info.plist`, seen on the Mac): remove those, write our own for the microphone.
- Priority `now` ends the current step and gives two results [T2]: use none.
- `turn/steer` needs the turn's id and fails when it is over [S4]: then E17.
- The live script once spent the founder's ElevenLabs credits: connectors that cost money stay refused.

## Verification

- `pnpm check`, dashboard build, all 13 suites and the new cases, each new test seen failing first.
- `scripts/voice-cases.ts` on the Mac: N1, N2. The founder reads 10 sentences once, and 5 to ChatGPT and Claude, to compare.
- `scripts/live-cases.ts` with real Gemini (69), ChatGPT (32), Claude (33) and new ones: correction during an answer, `@` file, dictated text.
- `scripts/live-team.ts` with the real Claude and Gemini.
- `scripts/load.ts` (new, about 60 s): 5 people, 20 answers at once: N5.
- 0.2.0's own tests against the new server: N7.
- On the installed 0.3.0 with the live server: sign in, one chat per AI, PDF shown, dictate, correct during an answer, notice, `@`, find, update.
- It is said for each result whether an AI was real or a stand-in.

## Risks

| Risk                                                 | Likelihood | Impact | Mitigation                                                                                                |
| ---------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------------------- |
| macOS does not give a helper the microphone          | Medium     | Medium | Tried first. Else the app's own window records in a hidden page of ours and hands the sound to the helper |
| Voice is worse than ChatGPT's with accents           | Medium     | High   | N2 with real voices before release; the word list                                                         |
| The update key leaks                                 | Low        | High   | Only in the release job; made on the Mac, never shown; a new key needs one manual update                  |
| Codex's late verdict asks for changes in merged code | Medium     | Medium | Announced; findings are fixed first                                                                       |

## Out of Scope

Voice calls and reading aloud, dictation in browsers and on older macOS (your choice). Things only the makers' apps can do: their websites,
computer use, their browser pane, scheduled tasks. A terminal, comments on lines of a change, suggested next messages: next plan. Windows, phone app, prices.

## Assumptions

- **A1** "Confirm and start" also allows: merging to `main`, updating the live server, making the bucket (a few cents a month), releasing 0.3.0 and
  installing it on your Mac, once all checks pass. Codex's review is still open, and I say so each time.
- **A2** Dictated text is never sent by itself, as in ChatGPT's app [S3].
- **A3** A correction during an answer reaches the AI at once. This replaces "is sent after it" of the plan of Dec 25.
- **A4** Notices are off until you press "Notify me", as today.
- **A5** The copies in the bucket are private but not locked with a second key: a lost key would make them worthless.
- **A6** Real tests use Gemini freely, Claude and ChatGPT for one full run each.

**Only a person can:** speak the 10 sentences and allow the microphone (you) · Codex's verdict, and Alan as the second person on a second
computer (Alan) · install the GitHub App on corner-shop for a real pull request (you) · sign in to Grok (you).

## Sources

- **S1** https://code.claude.com/docs/en/voice-dictation
- **S2** https://code.claude.com/docs/en/desktop
- **S3** https://learn.chatgpt.com/docs/prompting#use-voice-dictation and https://learn.chatgpt.com/docs/notifications
- **S4** https://learn.chatgpt.com/docs/app-server (`turn/steer`)
- **S5** https://learn.chatgpt.com/docs/reference/commands
- **S6** https://www.qt.io/blog/the-curious-case-of-the-responsible-process, https://developer.apple.com/forums/thread/678838
- **S7** https://developer.apple.com/forums/thread/795739
- **S8** https://github.blog/changelog/2026-02-26-macos-26-is-now-generally-available-for-github-hosted-runners/
- **S9** https://groups.google.com/a/chromium.org/g/chromium-dev/c/RBZXqc0Zvmc
- **S10** https://huggingface.co/OpenASR/whisper-large-v3-turbo
- **S11** https://www.macstories.net/stories/hands-on-how-apples-new-speech-apis-outpace-whisper-for-lightning-fast-transcription/
- **S12** https://docs.railway.com/storage-buckets/billing
- **S13** https://mtlynch.io/notes/hold-off-on-litestream-0.5.0/
- **S14** https://www.electronjs.org/docs/latest/tutorial/code-signing
- **T1** Four sentences by the Mac's voices, macOS 27, 2026-12-27
- **T2** Claude Code 2.1.358 before `tests/setup/scripted-claude-api.ts`, 2026-12-27
