# Master Plan: adding people and AIs to a team

Tier M. Builds on `2026-12-28-team-channels.md`; departs from its D7 (an `@` names a chat) and E44 (Invite only when empty).

## Unverified

- That GitHub lets our app list who has access: the code already has a way for when it refuses (`identity/github.ts`, `rightsIn`).
  Checked once against the live server, by reading only.
- Two real computers with two real accounts. Everything else is proven with stand-ins and with one Mac.

## Objective

In any channel a person sees who is in it, adds somebody, and asks any connected AI with `@`. Done when three people and
their AIs do that in the browser at 360 and 1280 px, and once with a real Gemini in the Mac app.

## Context: what was seen on 2026-12-30, in Chrome with stand-in AIs

- "Invite" shows only in an empty channel to a founder who is alone. It opens `/projects`, where nobody can be added.
- After one post there is no way at all to add anybody. The team list is hidden while alone.
- `@` offered nothing with one's own AI connected; a teammate's Gemini appeared only after its person had a chat in that
  repository. A second AI of that person did not appear either (`apps/dashboard/src/lib/channels.ts`, `someonesOf`).
- An AI that connects shows in an open page only at the next look, up to 30 s later (`channels/data.tsx`, `TEAM_MS`).
- Joining works: who can push to the repository and signs in is in, and showed in an open page within 4 s.

## Decisions (by the founder, 2026-12-30)

| ID  | Decision                                                                                   |
| --- | ------------------------------------------------------------------------------------------ |
| D1  | People are added through GitHub, made easy. No links that go around push access            |
| D2  | `@` offers every connected AI. A teammate's still answers only after its person allowed it |
| D3  | A channel has everybody of its repository. It shows them; nothing is managed per channel   |

## Requirements

| ID  | What                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------ |
| F1  | The channel's header has a button with how many people are in it. It opens a list: people, each with their AIs and state |
| F2  | "Add people" in that list: who can push but has not joined (founder only), "Copy link", and "Add on GitHub"              |
| F3  | "Connect an AI" in that list, to the Connect page                                                                        |
| F4  | Invite in an empty channel opens the same list                                                                           |
| F5  | The link leads through the GitHub sign-in to that channel                                                                |
| F6  | `@` offers every AI that can answer in this repository, once each, then their chats                                      |
| F7  | Asking an AI that has no chat here gives a real answer in the thread                                                     |
| F8  | A new AI shows in open pages within 5 s                                                                                  |
| F9  | With two repositories or more each one is a section in the sidebar that folds, with its channels and its own "+"         |
| F10 | A folded section shows what is new in it. What is folded is remembered. The channel on the screen is always visible      |
| F11 | Adding a channel from a section has its repository chosen already; from the top it is chosen in the form                 |
| N1  | Who has not joined is shown to the founder only; nothing of other organizations or projects is shown                     |
| N2  | No answer without its person's yes; the limits of questions stay as they are                                             |
| N3  | The protocol only grows; an older app and page keep working                                                              |

## Edge Cases

| ID  | For    | Case                                                       | What happens                                                                                                                                   | Test                |
| --- | ------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| E1  | F1     | Alone; 60 people; a person without an AI                   | "Only you"; the list scrolls; the person stands without marks                                                                                  | e2e                 |
| E2  | F2     | GitHub refuses the list, is slow, or is down               | Link and GitHub button stay, no names                                                                                                          | `team-adding`       |
| E3  | F2     | Project without a repository, or several                   | No GitHub button, a line says why; one button for each repository                                                                              | `team-adding`       |
| E4  | F2     | Bots, reading access only, pending GitHub invitations      | Not listed                                                                                                                                     | `team-adding`       |
| E5  | N1     | A member, or another organization, asks for the list       | Refused; not found                                                                                                                             | `team-adding`       |
| E6  | F5     | Somebody without push access opens the link                | The sign-in says what is missing and whom to ask                                                                                               | connect e2e         |
| E7  | F5     | Already signed in; signed in to another organization       | The channel opens; the organization changes first                                                                                              | connect e2e         |
| E8  | F6     | Two AIs of one person; same names; own AI; ten people      | One row each, with the person's name; own ones first                                                                                           | unit, e2e           |
| E9  | F6     | AI at its limit, signed out, computer off                  | Offered with its state; the question waits and says why                                                                                        | `channel-questions` |
| E10 | F7     | A teammate's AI without a chat                             | Its person is asked; Dismiss leaves nothing behind in their chats                                                                              | `channel-questions` |
| E11 | F7     | Asked twice, or by two people at once                      | One place for its answers, not two; the usual limits                                                                                           | `channel-questions` |
| E12 | F7     | The AI is removed, or its person leaves, while asked       | "Not there any more"                                                                                                                           | `channel-questions` |
| E13 | F6, N1 | An AI of another project or organization, forged           | Refused                                                                                                                                        | `channel-access`    |
| E14 | F7     | The place for its answers in lists, search, founder's view | Not shown as a chat                                                                                                                            | `channel-questions` |
| E15 | F7     | An AI other than ChatGPT, Claude: Gemini, Grok             | The same                                                                                                                                       | `channel-questions` |
| E16 | F1, F2 | Phone, keyboard, screen reader, dark, long names           | A sheet at 360 px; Escape gives the focus back                                                                                                 | e2e, `ux`           |
| E17 | F9     | One repository; 30 repositories; two with the same name    | No sections; in the order of their names, beyond eight those with something new, the rest behind "Show all"; the owner's name tells them apart | unit, e2e           |
| E18 | F10    | Folded with a mention inside; storage switched off         | The number stands at the section; everything is unfolded                                                                                       | e2e                 |

## Architecture

- **Protocol 1.24.0, additive:** `PostMention` also takes `{ agentId }`. The server stores and gives back
  `{ chatId, agentId }`, which older pages know. `GET /projects/:id/joining` gives who can push and has not joined, and the
  addresses on GitHub. The routes that came with durable execution (`/workers`, `/runs/:id/events`, `/pause`) get their
  missing entry in `docs/protocol.md`.
- **An AI's place in a project:** a chat without messages, owned by the AI's person, made at the first question and kept in a
  table of its own (project, AI, chat). So all rules of `services/questions.ts` hold unchanged: Allow, limits, taking over.
  Lists of chats leave it out.
- **Page:** a new `components/channels/people.tsx`, used by the header and the empty channel.

## Implementation Phases

1. **Every AI with `@`** (F6 to F8): protocol, migration, `services/channels.ts`, `chats.ts`, `lib/channels.ts`, `data.tsx`.
   Done: E8 to E15 pass, each failing before.
2. **People** (F1 to F5): GitHub list, route, `people.tsx`, header, empty channel. Done: E1 to E7 and E16 pass.
3. **Sections** (F9 to F11): `sidebar.tsx`, `lib/channels.ts`. Done: E17 and E18 pass.
4. **Many rounds:** three people, five AIs, every way to add and ask, in the browser with stand-ins; what breaks is fixed with a
   test, until a whole round finds nothing. Then real Gemini on the Mac after the server has the change.

## Verification

`pnpm check`, all browser suites, pictures at 360 and 1280 px, light and dark. Merging, the server and a release wait for a yes.

## Out of Scope

Members per channel, links around GitHub, inviting on GitHub for the founder (the app would need the right to change access).

## Assumptions

- The names of who has not joined are GitHub names, asked for when the list opens and not stored.
- The place for an AI's answers is not opened from the channel; the thread has everything.
