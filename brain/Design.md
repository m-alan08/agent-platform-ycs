# Design

The measure is Claude, ChatGPT, Devin and Linear. Full rules: `docs/design.md`. Read it before changing a screen.

- Look at how others solve it first, then draw.
- What waits for the person is a small row in the sidebar, not a card: a dot, the chat, two lines, small buttons (2027-01-01; the card was "super big and in your face"). Not shown for the chat that is open.
- One thing per screen, one main button. A list row is a name and a button.
- Labels, not explanations. Before adding, try removing.
- Never cut a warning that protects people.
- Lines, not boxes. Colour only says which AI, or how something stands.
- Four states, the same words everywhere: Working, Waiting, Needs you, Failed. Only what the server really reports.
- Motion answers somebody or shows a change. Never decoration, never a wait. Exceptions: the front page and the faces.
- Check at 360 px and 1280 px.

Why it is so: [[Decisions]].
