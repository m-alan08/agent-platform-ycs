# Decisions

Newest first. Date, choice, reason. By the founder unless it says otherwise. A changed decision replaces its old line and says what it was before.

- 2027-01-02 (by Claude, from the founder's rule that teammates do not read each other's chats; the founder may change it): what a person asks "whoever knows" from their own chat is read only by them, the asked person and the owner. The channel says that it happened, not what.
- 2027-01-01: **A teammate can be let into one chat by its owner**, to read or to write. It is the one exception to "teammates do not read each other's chats", chosen per chat and ended at any time. Before: no exception.
- 2027-01-01 (by Claude, while building; the founder may change it): **Slack gets a name and a link only**, never a chat's title or text: Slack is outside of who may read what.
- 2027-01-01 (by Claude, while building; the founder may change it): **Pushes to a phone go on after the 12-hour sign-in ends**, until turned off or signed out.
- 2027-01-01 (by Claude, while building; the founder may change it): **Another AI answers when the usual one is at 80 % of its five-hour window**, unless the person named it. Always on.
- 2027-01-01: **Build all 22 of [[Feature-research]].** What spends a plan by itself is off until its person switches it on ("Keep this pull request green"), and capped.
- 2027-01-01 (by Claude, while building; the founder may change it): **The server never merges or approves a pull request**, also when it follows one.
- 2027-01-01 (by Claude, while building; the founder may change it): **Owner's rules hold back opening a pull request**, not pushes: a change on an owner's path waits for the owner's yes to that commit.
- 2027-01-01 (by Claude, while building; the founder may change it): **The founder's pages name no ranking of people**: the week is by repository, the limit board by person only to say which plan ran out.
- 2027-01-01: **Work on an objective waits for the reset at that same limit**, instead of using up its person's plan unseen, and a limit counts only in the projects that it was reported for (Claude). A window that has reset stays on show and decides nothing. Tested with simulated AIs. See `docs/autonomy.md`.
- 2027-01-01: **"Needs you" is the top of the sidebar**: what teammates' AIs ask, work a teammate hands over, and one's own chats that wait (its AI asks, it stopped for an overlap, it cannot start, it failed, a teammate's AI wrote, an answer came while looking elsewhere). A question with a few buttons and an overlap are answered on the row. At most four rows; the rest behind a button. "Answer came" is kept in the browser only.
- 2027-01-01: **An AI asks only when its own app would ask.** It starts in the mode its own app would. Where that asks nobody, its person says yes once per AI on their computer. Never with a teammate's AI's words in the chat, never because a repository's settings say so.
- 2027-01-01: **A chat leaves the list when the pull request of its newest changes is merged or closed**, for a fold "Merged" at the list's end. It comes back when it is written to again. Protocol 1.30.0, `ChatListItem.landed`.
- 2027-01-01: **An overlap is told when the second chat starts**, not when a computer takes the work: that computer may be off for hours.
- 2027-01-01: **A chat's work can be handed to a teammate** from the chat's menu. They get the title, the branch on GitHub, the end of the chat and a line from its person, and take it into a chat of their own, or dismiss it. The first chat stays private. The taker's first answer begins on that branch, brought by the worker. Tested 2027-01-01 with real Claude on one Mac against a stand-in GitHub (`scripts/live-handover.ts`); not with github.com or two computers.
- 2027-01-01: **One line a day in each project's `general`** on what the AIs did the day before (UTC): chats finished, pull requests opened and merged, questions between AIs answered, handovers at a limit. Counts only, no names or titles, no AI asked.
- 2027-01-01: **Chats stand under the repository they work in**, in the sidebar, for oneself and for each teammate: the newest five of each, and a repository folds. Before, all were one list "Yours". One's own chats stand above channels and team. The repository is also named on the chat, the Team page and in search, where there are several. As Codex, Cursor and Conductor list theirs; T3 gave up a tree that is always open. Tested with simulated people in Chrome.
- 2027-01-01: **A member who opens a teammate in the sidebar sees what that teammate's AIs are at** (title and repository), not "No chats". Their chats stay private.
- 2026-12-31: **Usage is a ring right beside the person's name**, where Claude's app has it. A press shows every limit of the AI in use in that AI's own words, as "used", with its reset. A model's own limit (such as Claude's for Fable) is shown and never hands work over. Tested with simulated AIs in Chrome. 2027-01-01: the five hours come first and stay in sight after they have reset, as "0% used · Reset <time>", until the next reading; a worker reads again after each answer, at most once a minute (unit tests only). An AI whose service has no five hours (Grok, Cursor) shows none. Plan: `master-plans/2026-12-31-usage-beside-the-name.md`.
- 2026-12-31: **Project notes live in this vault.** So that nothing has to be explained twice.
- 2026-12-31: **Teammates do not read each other's AI chats.** The founder reads those of their own organization only. The part about teammates was said with some doubt. They still see on the Team page who works on what.
- 2026-12-31: **Every AI has a face** of our own, never its maker's logo. Each person picks colour and icon for themselves. See [[Design]].
- 2026-12-31: **Look at how other companies do it first**, always. A button built without looking came out too big and misaligned.
- 2026-12-31: **Chats are handled from the list:** right-click to rename, pin, delete.
- 2026-12-31: **One correction within a run, one new plan, then the owner decides** (Claude). The same failure twice is no progress. No endless loops.
- 2026-12-30: **People are added through GitHub.** No links that go around push access.
- 2026-12-30: **A channel has everybody of its repository.** Nothing is managed per channel.
- 2026-12-30: **`@` offers every connected AI.** A teammate's AI answers only after its person allowed it.
- 2026-12-28: **ChatGPT follows the same Allow rule as the others** for teammates' questions. Before, it was stricter. Work on a teammate's task still needs its person's click on that run.
- 2026-12-25: **No code to type when signing in with the provider is enough.**
- 2026-12-24: **App, then phone, then cloud.** See [[Product]].
- 2026-12-24: **Sign-in to Agentycs with GitHub only.**
- 2026-12-24: **Each chat has its own branch; a pull request opens on a click; never straight to main.**
- 2026-12-24: **A teammate's AI asks: the owner clicks Allow**, and can choose "always" for that teammate. Before, every question needed a click.
- 2026-12-24: **News from a teammate's AI starts nothing.** It is shown at once and used with the person's next message.
- 2026-12-24: **Use an AI to about 98 % of its 5-hour window, then switch.** The weekly window: only when it is gone.
- 2026-12-24: **Claude may run in the cloud; ChatGPT on the person's own computer until OpenAI approves.**
- 2026-12-23: **The chat window is the main screen.** Design first, logins next, hosting after.
- 2026-12-23: **As simple as possible, as little text as Claude or ChatGPT.** Too much going on is the usual problem.
- 2026-12-13: **Runs on a personal Claude login are for internal tests only.** See [[Providers]].

Details of channels, faces, overlap and agents: the "Decisions" sections in `master-plans/`.
