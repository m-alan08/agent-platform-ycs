# Master Plan: chats are as easy to handle as elsewhere

The user asked for it on 2026-12-31: deleting a chat should be easier, "right clicking a chat", and "the normal and
practical things" with it; research, then build. Decisions they did not make are under Assumptions.

## Objective

Whoever has chats renames, pins and deletes one from the list, without opening it. Channels and messages offer their
usual actions in the same way. Tier M: dashboard and Mac app, no new dependency, no change of the protocol or the data.

## Context

- Rename, pin and delete existed only in the title of the open chat (`components/chat-title.tsx`); a channel's choices
  only in its header (`components/channels/header.tsx`); an archived channel left the list with no way back beside it.
- In the Mac app a right-click did nothing, also on selected text: no `context-menu` handler (`apps/desktop/src/main.ts`).
- The server has all that is needed (`updateChat`, `deleteChat`, `channelMine`, `updateChannel`).
- `docs/design.md`: labels, not explanations. `lib/optimistic.ts`: never for deletes.

## Requirements

| ID  | What                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------- |
| F1  | One's own chat in the sidebar: Rename, Pin or Unpin, Delete, by right-click, by "…", by a long press [S1 S2 S3 S4]    |
| F2  | A channel in the sidebar: Mute or Unmute; for its maker also Rename and Archive [S5]                                  |
| F3  | After archiving from the list: "Undo" there for ten seconds [S6]                                                      |
| F4  | One's own message to an AI has Copy; so does every post in a channel                                                  |
| F5  | In the Mac app a right-click on text offers Copy, in a field also Cut and Paste                                       |
| N1  | Everything by keyboard: "…" is reached with Tab, arrows move, Escape closes and gives the focus back                  |
| N2  | A click, a click for a new tab and scrolling work as before. No menu on somebody else's chat: the browser's own comes |
| N3  | Nothing new is seen until somebody points at a row, or holds it                                                       |

## Edge cases

| ID  | For | Case                                                 | What happens                                                  | Test                |
| --- | --- | ---------------------------------------------------- | ------------------------------------------------------------- | ------------------- |
| E1  | F1  | The deleted chat is open                             | On to the start page                                          | behaviour           |
| E2  | F1  | Another chat is open                                 | It stays; the focus goes to the next row                      | behaviour           |
| E3  | F1  | The server cannot be reached                         | The question stays, with the reason; the row stays            | behaviour           |
| E4  | F1  | It was deleted meanwhile, elsewhere                  | Counts as deleted                                             | behaviour           |
| E5  | F1  | A row at the lower edge                              | The menu opens upwards, whole in the window                   | behaviour           |
| E6  | F1  | On a phone, in the drawer                            | A held row opens its menu, and not the chat; the drawer stays | behaviour           |
| E7  | F1  | A finger that scrolls                                | No menu                                                       | behaviour           |
| E8  | F1  | Somebody else's chat, for the founder                | No menu of ours                                               | behaviour           |
| E9  | F1  | An empty name, or Escape                             | The old name stays                                            | behaviour           |
| E10 | F2  | A channel that comes with a project, or is another's | Mute alone                                                    | channels            |
| E11 | F3  | Undo                                                 | It is back in the list, for everybody                         | channels            |
| E12 | F4  | A deleted post                                       | No Copy                                                       | channels            |
| E13 | F5  | Nothing selected, no field                           | No menu                                                       | `apps/desktop/test` |

## How it is built

- `components/row-menu.tsx`: a row with its menu. The menu is a `popover`: above everything, not cut by the list that
  scrolls, and still inside the drawer's dialog, where the focus may go.
- `components/channels/menu.tsx`: what is in a menu, and its keys, once for both kinds.
- `DeleteChat` in `components/chat-title.tsx`: the question, the same from the title and from the list.
- `apps/desktop/src/context.ts`: which entries a right-click has. A page that opens its own menu gets no second one.

## Pitfalls

- iOS sends no `contextmenu` for a long press: a timer of half a second, off after 10 px. The click that follows is
  swallowed. Android sends both [S7].
- Taking over the right-click is fine only when the same is reachable otherwise [S8]: hence "…".

## Not now

Undo for a deleted chat (the server erases it at once, and would have to wait), archive, "mark as unread" (here it means
news from the AI), several at once, duplicate, a link to a chat (nobody else may open it).

## Assumptions

- The question before deleting stays: it cannot be taken back.
- On a touch screen "…" is not shown; the open chat's title has the same.

## Verification

`pnpm check`, `pnpm test:e2e:behaviour`, `pnpm test:e2e:channels`, `pnpm test:e2e:app`.

## Sources

Read as search results only, for the pages could not be opened from where this was written: S1 to S6, S8.

- S1 https://help.openai.com/en/articles/8809935
- S2 https://support.claude.com/en/articles/8230524
- S3 https://www.notion.com/help/navigate-with-the-sidebar
- S4 https://slack.com/help/articles/202395258
- S5 https://support.microsoft.com/en-us/teams/chat/hide-unhide-mute-add-a-chat-to-favorites-or-mark-a-chat-as-unread-in-microsoft-teams
- S6 https://linear.app/docs/delete-archive-issues
- S7 https://developer.mozilla.org/en-US/docs/Web/API/Element/contextmenu_event
- S8 https://developer.apple.com/design/human-interface-guidelines/context-menus
