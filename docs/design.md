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

## Motion

Like Apple's own apps: things come from where they were asked for and go back there. Never a cut, and
never a wait.

1. **It answers somebody or shows what changed.** Nothing moves for decoration. The front page
   is the exception: its picture is led by the scroll bar (`components/landing/film.ts`), and rests
   within five seconds after somebody moved.
2. **What happens all the time does not move:** another page, a list that loads, text being written. The
   page that was seen before is there at once (`useResource` keeps it), without grey shapes.
3. **In and out are the same way**, and halfway it can be turned round. No click waits for a movement.
4. **Two springs, no other curve:** `--spring` for what has a way to go, `--snap` for what answers a press
   (`globals.css`, the same numbers in `lib/motion.ts`). Nothing takes longer than 0.55 s.
5. **"Reduce motion" means none.** Everything is in the media query, or asks `still()`.
6. Only `transform` and `opacity` move, and the height of what folds.

Reuse `Pop` (what floats), `Grow` (what opens in height), `Mark` (what marks the chosen one) from
`components/pop.tsx`, and the hooks in `components/use-motion.ts`. On a phone, `useDrag` lets a finger pull what covers the page.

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
