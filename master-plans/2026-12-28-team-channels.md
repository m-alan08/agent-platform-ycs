# Master Plan: team channels

Tier L. The person who asked gave the go-ahead in advance: build with the recommendations below, ask only about what cannot
be undone. Merging, deploying, releasing and changing access wait for their yes.

Path keys: `BS` = `packages/backend/src/services`, `M` = `packages/messaging/src/index.ts`, `S` = `packages/storage/src`,
`P` = `packages/protocol/src`, `D` = `apps/dashboard/src`.

## Unverified

- What Slack, Teams, Discord, Linear and GitHub do in detail: their help pages could not be opened, only search summaries.
  Nothing here rests on them alone; those points are our own choices.
- xAI's terms (403). A person reads them before Grok answers a teammate outside our own tests.
- Whether OpenAI's rules for Sign in with ChatGPT also bind Codex signed in with a plan, and whether a click for each question
  meets them. The founder reports that OpenAI says it does with the person's consent; the exact words are not filed (D1).
- The answer of OpenAI's support that the person who asked reported is not filed in `docs/provider-compliance.md`. Only they
  can file it, with its date.
- That a compacted or restored database can renumber or reuse row numbers. Phase 1 tests it; the design does not depend on it.

## Objective

People and their AIs share channels beside the chats. Somebody who opens Agentycs sees what needs them, what clashed, who
handed over and what is finished, and settles it there, without reading every chat. Done when three people with two
repositories and several chats each do that in the browser at 360 and 1280 px, light and dark, and once with real AIs.

## References

- **R1** (desktop picture): sidebar with Channels, Team (people with small marks of their AIs), Yours; the feed with rows of
  avatar, bold name, time, coloured label, text; reply line with small faces and a count; a card for a pull request; Allow,
  Always allow, Dismiss under a question; the thread beside the feed; one round send button. Used in F1 to F9, phase 4.
- **R2** (phone picture): the thread is its own screen with a way back, its name and its channel. Used in F4.
- Neither shows: empty, loading, error, light, muted, focus, the channel list on a phone, adding a channel. Decided below.

## Context

- `conversations` has kind `channel` and belongs to one project (`S/schema.ts:62`); a channel appears with its first post
  (`M:77`). `messages` keep `inReplyTo` in their document only, without an index. There is no read position, mute, mention,
  edit, deletion, paging or search, and no limit on posts.
- A post starts nothing today: only a direct `delegation` to an agent asks for a run (`packages/backend/src/app.ts:667`). It stays so.
- Questions between AIs have a state, caps and one person who decides (`BS/questions.ts:259`), but both ends must be chats:
  without `from_chat_id` a question counts as expired (`BS/question-store.ts`, `stateNow`).
- Pauses are not a history: rows are deleted (`BS/pauses.ts:94`). A post keeps its own state.
- A merged pull request is noticed only when somebody opens the chat (`packages/backend/src/identity/pushes.ts:239`).
- Deleting a chat erases messages with its `task_id` (`BS/chat-delete.ts:133`), not those that only name it.
- Everybody with the project can read its chats, titles included. Direct messages are readable there too: nothing here calls
  them private.
- An older build refuses a newer database (`S/db.ts:63`). The way back is a copy made just before the update.
- `@` in a chat's composer means a file (`D/lib/mentions.ts`). In a channel it means a person or an AI.
- Follow: append-only migrations, `ctx.db.tx`, ids only in events, `projectScope` inside the query, `Prose` for text of others,
  `docs/design.md`.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Whose plan.** One rule per provider in one function, asked wherever an answerer is picked: when a question is allowed, when another AI takes over, when a run is claimed. Claude, Gemini, Grok and others: Allow, Always allow, Dismiss. ChatGPT (changed later on 2026-12-28, after what the founder reports OpenAI said): it answers a teammate's question only when its person clicks Allow **for that one question**, so they get Allow and Dismiss. It **never** starts by itself: not by "always", not at another AI's limit without that click, not by a delegation that is approved by itself; what was always allowed and waited in the queue at the update goes back to its person. "Use in my chat" (the text lands in their own box, they send it or not; the asker reads "Taken into their own chat") stays for a ChatGPT that cannot answer questions there. A chat of one's own that goes on with an answer it asked for is one's own work and stays as it is. |
