# Interface design

**Keep it as simple as possible.** Founder decision, 2026-12-23. The usual problem with an interface is
too much going on. The measure is how Claude, ChatGPT and Devin do it, for example their connector
lists: very little text, and clear at first sight.

1. **One thing per screen, one main button.**
2. **A list is a name and a button.** Details show when a row is opened.
3. **Labels, not explanations.** No introductions under headings. At most one short sentence where
   someone has to decide something. Longer help goes in `docs/`.
4. **Show only what applies now.** No empty panels, counters, badges or settings nobody needs yet.
5. **Plain words.** "Connect", "Connected", "Disconnect". No internal terms.
6. **Never cut a warning that protects people:** who can see their work, an app that is not verified, an
   action that cannot be undone. Say it in one sentence.

Before adding text or a control, try removing one. Look at the result at 360 px and 1280 px.

Reuse `List`, `Fold` and `Menu` from `apps/dashboard/src/components/ui.tsx`: a list, details that open,
and choices few people need.

Example: the dashboard's Connect page (`apps/dashboard/src/app/connect/page.tsx`).

## Attention

Taken from how Linear, Vercel, Stripe, Notion and Raycast guide the eye (their own words: "don't compete
for attention you haven't earned"; a sidebar dimmer than the work; fewer separators; fewer and smaller
icons). Audit of 2026-12-31: the pages behind "More" looked like an admin template: a boxed card in the
middle of a wide page, the title far to the left of it, up to four boxed tags on a row, and purple as
decoration.

1. **One thing leads on a screen.** The rest is `text-muted`. The sidebar is quieter than the page.
2. **One left edge.** A page's title, its section heads and the words of its rows start on the same line
   (`PageHeader`, `Page`, `List` in `ui.tsx`). A page that fills the window says `wide`.
3. **Lines, not boxes.** Rows are separated by hairlines. A box (`Panel`) is for what floats or what
   holds a form, never for a list.
4. **A row is a name and at most one word about its state**, and only when that state is not the normal
   one. "Succeeded" on every row says nothing: the time says it. Everything else shows when the row opens.
   What keeps people from being misled stays on the row: "Demo", "simulated".
5. **Colour means something.** The interface is ink on paper (`--accent` is ink). Colour is only which AI
   it is (`--claude`, `--codex`, `--gemini`) or how something stands (`--ok`, `--warn`, `--bad`). A state
   is a coloured word (`Badge`), not a boxed tag.
