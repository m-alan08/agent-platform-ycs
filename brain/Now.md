# Now

As of 2027-01-01. Check `git log` and the open pull requests before relying on it.

## State
- Mac app: 0.4.12 is published (2027-01-01), for Mac and, untried by a person, Linux; the Windows build failed. It comes with the limits in the menu bar and what the worker needs for the 22 features (never seen on a Mac before release). 0.4.11 was published 2027-01-01. 0.4.10 reads Gemini's five-hour limit, and reads what is used again after each answer. 0.4.11 asks only when the AI's own app would ([[Decisions]]), tried on 2027-01-01 in every mode with real accounts (`scripts/live-modes.ts`): right for Claude and ChatGPT, for Gemini except file changes in "Default" ([[Lessons]]). Grok not yet, its plan was used up. 0.4.9 and later find updates also where many share one address.
- "Update" is tried on GitHub's Macs with every published app, also after "Later": `.github/workflows/updates.yml`.
- Server and pages run on Railway.
- Works: chats with Claude, ChatGPT, Gemini and Grok, handoff at a limit, team channels, overlap warnings, pull request on a click, dictation, self-update.
- Since 2027-01-01 (tested with stand-in AIs in Chrome, not with real ones or two devices): chats under their repository, "Needs you" on top with answers on the row, merged chats folded away, overlap told at chat start, a chat handed to a teammate, one line a day in `general`.
- Overlap test with real Claude and ChatGPT on one Mac: 7 of 8 rounds right. The miss: one feature built in two files under two names.
- Live acceptance test of agents working alone: all four stages passed ([#71](https://github.com/m-alan08/agent-platform-ycs/pull/71), not merged).

- Since 2027-01-01, all 22 of [[Feature-research]] are built (protocol 1.35.0). Tested with stand-ins, and on 2027-01-01 once with real Claude, Gemini and Grok on one Mac, without the screens (`scripts/live-features-own.ts`, `scripts/live-features-team.ts`): all passed but one finding, "Keep this pull request green" waits for its person when a check contradicts what was asked. What no person has tried is listed in `docs/limitations.md`.
- 2027-01-02 (protocol 1.36.0): the new screens have browser suites (`test:e2e:features-own`, `test:e2e:features-team`); they found 14 faults in the screens, fixed. A person's "who knows" question is no longer readable by the whole project. "Keep this pull request green" hands an answer without a change to its person. Limits say what is left before a reset; Slack gets a line about the week. Push keys are set on the hosted server.

## Next
1. The test with two people on two Macs: `docs/two-macs.md`. The practice repository exists.
2. Then the order in [[Product]]: phone app (a page for the home screen exists since 2027-01-01, untried on a phone), then cloud.

## Waits for a person
- Merge or close [#71](https://github.com/m-alan08/agent-platform-ycs/pull/71) (acceptance record) and [#86](https://github.com/m-alan08/agent-platform-ycs/pull/86) (master-plan skill).
- Answers from the AI makers before any outside pilot: [[Providers]].
- An open-source licence: the repository is public and has none. ChatGPT's sign-in needs one.
- An Apple developer account: without it macOS makes people press "Open Anyway".

## Not proven yet
- The 22 features of 2027-01-01 with real things other than the AIs: github.com (checks, issues), a phone, Slack, the menu bar on a Mac, Windows, and their screens with a person.
- Two people on two computers.
- Agents finishing whole objectives with real models after the changes of 2026-12-31; `pnpm eval` uses stand-ins.
- The usage ring with real accounts: read on a Mac on 2027-01-01 from the real programs of Claude, ChatGPT (Codex), Gemini and Grok (free plan). Still from documentation and made-up samples only: ChatGPT's and Gemini's limits of single models, Grok's paid plans, and what Claude says about the five hours once they have reset. Not seen in a browser since the changes of 2027-01-01.
- Cursor with a real account.
- Grok beyond a few chats: its free plan ran out on 2027-01-01 after 4 of 42 cases.
- Connecting the ChatGPT, claude.ai and Grok web apps to our server.
- Full list: `docs/limitations.md`.
