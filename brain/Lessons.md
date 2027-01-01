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
- Codex asks more than in its own app when a folder is passed as `untrusted` without an `approvalPolicy`: it then asks about almost every command. Since 0.180 it also answers most questions itself (`auto_review`) unless told `user`. A thread keeps the last mode it was told, so say all of it each time. (2027-01-01, tried with the real 0.180 and a stand-in for the model; its reviewer itself not tried.)
- Claude's `-p` starts in "Ask before changes", while `claude` in a terminal starts in Auto (since 2.1.283) where nothing is set: that is why Agentycs asked more. It now starts as the terminal does, after one yes on the computer. Its `get_settings` line tells set from unset, but is not in Claude's documentation: without an answer it asks. Tried with the real 2.1.358 and a stand-in for the model, its own check in Auto not tried (2027-01-01).
- Claude's `-p` leaves out what a repository's settings allow unless its folder was trusted in a terminal. Seen with the real program and a stand-in model, 2027-01-01.
- Claude keeps "Always allow" for a command with the repository, so later chats there do not ask about it either. Seen with the real 2.1.358 and a stand-in model, 2027-01-01.
- Codex: `exec` threads are hidden from its default lists, and a thread another server answers is reported as `interrupted`.
- Grok: a refused question makes its tool fail. Never answer it with an error.
- **Over the protocol Gemini and Grok do not say in which mode their person's own program begins.** `agy acp` says "default", but since 1.5.7 `agy` itself begins with "auto" (or `agentMode` of its settings): that is why Gemini asked most. Read from the makers' changelog and bug reports, tried with a stand-in only. Fixed in 0.4.11.
- **Gemini in "Default" changes files in the chat's folder without asking** (real account, 2027-01-01, every time). Google's page says its terminal app shows the change first. Most likely a bug of `agy acp`, told by others too: [issue 2459](https://github.com/google-antigravity/antigravity-cli/issues/2459). Not our timing and not a mode we forgot to send: it does the same with the change as the last step, and after an explicit `session/set_mode` from "auto" to "default".
- Grok changes its permissions in the middle of an answer with `x.ai/yolo_mode_changed`. Tried with the real 1.0.122 before a stand-in for its model (2027-01-01).
- Grok in "Auto-review" refuses by itself, a few times, what it would ask in its own app: it asks only clients it knows. Read in its source.
- Grok whose plan is used up says `free-usage-exhausted` and ends at once. To `resource-exhausted: Too many requests` it tries once more after about 2 seconds and gives up. Then **we** wait 5 minutes and try again, as often as it takes (no limit, read in our code), and the chat said "Waiting for Grok to start": since 0.4.11 it says when it tries again. Tried with the real 1.0.122 before a stand-in for its model.
- "Always allow" in Grok is kept for each worktree, so a new chat asks again. Grok writes it to its own folder: a new program and a new session in the same worktree do not ask, also when a teammate's AI wrote in the chat. Tried with the real 1.0.122 (2027-01-01), still open. `agy acp` offers only once.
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