6. **Type:** `text-2xs` 11, `text-xs` 12, `text-ui` 13, `text-body` 15 (what one reads), `text-lg` 18 (a
   page's title). Weights 400, 500, 600. Nothing else.
7. **Space** in steps of 4 px. A row has `px-4 py-3`, a page `p-6` (16 px on a phone), sections 32 px apart.

## What an AI is doing

Nobody should have to wonder whether an AI is at work, waits, or is stuck. Taken from Cursor, Claude,
ChatGPT, Devin and Linear's guidelines for agents: working and waiting-for-you must never look the same.

1. **Four ways to stand, the same everywhere** (`lib/states.ts`, `components/standing.tsx`):

   | Standing  | Mark                                 | Means                                             |
   | --------- | ------------------------------------ | ------------------------------------------------- |
   | Working   | three moving dots in the AI's colour | An AI is at it now                                |
   | Waiting   | grey ring                            | It begins or goes on by itself                    |
   | Needs you | amber dot                            | It does not go on until a person does something   |
   | Failed    | red dot                              | It stopped. The line says why and what comes next |

2. **Only what the server says.** No percentage, no time that is left, no step that was not reported.
   The dots move only while the server says the AI works. When the connection is lost the page says so.
3. **Working shows what and since when:** the step under way and the seconds, both from the run.
4. **A failure is a sentence and a way on:** why (the run's own reason), and the button that exists for
   it (try again, sign in, open the app).
5. What somebody did shows at once and is taken back if the server refuses (`lib/optimistic.ts`).

## Motion

Like Apple's own apps: things come from where they were asked for and go back there. Never a cut, and
never a wait.

1. **It answers somebody or shows what changed.** Nothing moves for decoration. There are two exceptions:
   the front page's picture, led by the scroll bar (`components/landing/film.ts`), and the faces of the AIs
   on the start page (below).
2. **What happens all the time does not move:** another page, a list that loads, text being written. The
   page that was seen before is there at once (`useResource` keeps it), without grey shapes.
3. **In and out are the same way**, and halfway it can be turned round. No click waits for a movement.
4. **Two springs, no other curve:** `--spring` for what has a way to go, `--snap` for what answers a press
   (`globals.css`, the same numbers in `lib/motion.ts`). Nothing takes longer than 0.55 s.
5. **"Reduce motion" means none.** Everything is in the media query, or asks `still()`.
6. Only `transform` and `opacity` move, and the height of what folds.

Reuse `Pop` (what floats), `Grow` (what opens in height), `Mark` (what marks the chosen one) from
`components/pop.tsx`, and the hooks in `components/use-motion.ts`. On a phone, `useDrag` lets a finger pull what covers the page.

## Faces

Every kind of AI has a face of our own: two eyes and a mouth, the three dots of our icon
(`components/ai-faces.tsx`). Never its maker's logo, nor something that looks like it. Each person chooses colour and
icon under Settings, and sees every AI of that kind so (`lib/ai-looks.ts`, kept in the browser). The name is always
beside it or in the label, for a colour alone tells nobody which AI it is.

1. **The state is the server's.** `focused`, and marks that go up and down, only while it says the AI works. Not
   connected: grey, eyes shut, it drools and snores, and does not look at anybody. The words are in the label.
2. **For the rest it is alive** (`lib/lively.ts`): it looks at the pointer and at what is typed, hops, smiles, yawns,
   sneezes, whistles when it is caught, and gets dizzy when pressed too often. `sorry` is for a message that did not
   get through. One at a time, and nothing big while somebody types.
3. All of that only on the start page (40 px). In the sidebar (16 px) it looks, blinks and hops when pointed at. In a
   log it stands still: there it says who wrote.

The worlds at the foot of the start page (`lib/worlds.ts`) turn towards the pointer, spin when pressed, and then rest
without drawing. In a low window faces and worlds make room for the message box. No other page has art.

## Sidebar

As few places as Claude, Codex, Devin and Linear have: chats, channels, people. Behind "More" four pages at most. A
list that belongs to another page is reached from there: agents, reviews and runs from Overview, projects from Settings.

A right-click, a long press or "…" on one's own chat, and on a channel, opens the same few choices as its title
(`components/row-menu.tsx`). "…" is only seen on the row that is pointed at. What cannot be taken back is red, last, and
asks once. No menu of ours over text, nor on what is somebody else's: the browser's own is wanted there.

## Look

Apple's devices show Apple's own font, all others Inter. Colours follow the computer until somebody
chooses. Surfaces are solid: no glass. The Mac app's window has no bar of its own: whatever stands at its
top leaves `--bar` free for the three buttons.

Corners are soft, neither sharp nor bubbly, and there are four sizes (`tests/look.test.ts` holds them):

| Class          | Size  | For                                                                        |
| -------------- | ----- | -------------------------------------------------------------------------- |
| `rounded`      | 4 px  | What stands in a line of text: tags, code, links                           |
| `rounded-lg`   | 8 px  | What one presses or types in: buttons, also with only an icon, rows, boxes |
| `rounded-xl`   | 12 px | What holds things: cards, menus, code blocks, notices                      |
| `rounded-2xl`  | 16 px | The message box, a person's message, windows on top of the page            |
| `rounded-full` |       | Faces, dots, counts, switches and progress. Never a button                 |

One ring shows the keyboard's focus: grey, inside the edge, set in `globals.css` and nowhere else. A click
shows none, and neither does a text field: there the caret and the edge of the box say it.
