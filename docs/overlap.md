# Overlapping work, before a pull request

What can go wrong when two people's AIs work in one repository, what finds it, and what does not yet.

- **Compare**: `ycs repo clash <branch> <branch>` (`packages/client/src/runtime/clash.ts`). It reads commits, runs
  nothing, and separates what is certain (`Clash`) from what is worth a look (`Look`). Every row marked with it has a
  test in `tests/clash.test.ts`.
- **Notice** (1.20.0): both people and both AIs are told while they work, before either has a pull request.
  `packages/backend/src/services/overlaps.ts`, tests in `tests/overlap.test.ts`.
- **Wait** (1.20.0): when git could not merge the two, one of them stops and asks its person (below).
  `services/pauses.ts`, `packages/client/src/runtime/work.ts`, tests in `tests/overlap-pause.test.ts` and `tests/work.test.ts`.

Notice and Wait are on the branch, not on the server that runs. They need the new server and the new app.

## The cases

| Case                                                              | Found by                                       | State                         |
| ----------------------------------------------------------------- | ---------------------------------------------- | ----------------------------- |
| Both change the same lines                                        | Wait, Compare                                  | Works                         |
| Same file, far apart                                              | Notice, Compare says "look"                    | Works                         |
| One changes a file that the other one removes                     | Wait, Compare                                  | Works                         |
| One moves a file that the other one changes                       | Compare                                        | Works                         |
| Both make a new file of the same name                             | Wait, Compare                                  | Works                         |
| File names that differ in capitals only (one file on a Mac)       | Compare                                        | Works                         |
| The same fix twice: it merges, so git says nothing                | Compare                                        | Works                         |
| The same helper written twice, same name, two files               | Compare                                        | Works                         |
| One renames or removes what the other one starts to use           | Compare                                        | Works                         |
| One changes what a function takes, the other one calls it         | Compare                                        | Works for one-line signatures |
| A server address or setting moves, the other one starts to use it | Compare                                        | Works                         |
| Two database steps with one number, or after the same step        | Compare                                        | Works                         |
| Two versions of one package                                       | Compare                                        | `package.json` only           |
| Lock files and built files                                        | Kept quiet: they are made anew                 | Works                         |
| One is merged already, also squashed; one builds on the other     | Kept quiet                                     | Works                         |
| A branch that is only behind `main`                               | Kept quiet: it disagrees with `main`           | Works                         |
| **Same goal, other files, other names**                           | Requests compared (below)                      | Open                          |
| Doing again what somebody finished last week                      | Requests compared with merged work             | Open                          |
| Someone types by hand, or uses an AI outside Agentycs             | Compare, once it is a branch                   | Only when pushed              |
| Changes by commands (`sed`, formatters)                           | Notice, Wait: the worker looks every 5 s       | Works                         |
| A formatter over the whole repository                             | Compare finds each file; one line would do     | Noisy                         |
| Two AIs of one person                                             | Compare                                        | Works by hand                 |
| Two repositories that share an address or a data format           | –                                              | Open                          |
| Same port, same test database on one computer                     | Each chat has its own folder, not its own port | Open                          |
| A function means something else, its first line is the same       | Tests on both changes together                 | Open                          |
| Someone claims work and goes home                                 | Tasks show inactive owners after 2 hours       | Tasks only, not chats         |

For "means something else", the honest check is to merge both changes in a throwaway folder and run the tests.
`merge-tree` gives that folder without touching anybody's; it costs one test run for each pair.

## Measured

**With real AIs (2026-12-26):** Claude (Sonnet) on both sides, on one Mac, `scripts/live-overlap.ts`. The work was real, the
two people were not, and the rounds were written by the same author as the check.

| Round                           | Expected | Result                                                                         |
| ------------------------------- | -------- | ------------------------------------------------------------------------------ |
| Same file, same time            | warn     | found                                                                          |
| Same file, one after the other  | warn     | found                                                                          |
| Same feature, different files   | warn     | **1 of 2**: found when both AIs chose the same function name                   |
| One renames what the other uses | warn     | found                                                                          |
| Two next database steps         | warn     | found                                                                          |
| An address of the server moves  | warn     | 2 of 2, but only as "same file"; the address itself is named since then (test) |
| Nothing to do with each other   | quiet    | quiet                                                                          |
| Same words, other work          | quiet    | quiet                                                                          |

