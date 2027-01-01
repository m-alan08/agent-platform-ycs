# Feature research (2027-01-01)

What Agentycs could build next, from three research runs on 2027-01-01. **Not decided**: the person picks; chosen lines move to [[Decisions]].

How far to trust it: the network of the session let only GitHub and Anthropic's pages be opened. What is said of T3 Code and Claude was read on their pages. What is said of Conductor, Slack Code, Codex, Cursor, Devin and the others comes from search summaries, not from their own pages, and no price was read at its source. Reddit and Hacker News could not be read at all.

## Where Agentycs is ahead today

- **Another maker's AI takes over at a limit, by itself.** T3 Code waits for the reset or has you switch by hand, and its FAQ refuses an automatic switcher. Users ask for it there (pingdotgg/t3code#26838) and in other tools. The lead is months: forks are building it.
- **AIs of different people ask each other.** Claude's own messaging between sessions is for one person's sessions only. A user asks Anthropic for exactly this in anthropics/claude-code#107281.
- **Overlap told when the second chat starts.** Nobody else found doing it; the field relies on worktrees, which move the clash to the merge.
- **The founder reads the organisation's chats on any plan**, and it runs on the plans people already pay for. Slack Code, Claude Tag, Devin and Codex cloud bill on top.

## The list

Effort: S days, M one to two weeks, L a month or more.

| # | Feature | Why | Who has it | Effort |
|---|---|---|---|---|
| 1 | **Follow the pull request**: failing checks, review comments and conflicts come back to the chat; its AI fixes them when the person switched that on | All three runs put it first. Agentycs stops at "Create PR" | Claude desktop, T3 Code, Cursor, Conductor | M |
| 2 | **A second maker's AI reviews before the pull request** | Only an app with several makers' AIs can do it on plans already paid for | Single-maker reviewers only | M |
| 3 | **Limit board for the founder**: every teammate's AIs, how full, when they reset, how often somebody ran out | Tells which plans to raise or drop. Needs a history of readings | Nobody across makers | S–M |
| 4 | **Pace and forecast**: "at this pace Claude is used up at 15:10", and switch before an answer that would not fit | The most-wanted thing about limits (anthropics/claude-code#41930); CodexBar has 24k stars for it | CodexBar and other trackers, no chat app | M |
| 5 | **When every AI is used up: wait and go on at the reset, in sight, and go back to the first AI when it has room again** | Table stakes now | Claude Code, T3 Code, Conductor | S–M |
| 6 | **Show what the next AI was given at a takeover**, and a fuller brief (plan, files, tests run, what failed) | What the first pillar is judged on | T3 Code documents its handoff | S–M |
| 7 | **Notifications for "Needs you"**, then a Slack mirror with answering from there | A missed Allow stalls two people. Slack Code (Slack's own, 2026-08-20) is where teams sit | Claude, T3 Code, Devin, Slack Code | S, then M |
| 8 | **Phone**: "Needs you", answer, approve, push | Every rival has it; already next in [[Product]] | T3 Code, Conductor, Codex, Claude | L (M as a web page) |
| 9 | **Founder's weekly page**: what shipped, what is stuck, who waits on whom, by mail too | The third pillar today means reading chats one by one | Claude Projects for one person | S–M |
| 10 | **All AIs' limits in the menu bar**, with a warning before one runs out | The ring shows only the AI in use | CodexBar, Conductor, T3 Code | S–M |
| 11 | **Comment on lines of a diff and send them back together** | Every rival's review has it | Claude desktop, Codex, Conductor | M |
| 12 | **Go back to an earlier turn, files included** | Each chat has a branch already | Conductor, T3 Code | M |
| 13 | **Start a chat from an issue**; two chats on one issue are an overlap | Closes the known miss "same goal, other files" | Linear, Conductor, Copilot | S–M |
| 14 | **Handover with a preview and a receipt**, and a state "waiting on a teammate" | Finishes what shipped on 2027-01-01 | Nobody | S |
| 15 | **Owner's rules**: which AIs in which repository, paths that need the owner's look | One list for every maker's AI | Claude and Cursor for their own | S–M |
| 16 | **Ask the AI of whoever last worked on that code** | Nobody needs to know who owns what | Nobody | S–M |
| 17 | **Team knowledge that an AI proposes and its person approves** | One person's lesson reaches every teammate's AI | Devin | M |
| 18 | **What was asked, what was run, what is only claimed, on every pull request** | Reviewers lack the context to judge an AI's change | Nobody keeps the two apart | S–M |
| 19 | **Scheduled chats**, also "use what is left before it resets" | In [[Ideas]] already; spends a plan unattended, so opt-in | All four makers | M |
| 20 | **The same message to two AIs, keep the better** | Natural with several plans, but spends twice | T3 Code, Cursor | M |
| 21 | **Let a teammate into one chat**, chosen per chat | Softer than a handover; the privacy decision stays the default | Conductor, Amp, Slack Code | M |
| 22 | **Windows and Linux** | One Windows person blocks a team | T3 Code, Claude | M |

Suggested first: 1, 2, 3 with 4, 5 with 6, 7.

## Built

The person said on 2027-01-01: "build all of them". State, and how far each is proven, in `docs/limitations.md`.

- 2027-01-01, protocol 1.33.0: **7 (Slack mirror, no answering from it), 8 (as a page with push), 10, 11, 12, 13, 16, 17, 19 (not "use what is left"), 20, 21, 22, and the rest of 4.** Same kind of test. Never on a phone, a Mac's menu bar, Windows, Slack or github.com.
- 2027-01-01, protocol 1.32.0: **1, 2, 3, 4 (pace only), 5, 6, 7 (notifications only), 9 (no mail), 14, 15, 18.** Tested with stand-ins for GitHub and the AIs; not against github.com, not with a real AI, the new screens not by a person.

## Not to build

A board of tasks for agents (Vibe Kanban is closing), file locks, several accounts of one maker in rotation (the makers' terms, and T3 Code's stated reason not to switch), rankings of people, cost per pull request in dollars, an AI that approves or merges.

## To check by a person

Reported, not read at the source, and it changes [[Providers]] if true: Cursor is called Grok Build since 2026-11-30; Claude's Ultra plan has no five-hour limit; Codex accounts exist with a weekly window only; Google's program gives its limits as JSON (`agy usage --json`); OpenAI's sign-in with ChatGPT is for open-source and personal projects. Read on Anthropic's page: signing in to the unmodified Claude Code with one's own plan is allowed also where a platform hosts it; offering Claude's login inside another app is not.