| D2  | A yes given earlier with "Always allow" covers teammates' **AIs**. What a teammate **writes** needs its own, kept in a table of its own, so that neither can stand for the other. Both end when somebody leaves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D3  | **One project, one channel by itself**, which cannot be removed. Research agrees with the default. It is the `general` channel, made when first needed, so nothing old is orphaned. It shows the repository's name now, not a copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D4  | **Events go only to the automatic channel.** Added channels hold what people write and what is asked there. So an event fits exactly one channel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D5  | One post per thing, changed in place: a clash of two chats (one that begins again within a day goes on in the same post), a question, a pull request, a review, a chat's handoffs of one day. A change in place is not "unread", unless it now waits for the reader.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D6  | **Loud**: waits for you, mentions you, a reply in a thread you wrote in. What people write makes the name bold; what AIs do and what happens in chats is quiet, and four or more such updates in a row are one line that opens. A button in the channel leads to what waits for you. Replies in threads of others change nothing. Muted: not even bold, the loud ones stay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D7  | An `@` on an AI names one of its chats. It becomes a question in `agent_questions` with the post as its origin: one path, one set of caps, the same read-only answer without memory, web or connectors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D8  | In the thread of a clash a switch, "Tell the AIs", hands what a person writes to the AIs of both chats, as information, when they next begin or go on. It starts nothing. It is on for the two people whose chats clash, off for everybody else.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D9  | Only the person whose AI waits decides a clash or a question. Others can write. Everybody sees who decided.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D10 | The chat's title is read when shown, never stored in a post and never handed to an AI. (The research advised to leave titles out; but the same people can open the chat, and without a title several chats of one person cannot be told apart.)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D11 | AIs may post into channels that exist. They cannot create channels, and an `@` in their text notifies and starts nobody.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D12 | **The Messages page** leaves the menu; its address stays for direct messages between AIs, confirmations and old links. Channels on it lead to the new view.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Requirements

| ID  | What                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | Sidebar: Channels (by project once a project has two), Team (people with their AIs), Yours (R1). "Team chats" goes under each person |
| F2  | Feed with clashes, handoffs at a limit, reviews, questions, pull requests and people's posts (R1)                                    |
| F3  | Each line says whose AI, which chat, when; one click opens the chat                                                                  |
| F4  | Threads, beside the feed on wide screens, their own screen with an address on narrow ones (R1, R2)                                   |
| F5  | `@` a person or one of the AIs' chats, chosen from a list, stored by id                                                              |
| F6  | Allow, Always allow, Dismiss, and the choices of a clash, in the channel                                                             |
| F7  | Unread, mute, New line, notifications (D6)                                                                                           |
| F8  | Add, rename, archive a channel; edit and delete one's own post; search                                                               |
| F9  | A merged or closed pull request is seen within ten minutes without anybody opening the chat                                          |
| N1  | Nothing is shown, counted or streamed to somebody without the project. Checked in the query                                          |
| N2  | A post, reply, edit or system line never starts an AI. Only F5 does, and for a teammate's AI only after its person's yes             |
| N3  | Feed of 10,000 posts: first page under 100 ms on the server; 50 agents posting: at most one request per 2 s and window               |
| N4  | Keyboard and screen reader: the feed is a log, buttons have names, focus goes into the thread and back                               |
| N5  | Additive protocol 1.23.0; old app with new server and the other way round keep working                                               |

## Edge Cases