**Claude against ChatGPT (2026-12-27):** the same rounds on the same Mac, both on real plans: 7 of 8 right, answers in 9 to 49 s.
The miss is the same one: `src/excel.js` and `src/export.js`, one feature under two names. This compared finished branches; the
live warning and the wait were not part of it.

**Again (2026-12-31):** Claude against ChatGPT, 4 of 8 right: without a person's own setup, an AI was forbidden the files of
every earlier chat and refused to work. With that gone 7 of 8, and the miss is the known one.

**On this repository's own history:** 100 pairs of nearby commits, each put side by side on one base: 1 certain, 5 "look", 94
quiet, at most 0.12 s each. 60 more pairs could not be put side by side. For the two branches known to conflict
(`62e7cd6` and `40dabc1`) it names exactly the four files that git refuses.

**Do two requests mean the same?** Forty written pairs (`tests/fixtures/request-pairs.ts`), fixed before anything was tried:

| How                                             | Missed, of 20 | False alarms, of 20 |
| ----------------------------------------------- | ------------- | ------------------- |
| Two shared words (how tasks are compared today) | 18            | 9                   |
| One shared word                                 | 10            | 14                  |
| A small AI, asked once, without the answers     | 2             | 2                   |

The last line is one try, on English pairs mostly, written by an AI too. Pairs from real chats have to replace them.

**So:** do not mend the word list. Our server calls no model, but each person's AI already reads the titles of the other
chats when it starts. Let that AI judge, with the question used in the measurement, and say so through a tool. The
first one that started is told as well since 1.20.0.

## Telling the AIs sooner

| AI              | Can it hear something in the middle of its work?                                             |
| --------------- | -------------------------------------------------------------------------------------------- |
| ChatGPT (Codex) | Yes: `turn/steer`, already used for chats that a person writes in from here (`own/codex.ts`) |
| Claude          | At its next tool call, through the answer of one of our tools or a hook. To be tried         |
| Gemini, Grok    | Not in what we use of them. Only with the answer of one of our tools, or the next message    |

No AI can be made to call a tool first. What can be made sure of is on our side: the first change of a file is seen by
the worker, and a tool answer or a pause can come right after it.

## When an AI ignores the warning

Decided on 2026-12-27: always warn; wait only on a certain clash, and only the one that changed less there.

- **Certain** is what git itself refuses: both started from the same state of a file and changed the same or touching lines, one
  deleted what the other changed, or both made the same new file. Held against `git merge-tree` in a test with changes at random:
  no false alarm and no miss in 150 pairs (60 of them in the test).
- **Not certain**, so only a line on the screen: other lines, a moved file, another state of the file, binary files, similar requests.
- Every 5 seconds the worker looks at what its AI changed. The one with fewer changed lines in those files stops; at a
  tie, the one that began later. What it changed is saved, and it goes on from there in the same answer.
- Its person sees **Go on**, **Leave it** and **Split it**. The AI is told what was chosen. No answer in 10 minutes: it goes on, and
  the warning stays in both chats.
- Once for two chats. If the one with less has answered already, nobody stops. One's own two chats never stop each other.
- An AI that works in its person's own folder, or in its own app, is not stopped: what lies there may be the person's.
- Leaving and splitting are told to the AI, not enforced. The warning goes away when the lines are no longer changed.

**Tried** with stand-ins for the AIs: server, workers, git and the screen were real.

**With real AIs (2026-12-27):** Claude and ChatGPT on one Mac, `scripts/live-overlap.ts claude,codex same-lines`, once for each
choice. A script chose, nobody clicked on the screen. Both people were warned after 15 to 20 s, ChatGPT waited after 17 to 24 s:

| Choice   | What ChatGPT did then                                                                   | Clash left |
| -------- | --------------------------------------------------------------------------------------- | ---------- |
| Go on    | Its change in the same lines, and told its person of the other one                      | Yes        |
| Leave it | Took its change to `src/price.js` back; its new tests fail until Ann's file has the tax | No         |
| Split it | Put the tax into a file of its own, and said what Ann still has to connect              | No         |
