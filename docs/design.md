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