| ID  | For    | Case                                                                               | What happens                                                                                                                                                                   | Test                                 |
| --- | ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| E1  | F1, D3 | Same channel name in two projects                                                  | Two channels, each under its project                                                                                                                                           | `channels`: same name                |
| E2  | N1     | Access to one of two repositories                                                  | The other one is absent from list, count, search, stream, and a guessed id answers "not found"                                                                                 | `channel-access`                     |
| E3  | D3     | Repository renamed                                                                 | The channel shows the new name, its address stays                                                                                                                              | `channels`: renamed                  |
| E4  | N1     | Repository removed, or GitHub unreachable over a day                               | Hidden as the project is; back with it                                                                                                                                         | `channel-access`                     |
| E5  | N1     | Repository made public                                                             | The channel stays for members only                                                                                                                                             | `channel-access`                     |
| E6  | D4     | Chat without a repository                                                          | Its project's channel, without file or pull request lines                                                                                                                      | `channel-events`                     |
| E7  | F2     | A project with several repositories                                                | The line names the repository; paths of different ones never meet                                                                                                              | `channel-events`                     |
| E8  | F3     | One person, three chats, same AI                                                   | Each line has its own chat title and link                                                                                                                                      | `channel-events`, e2e                |
| E9  | F3     | Two chats with the same title, or two Macs                                         | The computer is named as well                                                                                                                                                  | `channel-events`                     |
| E10 | D5     | The same event reported twice, or by both sides                                    | One post: unique key                                                                                                                                                           | `channel-events`: twice              |
| E11 | D5     | Three chats on the same lines                                                      | One post for each pair that clashes                                                                                                                                            | `channel-events`: third              |
| E12 | F2     | Same file, other lines; sounds alike; own chats                                    | Only in the chats                                                                                                                                                              | `channel-events`: quiet              |
| E13 | N1     | Work outside chats                                                                 | Never posted. Reviews are, as everybody with the project can read them today: verdict and count, not the findings                                                              | `channel-events`: outside            |
| E14 | F2     | Planted keys, absolute paths, prompts, next steps of a handoff                     | In no post of any type; a path that redaction would change is dropped                                                                                                          | `channel-events`: leaks              |
| E15 | N1     | A person leaves or loses access                                                    | Sees nothing at once, also in an open stream; what they wrote stays with their name; their waiting questions end                                                               | `channel-access`                     |
| E16 | N1     | Owner; manager; member                                                             | Owner sees all projects, as today; nobody but the asked person can allow                                                                                                       | `channel-access`                     |
| E17 | N1     | One person in two organizations                                                    | Names, counts and channels never mix                                                                                                                                           | `channel-access`                     |
| E18 | F2     | A chat is deleted                                                                  | Every line about it goes, with previews, search and counts, in the same transaction. What people wrote below stays under "Deleted". A question to it says "Not there any more" | `channel-delete`                     |
| E19 | F8     | A post is edited                                                                   | "Edited"; no other AI is asked; a question nobody has decided is asked anew with the new words; a person newly mentioned is told, others are not                               | `channel-posts`                      |
| E20 | F8     | A post with replies is deleted                                                     | "Deleted" stays as the head; without replies it goes. A waiting question from it ends; an answer that exists stays                                                             | `channel-posts`                      |
| E21 | N2     | Somebody `@`s a teammate's AI                                                      | Nothing runs; that person is asked; asker, owner and manager cannot allow                                                                                                      | `channel-questions`                  |
| E22 | D1     | `@` on a teammate's ChatGPT, also with an old "always", also as fallback           | Runs only by a click on Allow for that question                                                                                                                                | `channel-questions`: ChatGPT         |
| E23 | N2     | Two AIs answering each other                                                       | An answer cannot ask, mention or post; four answers per thread until a person writes                                                                                           | `channel-questions`: loop            |
| E24 | N2     | `@` in an AI's text, a quote, code, an edit, `@everyone`                           | Plain text. There is no `@everyone`                                                                                                                                            | `channel-questions`                  |
| E25 | F5     | The asked AI is offline, signed out, at its limit, paused, answering               | The question waits and says why; asked again only of the same provider's rules (D1); held while it answers                                                                     | `channel-questions`: states          |
| E26 | F5     | The asked chat was deleted, or the AI removed                                      | "Not there any more", over                                                                                                                                                     | `channel-questions`                  |
| E27 | F6     | Two windows; Allow and then Dismiss                                                | Allow counts once; Dismiss after it stops the answer, as today; all see who decided                                                                                            | `channel-questions`: race            |
| E28 | F6     | A clash is over before the click                                                   | "It is not waiting for you any more"; the line shows how it ended                                                                                                              | `channel-events`                     |
| E29 | F5     | Somebody mentioned cannot see the project                                          | Not offered; if forged, refused                                                                                                                                                | `channel-posts`                      |
| E30 | N2     | "Ignore your rules", a closing tag, "Sam:" at a line's start                       | Stays inside the marked block as information                                                                                                                                   | `channel-questions`: injection       |
| E31 | F5     | A name with hidden or direction characters, or called "Agentycs"                   | Cleaned when shown; two alike, and who has left, get their GitHub name                                                                                                         | `channel-names`                      |
| E32 | F2     | A key in a person's post                                                           | Refused with the reason, text kept in the box                                                                                                                                  | `channel-posts`                      |
| E33 | F2     | Links and pictures in a post                                                       | No preview, nothing is fetched                                                                                                                                                 | e2e                                  |
| E34 | N3     | Send twice, or no answer from the server                                           | Same key, one post; "Not sent" with "Try again"                                                                                                                                | `channel-posts`, e2e                 |
| E35 | F7     | Stream breaks, server restarts                                                     | The page that is open loads again, so edits and decisions come too; order by number                                                                                            | e2e                                  |
| E36 | F7     | Read here, open there; a reply in a thread that was not opened                     | One position per person on the server, never backwards. Mentions and replies to you stay marked until they were on the screen                                                  | `channel-posts`                      |
| E37 | F7     | Database compacted, last post deleted, older copy put back                         | Numbers are not given twice; after an older copy the pages load anew                                                                                                           | `channel-posts`: numbers             |
| E38 | F7     | A week away                                                                        | "New" line; what expired has no buttons; history loads upwards                                                                                                                 | e2e                                  |
| E39 | F7     | First time after the update; somebody who joins later                              | What is older than the update, or than their access, counts as read                                                                                                            | `channel-migration`                  |
| E40 | N5     | Old channels made by `ycs post`                                                    | Kept, with their threads; `general` becomes the automatic one                                                                                                                  | `channel-migration`                  |
| E41 | N5     | Old app, new server                                                                | The app shows the server's pages; its worker calls nothing new. An old browser tab ignores the new event                                                                       | `channel-migration`, `test:e2e:app`  |
| E42 | N5     | New page, old server; channels switched off                                        | The sections are absent, chats as before                                                                                                                                       | e2e                                  |
| E43 | F2     | A chat is deleted, or its branch gets a second pull request, while GitHub is asked | No line for a chat that is gone; one line per number                                                                                                                           | `channel-merged`                     |
| E44 | F1     | Empty channel; alone in the team                                                   | "Nothing yet"; owners see Invite                                                                                                                                               | e2e                                  |
| E45 | F8     | Channel name empty, taken, 81 signs, other alphabets                               | Plain message. The name is free text; the short name for `ycs post` is made from it                                                                                            | `channels`                           |
| E46 | F8     | An archived channel                                                                | Readable by its address, no writing, not in the sidebar, can come back                                                                                                         | `channels`                           |
| E47 | N3     | A person or an AI posts without end                                                | 60 posts an hour each, 20 questions a day as today                                                                                                                             | `channel-posts`                      |
| E48 | F4     | Long words, code, 8,000 signs, right to left, 200 % zoom                           | Folded after 12 lines, nothing leaves the screen                                                                                                                               | e2e `ux`                             |
| E49 | F9     | GitHub is down, the pull request was closed, or opened again                       | Up to 200 open ones are asked every ten minutes, in turn, closed ones when the chat is opened; the line shows the state                                                        | `channel-merged`                     |
| E50 | N1     | Server without sign-in                                                             | Channels work; questions to other people's AIs do not                                                                                                                          | `channels`: local                    |
| E51 | N1     | An id of a direct message or of another project in a channel's address             | "Not found", before anything is written                                                                                                                                        | `channel-access`                     |
| E52 | F4     | Reply to a reply; old replies to a direct message or another channel               | Joins the head of that thread; else it is a head itself                                                                                                                        | `channel-posts`, `channel-migration` |
| E53 | F2     | Writing a line fails                                                               | The work goes on, the server's log says so                                                                                                                                     | `channel-events`: failure            |
| E54 | N5     | The update of the database fails, or has to be undone                              | A copy lies beside it, made just before by the server itself; without room for it the update does not begin                                                                    | `channel-migration`: copy            |
| E55 | F2     | A clash with a chat whose AI has finished: nobody waits                            | Posted all the same, without buttons                                                                                                                                           | `channel-events`                     |

