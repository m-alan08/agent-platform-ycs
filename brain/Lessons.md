# Lessons

Update a line when it changes. Do not add duplicates.

## Working
- **A simulated AI proves little.** Codex's reminder passed all its tests and never reached the model; only a live run showed it.
- One session per working copy. On 2026-12-13 two Claude sessions wrote in the same one and took each other's server down.
- Check `git status` before saying what is pushed. It was reported wrongly once.
- Record who builds what before starting: two agents built the same inbox reminder.
- Test scripts must refuse connectors that cost money. One spent about 190 of the founder's credits on a picture.

## Release and server
- **Merges only deploy while Railway's GitHub App is installed on the repository.** On 2026-12-31 four merges waited and nothing said so.
- Look for the tag before promising a version: 0.4.8 was published by another session while a fix still waited for it.
- A tag is not a release: 0.4.5 was tagged but never came out, because the app's test failed on GitHub's Macs.
- One replica only: SQLite has one server.
- GitHub's API answers one internet address 60 times an hour without a sign-in, then the app found no update and said nothing. Fixed in 0.4.9: it follows the address of the newest release. Apps up to 0.4.8 still have this, and ask again at their next start.

## AIs
- **Do not hand an AI a list of files it must not touch.** Chats got the files of all earlier chats and refused to edit. Fixed in 0.4.7: they are told as information only.
- Claude's `-p` loads a project's hooks and connectors without asking.
- Codex: `exec` threads are hidden from its default lists, and a thread another server answers is reported as `interrupted`.
- Grok: a refused question makes its tool fail. Never answer it with an error.
- Google refuses sign-in in windows inside apps. Always use the person's own browser.
- Without internet the AIs' programs give misleading errors ("plan model not specified").

## Mac and browser
- A program started from the Dock gets almost no PATH.
- "Open Anyway" is offered only for about an hour after the first try.
- iOS sends no right-click event for a long press.
- Do not move the cursor once a person types (dictation, fixed in 0.4.6).
- A parent with `transform` moves its `fixed` children.
- What floats out of the sidebar is drawn under the page unless it is moved to the page's end (`createPortal`), or into the phone's drawer where that is open. The usage pop-over looked "transparent" and lost clicks until then (2027-01-01).
- A failed run is tried again unless its kind says otherwise (`forbidden`, `timeout`, `budget_exceeded`): a test that wants a failed chat must use one of those.
- A stand-in AI that an earlier check left at its limit takes no more work: a later check waits for nothing.
- No lint rule checks the order of React hooks here. A hook after an early `return` crashed the Team page; only the browser suite saw it (2027-01-01).
- **An AI in a chat may not run git.** A handover that told the taker's AI to `git fetch` the branch passed with stand-ins and failed with real Claude: it said it was not allowed, and went on without the changes. What must be in the working copy, the worker puts there (2027-01-01).
- **A made-up sample of a program's words is no test of reading them.** Gemini's five hours were never shown: its program writes "Five Hour Limit Remaining: 100% (resets 2027-01-01 08:49 EST)", and the reader knew only "5-hour" and "UTC" from a sample we wrote ourselves. Read the real program once and keep its words in the test (2027-01-01).

More in the "Pitfalls" sections of `master-plans/`.