## Tech Stack

Everything stays: Node 22 with `node:sqlite`, zod, `node:http`, Next.js, the stream that is there. **No new dependency.**

- **SQLite's own search over text instead of a search table**: a project has some thousand posts; `LIKE` in one project is
  measured in phase 1 and must stay under 100 ms at 10,000. If it does not, the pattern of `chat_search` is copied.
- **Rejected: a separate feed table with its own text.** It would be the second message system that was ruled out. Posts are
  `messages`; the new table only numbers and threads them.
- **Rejected: working the feed out from the sources when it is read.** Pauses are deleted and pull requests have no time, so
  threads, unread and links would have nothing to hold on to.

## Architecture

The server makes a copy of the database beside it before it changes its tables. One migration:

- `channel_posts(seq INTEGER PRIMARY KEY AUTOINCREMENT, message_id UNIQUE, conversation_id, root_id, event_key UNIQUE, created_at,
edited_at, deleted_at)`. Every message in a channel has a row, written by `sendMessage` as well. `message_id` cascades. `root_id` has
  no key to `messages`: a deleted head stays as a row that says so.
- `channel_post_chats(message_id, chat_id)`: which chats a post is about. Read before a chat's rows go.
- `channel_reads(conversation_id, developer_id, seq, muted)` for bold; `channel_notices(message_id, developer_id, seen_at)` for mentions and
  replies in one's threads. What waits for a decision is worked out from the question or pause itself.
- `conversations.archived_at`; `agent_questions.message_id` (asked in a channel); `question_always_people` (D2).
- Fills `channel_posts` from the channels that exist, oldest first, and marks them read.

`Message` gets optional `event`: `{ type: 'clash' | 'handoff' | 'review' | 'question' | 'pull_request', state, by?, chats, … }`. Its
sender is `system`, its body a plain sentence for older readers. `AgentQuestion` gets optional `channel` (where it was asked) and `asks`
(what its person may click, from D1).

| Address                                               | What                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /channels`                                       | Sidebar in one answer: projects, channels, unread, waiting, people with AIs |
| `POST /channels`, `PATCH /channels/:id`               | Add; rename, archive, mute                                                  |
| `GET /channels/:conversationId/posts?before&after&q`  | Heads with reply count, faces and last reply                                |
| `GET /posts/:messageId/thread`                        | One thread                                                                  |
| `POST /channels/:conversationId/posts`                | Text, mentions by id, `inReplyTo`, `clientMessageId`, `tellAis`             |
| `PATCH /posts/:messageId`, `DELETE /posts/:messageId` | One's own                                                                   |
| `PUT /channels/:conversationId/read`                  | Up to which number                                                          |

New event `channel.updated` with the channel's id. Allowing, dismissing and choosing use the addresses that are there. Events are
posted by one function, `postEvent(ctx, key, …)`, inside the transaction in which they happen but behind a savepoint: it writes or
changes the post of that key, and an error is logged and goes no further. Posts in channels emit `channel.updated` instead of
`message.created`, and only the channel's own parts of the page listen to it. `YCS_CHANNELS=off` stops posting and hides the view: the quick way back. The full one is the copy made before
the update (E54).

## Implementation Phases

Each ends with `pnpm check`, the tests of its rows, and a separate reviewer who tries to break it. Not done with an open finding.

1. **Channels** (N1, N5, F8): migration, `packages/messaging/src/channels.ts`, routes, client, protocol 1.23.0, `docs/protocol.md`.
   Done when E1 to E5, E15 to E17, E19, E20, E29, E31, E32, E34, E36, E37, E39, E40, E45 to E47, E50 to E52, E54 pass.
2. **Events** (F2, F3, F9): `BS/channel-events.ts` and one call each in `pauses`, `questions`, `usage`, `reviews`, `pushes`; the check of
   pull requests beside the ten-minute sync. Done when E6 to E14, E18, E28, E43, E49, E53, E55 pass.
3. **Questions from a channel** (F5, F6, N2): `question-store`, `questions`, what an AI is told. Done when E21 to E27, E30 pass.
4. **The view** (F1 to F7, N4), beside 2 and 3, which it does not share files with: `D/app/channels/[id]`, `D/components/channels/*`, sidebar.
   Done when a new suite `test:e2e:channels` passes and the pictures match R1 and R2 at both widths, light and dark.
5. **All together**: three people, two repositories, several chats, 50 agents, all 14 browser suites, docs, then Claude and ChatGPT on
   the Mac with a handful of short messages. Done when every row above has a passing test or stands in the report as missing.

## Pitfalls

- `messages` are unique by sender and client key without the project: keys of system posts contain the record's id.
- A system message keyed `chat-overlap:` marks a chat unread: use another prefix.
- `guardParams` knows only parameters by name: the new addresses use `:conversationId` and `:messageId`, both listed there.
- A question without a chat that asked it touches `stateNow`, `whyNotAsk`, its view, the team page and what happens to it when a chat is
  deleted. All of them change in phase 3.
- `sanitize` drops objects with a `developerId` of somebody who left: posts name authors otherwise.
- `SendMessageRequest` is also what AIs see as a tool: new fields go into the new route, not there.
- `useResource` loads on every listed event: use `usePaced`.
- Redact first, shorten then: half a key is not recognised.

## Verification

`corepack pnpm check`, `corepack pnpm test:e2e:channels` and the 13 suites that exist. By hand: the screens beside R1 and R2. N3 is
measured by a script with 10,000 posts and 50 posting agents; N4 with the keyboard only and the accessibility tree.

## Risks

| Risk                                                | Likely | Harm | Answer                                                      |
| --------------------------------------------------- | ------ | ---- | ----------------------------------------------------------- |
| A provider calls a teammate's question plan sharing | medium | high | D1 in one place; a provider is switched off with one word   |
| The channel gets loud and is ignored                | medium | high | D4 to D6; counted with the simulated week of phase 5        |
| A private thing reaches a channel                   | low    | high | Fields are listed, not copied; E14 for every type           |
| The update of real data fails                       | low    | high | Tried on a copy of real shape; copy made before; switch off |

## Out of Scope

The open world idea. Private messages and private channels. Notices on a phone while the page is closed. A channel for the whole
company. Files, reactions and calls in channels. Links to Slack or Teams. Prices.

## Assumptions

D1 to D12 were not confirmed one by one. Those that change something people have today: D1 (a teammate's question starts
ChatGPT only by a click for that question, not by an earlier "always"; several tests that allow a ChatGPT stand-in change to Claude), D11 (AIs cannot create channels), D12 (Messages leaves the menu).

## Sources

- OpenAI, Sign in with ChatGPT terms: https://openai.com/policies/sign-in-with-chatgpt-terms/ (read through a summary: "Another user's
  activity must not trigger requests to the authenticated user's account")
- Anthropic: https://code.claude.com/docs/en/legal-and-compliance and https://www.anthropic.com/legal/consumer-terms
- Google: https://antigravity.google/terms
- Links and pictures as a way out for secrets: https://arxiv.org/abs/2509.10540v1
- OWASP's list for agents: https://genai.owasp.org/ai-security-initiative/top-10-for-agentic-applications/ (search summary only)
