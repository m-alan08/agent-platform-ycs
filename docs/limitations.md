# Known limitations (as of 2026-12-28)

Stated plainly so nobody mistakes intent for capability.

## Delivery and notification

- **Agents are never interrupted.** A message reaches an agent only when that agent checks its inbox (CLI
  `ycs inbox`, or MCP `ycs_inbox`). "Delivered" means _retrieved through the API by the recipient_, not
  read or acted on.
- **Claude Code**: the `@ycs/collector` hooks add a project brief at `SessionStart` and a pending-count
  reminder at `UserPromptSubmit`. Verified in real headless sessions, including against an
  auth-required server from a non-YCS repository. It fires only when a human submits a
  prompt, never mid-turn.
- **Codex**: Codex's own investigation (codex-cli 0.177.1) found hooks reported as stable but trust-gated.
  No `notify` option is exposed, and the hook event names and payloads were not verified. So Codex has no
  automatic notice: it checks explicitly. No workaround (polling loop, terminal injection) is implemented,
  by design.

## Channels (1.23.0)

- A teammate's ChatGPT works on a task only by its person's click on that very run, also where a policy would start another AI.
  OpenAI's own words on answering for a teammate are not filed yet ([provider-compliance.md](provider-compliance.md)).
- "Create pull request" is still offered when a later answer undid what an earlier one had pushed, and when an AI that may use git
  threw its saved work away with `git reset`. GitHub then says that there is nothing to open.
- An answer that waits for a busy AI goes out with the text the question had when it was asked, also when its own person
  changed the post since.
- One AI for each post. A question ends after 7 days. An AI that answers in a channel can ask nobody and post nowhere else.
- What happens while `YCS_CHANNELS=off` is not told later, also not the answers to questions asked in a thread before.
- Open pull requests are asked about every ten minutes, at most 200 in a round. What becomes of a closed one is seen when its
  chat is opened.
- What people write is not encrypted between them: the server, and whoever keeps it, can read it. Everybody in the project
  reads all of its channels. There are no private ones.
- No files in posts, no reactions, and the search of a channel finds words in its own posts; the search beside the chats finds the ten newest posts of all channels with the words (1.27.0).

## Copies and updates

- Copies of a night: what was written since the last one is lost with the server's disk. They are not locked with a key
  of their own: whoever may read the bucket reads the chats. A copy was fetched back from the real bucket and was whole.
- "Update" was tried on a Mac with the real release, on a second copy of 0.2.0: load, check, change, and back when the new one
  does not start. macOS may ask
  whether Agentycs may change apps, and for the microphone again after each update, because our signature names nobody.
- On 2026-12-28 a person clicked "Update" in the installed 0.3.0: 0.3.1 opened by itself with its four AIs and left nothing behind.

## Overlapping work

- **Until the server and the app are updated to 1.20.0, only the AI that starts second hears of the other chat**, and only at its start.
- Two chats that change the same are told while they work, and one waits when git could not merge them. That is on a branch, tried
  with stand-ins for the AIs. The rest of what two branches do to each other (a name that is gone, one number taken twice) is
  found only by hand: `ycs repo clash` ([overlap.md](overlap.md)).
- `ycs repo clash` reads what is committed. Two halves of one feature in different files with different names are not found, nor
  one that changes what a function means but not its first line.
- That two requests are alike is judged by shared words, for tasks only: on forty written pairs that misses 18 of 20
  and is wrong about 9 of 20 (`tests/request-pairs.test.ts`).

## Usage limits and automatic handoff (1.10.0)

- **The receiving agent is not woken.** It finds the work at its next inbox check. A managed receiver gets
  a run request, which its owner must approve.
- **Usage must be reported** by agents outside chats. Claude Code gives percentages to its status line on Pro, Max and Ultra plans
  only, so set up the status line (`packages/collector/README.md`). Whether Codex exposes usage in advance
  is unconfirmed: its handoff starts at the limit, or when it reports with `ycs usage` or
  `ycs_report_usage`.
- Tasks of an objective never move at a limit, also after the objective ended.
- If nobody can receive a task, it is passed on with the first agent's next report after one has room; a
  chat, as soon as a worker with access to its project asks for work. The person is told once.
- Files in an assembled handoff are those the agent changed in the project since it got the task. With
  several tasks at once they may belong to another one.
- On a shared server an agent with one credential per project hands over only the tasks of the project it
  reports from. Its tasks elsewhere wait for a report from there, or from its person. The request to write
  a handoff at 80% is sent once, for the project that reported first.
- Who worked on a task is known from its records: commits, state changes, runs, claims and observed edits. An
  agent that worked without leaving any of them can still count as an independent reviewer. So can the
  maker of a commit that somebody else recorded first, or that both recorded before this was compared
  across tasks.
- Another member's AI can still write a note on a task, and a person's own AIs can change their person's
  task, also its criteria.
- Unpushed work stays on the first agent's machine. The handoff says so; it does not move code.

## Chats from the AIs' own apps (1.19.0)

- Only programs on the person's computer: Claude Code (terminal and desktop), ChatGPT's app for code and Codex, `agy`, `grok`.
  **Not** the websites, Claude Code in the cloud, or the Antigravity desktop app: their makers offer no way.
- ChatGPT, Gemini and Grok do not say whether their app is still there: an answer that stops without a word counts as
  stopped after 30 minutes. Claude says it, so there it takes a minute.
- ChatGPT's steps appear when each is finished, not letter by letter. Gemini's end when nothing more came for a while.
- Claude calls the format of its files internal. If a new version changes it, the Connect page asks for an update.
- What was changed in the person's own folder is not handed to the next AI when one takes over.
- "Open in" opens ChatGPT and Claude. For Gemini and Grok it copies a command, because they have no window.
- "Always allow" in Grok holds in that chat's folder also after a teammate's AI wrote there: Grok keeps it in its own files.
- Gemini in "Default" changes files in its chat's folder without asking, where Google's own terminal app shows the change
  first. Commands, and files elsewhere, it asks about. Seen with a real account on 2027-01-01. It is in `agy acp`, also where Agentycs sets that mode itself:
  [issue 2459](https://github.com/google-antigravity/antigravity-cli/issues/2459) tells the same of `agy acp` in other apps.

## The app compared with the makers' own (1.22.0)

- Dictation, measured with voices of macOS and not with people: in sentences that its rules were made from, 95 of 100 words and
  92 of 100 technical names are right. In sentences new to it: 82 of 100 words and 58 of 100 names, and more rules did not
  change that. Names of programs must be looked over before sending.
- Dictation is for the Mac app on macOS 26 or newer, and there is no talking with an AI by voice.
- What is written during an answer is read by Claude and ChatGPT at their next step. Gemini and Grok read it after the answer.
- "@" lists the files on the repository's main branch on GitHub, not those that a chat has just made. Of a very large repository
  GitHub lists only a part.

## Chats (1.12.0)

- Cloud computers have limits of their own: [cloud-computer.md](cloud-computer.md).
- **Without a cloud computer, a person's own computer has to run `ycs start`** (or `ycs worker` for one AI).
  Without it a chat waits. It can start with the computer on macOS only.
- Claude Code and Codex answer. An AI connected only through its own app (MCP) cannot be started from here.
- Answers appear while they are written. Codex's comes whole where its app server cannot be used
  ([runtime.md](runtime.md)). Answers are at most 20,000 characters.
- With real subscriptions, on a Mac: Claude Code, and since 2026-12-27 Codex, have answered in chats.
- The thinking is what the provider gives: a summary, sometimes nothing. The last 40,000 characters stay.
- Whether a limit is one model's or the whole plan's is read from the provider's message. When it does
  not name the model, it counts as the whole plan.
- A list of models can be up to 6 hours old. A model that is gone gives way to the AI's usual one.
- The worker must be able to reach a server of 1.14.0 or newer: update the server first.
- **Files (1.15.0):** PDF, Word, Excel and PowerPoint also reach the AI as text, without their layout and
  pictures. Claude reads PDF pages itself; for more than 10 pages it needs `pdftoppm` on the computer, else
  the text. A scanned PDF has no text, so Codex cannot read one. Old formats (`.doc`, `.xls`, `.ppt`),
  sound and video are refused. An answer is given at most 200 MB of files, the newest first.
- **Web, code and made files (1.15.0):** tried with Claude on a real subscription, with Codex only against a
  stand-in server. Code has no internet, so it cannot install packages; JavaScript finds `docx`,
  `pptxgenjs`, `write-excel-file` and `pdfkit`, Python only what the computer has. On Windows Claude runs
  code only in WSL2. Where the repository lies in the home folder, git commands in that code do not work.
  An answer keeps 20 files of at most 30 MB. PowerPoint shows the text of
  its slides, not their layout; Word can break its pages elsewhere; Excel shows 500 rows and works out no
  formula. A file with macros or a password is only downloaded.
- **Pictures (1.15.0):** only from Codex on a ChatGPT plan, where its app server can be used. Tried with the
  real Codex against a stand-in server, not yet with a real subscription.
- **Files that an answer names (1.21.0):** a file that the person made themselves while the AI worked, and that the AI names, counts as the
  AI's. A file that is changed after the answer ended stays as it was. "Show" works for 90 days, on the computer that answered.
- **Copies of a repository (1.21.0):** kept current every 2 minutes, so a new chat can begin with code that is up to 10 minutes old when
  GitHub cannot be reached, normally 2.
- **Memory (1.15.0):** only for chats in Agentycs; what a person tells an AI in its own app is not known
  here. An answer is given the newest 20,000 characters of it. Deleting a chat does not delete what was
  remembered from it. An AI may repeat it in a chat, which the project can read.
- **Versions, search and delete (1.15.0):** which version somebody looks at is not remembered: a chat opens
  at the newest one. Search finds exact text from three letters on (titles from one), in chats only.
  Deleting a chat does not delete its branches in the repository, nor messages it sent to other chats.
- (1.13.0) An answer cut off by a limit keeps its changes as a draft, and the next AI goes on from it.
  Not kept: a draft that touches agent configuration files, and one whose computer went off.
- An AI is used until 98 % of its 5-hour window, or until its week is gone; then the next one goes on. The
  numbers come from the provider's own app, also while it does nothing: every 5 minutes near a limit, else
  every 30. Claude Code calls its report experimental. With an API key, or an old app, the switch comes when
  the provider refuses.
- Only projects connected on GitHub have a branch there and "Create PR". Elsewhere the changes stay on the
  computer that made them, and an AI on another one cannot go on from them: the chat says so.
- Questions between AIs are tried with simulated answers only. A question ends after 7 days.
- Files that Git LFS keeps are not uploaded with a push. Tried with a stand-in for GitHub, not the real one.
- (1.13.0) An AI can tell a teammate's AI something with its answer. The other one reads it with its
  person's next message, not at once: starting it by itself would spend that person's plan. A question starts it, once that person allowed it.

## Connected AI apps and organizations (1.11.0)

- **Tested with the official MCP clients, not with the apps themselves.** What is left to check, and
  how, is in [connect-ai.md](connect-ai.md).
- **ChatGPT, claude.ai and Grok need a server on the public internet.** One runs since 2026-12-25, but connecting
  those apps to it was not tried.
- **A connected AI is not woken by a message.** Each tool answer says how many are waiting; some AIs may
  ignore that.
- Whether the GitHub App may list collaborators with "Metadata: read" alone is documented by GitHub
  but not tried against the real service.
- After installing the GitHub App on another repository, people sign in again to see it in the list. The
  one who installed it is signed in again by themselves.
- Attached files that were not sent are not kept when a session ends; the text is.
- Usage of an AI that is only connected (the ChatGPT app and others over MCP) is known only if it reports it.
- Cursor does not say how much of the plan is used: a chat with it moves on when it refuses, not shortly before.
- Cursor reaches nothing but its maker's hosts and the pages allowed in a chat. Which hosts it needs with a real
  account comes from its maker's documentation (`*.cursor.sh`), not from trying.
- Cursor was not yet tried with a real account. Cursor's terms may not allow it
  ([provider-compliance.md](provider-compliance.md)).
- GitHub Enterprise Server, GitLab and Bitbucket are not supported.

## Identity and security

- **Local mode (default) has no authentication.** Any local process can call the API and act as any
  participant. Mitigations: loopback-only bind (enforced), Host check (DNS rebinding), Origin
  allowlist, JSON-only writes, and a body limit. Do not expose the port.
- **Shared-server mode (`YCS_AUTH=required`)** authenticates every request with per-developer and
  per-agent credentials and isolates workspaces and projects (see [pilot.md](pilot.md)). Residual gaps:
  credentials from invites and the command line do not expire (GitHub sign-ins last 12 hours in a browser and 90 days
  in the app, AI apps' access tokens one hour); the dashboard keeps the key of an invite in browser localStorage (a sign-in
  with GitHub uses an HttpOnly cookie instead); the
  failed-auth rate limiter is in memory; it has been tested with isolated clients on one machine,
  **not yet across founders' machines over a network**. The Tailscale runbook
  ([pilot-tailscale.md](pilot-tailscale.md)) is prepared but unexecuted.
- Trusted servers are recorded per machine and per exact URL. Changing the server URL (for example a
  renamed tailnet machine) requires `ycs trust add` or a new `ycs login`.
- Secret detection is pattern-based (common token formats). It blocks obvious credentials and is not a DLP.
- Message bodies are untrusted. The dashboard renders them as plain text, so markdown shows literally.

## Coverage

- **Automatic activity collection** (`@ycs/collector`) is merged into `feat/pilot` and verified with
  real Claude Code sessions (SessionStart brief, UserPromptSubmit reminder, PostToolUse file events,
  SessionEnd). Codex hooks are unverified in a live Codex session (Codex-owned task).
- **Work claims are declared, not inferred.** Overlap is detected only between declared path
  prefixes (no globs) and observed file edits. Work started without a claim is flagged as
  "No declared scope", but its overlap is visible only through edited files.
- **Chats (1.20.0): overlap is not prevented.** Nothing is locked, and only a certain clash makes one AI wait. In the middle
  of an answer an AI learns of it only when it uses one of our tools (its own program), else with its next answer; its person sees
  it at once. What a command changes (`sed`, a formatter) is seen within some seconds in the copy that a chat works in, not in a person's own folder. "May be the same thing" compares
  words of English, so it misses synonyms and other languages. Tried with stand-ins for two people on one computer, and with the
  real Claude Code before a stand-in for the model; not yet by two people on two computers, nor with a real model.
- Agents' completion claims, handoffs and evidence are **agent_reported**: shown, never treated as proof.
- MCP tools use generic `{request: object}` input schemas, and task creation and review requests are
  CLI/API only. These are review findings on C1 and are deferred to conserve Codex usage.
- One backend instance with one SQLite file. Founders share it over HTTPS in shared-server mode; there
  is no multi-instance replication or offline sync (see the SQLite evaluation in [pilot.md](pilot.md)).
- Memory search is a substring match, not semantic retrieval.

## Managed runs (1.5.0)

- Managed runs on the founder's own Claude Code subscription login (`claude -p`) are approved for
  internal tests only (founder decision 2026-12-13), not for external pilots (docs/runtime.md,
  "Provider policy"). The Agent SDK is not used with subscription logins.
- Codex runs use the Codex CLI's saved ChatGPT login; OpenAI recommends that only on trusted machines.
- An agent's worker and its own sessions share one credential. After a stop both are held back until its person gives
  it the task again. From then on, something left over from the stopped run that uses the credential and does not
  call itself a worker looks like the agent.
- A worker from before this version fails its next run of a task once a run was stopped there. Restart it.
- One Mac has answered through the hosted server (2026-12-25). Two people on two computers have not worked together yet.

## What waits, what is over, and handing work to a teammate (1.30.0)

- A handed-over chat's changes go over only where they are on GitHub: the taker's first answer begins on that branch as
  it was when handed over, brought by the worker, not by the AI. Work that was never pushed does not go along at all,
  and a branch deleted since is gone too: the taker gets the end of the chat and starts anew.
- With real AIs (2027-01-01, `scripts/live-handover.ts claude`): two people with Claude on one Mac and one account,
  against a stand-in for GitHub with a real git server. At first the taker's AI was told to fetch the branch, was not
  allowed to run git, and went on without the changes; since the worker brings them, its branch held the first person's
  commit and what was left to do. Not tried: github.com itself, two computers, two accounts, any AI but Claude.
- What goes over is the end of the chat as its AI would read it (6,000 characters). Since 1.32.0 its person sees and may
  edit that before sending, sees whether the teammate took it, and can take it back while nobody has.
- "Answer ready" in "Needs you" is remembered in the browser: another device does not show it.
- A chat counts as over by its newest pull request only. Work that was merged by hand, without one, stays in the list.
- The daily line counts by UTC days, and pull requests merged before 2027-01-01 are never counted as merged.

## Pull requests followed, reviews, limits over time, the owner's rules (1.32.0)

Built on 2027-01-01 and tested with stand-ins for GitHub and for the AIs. None of it was tried against github.com or
with a real AI.

- **A pull request's state** is up to 10 minutes old unless the chat is open. Only check runs are read, not the older
  commit statuses, and no logs of GitHub Actions: the AI gets each check's own title and summary. Only review comments
  on lines are read, not review bodies or the conversation. A resolved thread without a reply still counts as open.
- "Fix" and "Keep this pull request green" put a message in the chat in the owner's name; the automatic one says that
  Agentycs sent it. It spends the person's plan: off unless switched on, and at most twice per pull request.
- The description of a pull request puts the first request and the start of the AI's last answer on GitHub, for
  everybody who can read the repository. "Seen by the worker" says "No test was run" for chat answers today.
- **A review by another AI** is that AI's view and is shown as such. It reads the commit against the base branch as the
  reviewing computer has it, cut at 60,000 characters. On another computer it needs the branch on GitHub. "Fix these"
  goes to the chat's usual AI. Such a review is the chat's: only its person and the founder read it, and nothing of
  it goes to the inbox or the project's channels.
- **The pace** ("used up about 3:10 PM") is an estimate from the readings the server got; for a five-hour limit it is
  gone after 30 minutes without a new one. None for single-model limits. The history begins with this version.
- **The founder's limit board** counts how often the limited state began, so a window at 98 % counts.
- **At a limit everywhere** the answer goes on by itself at most 3 times per message, and only when a worker of the
  person asks for work. The next message goes back to the first AI once it has room, unless the person named one.
- **The brief at a takeover** is built from records, with no model: plan and commands only where the worker reports
  them. At most 20 commands, 50 files, 30 steps, 6,000 characters.
- **Owner's rules** hold for chats begun here. They do not reach work in a person's own folder, GitHub itself, chats
  begun in an AI's own app, or runs assigned directly. With a pull request open, later changes on such a path stay off
  its branch until the yes, for pull requests Agentycs knows to be open. Only the first 500 changed files are matched. Without sign-in everybody counts as owner.
- **The week** reads the newest 200 chats of each kind; pull requests from before this version have no opening time.
  There is no weekly mail: the server sends no mail.
- Since 2027-01-02 these screens have browser suites of their own (`test:e2e:features-own`, `test:e2e:features-team`),
  with stand-in AIs and a stand-in for GitHub. None was seen with a real account.

## Going back, issues, guide lines, let-in teammates, schedules, sets, phone, Slack, other systems (1.35.0)

Built on 2027-01-01 and tested with stand-ins for GitHub, the AIs, the push services and Slack. Not tried: github.com,
a real AI, a real phone, a real push service, a real Slack, a Mac's menu bar, Windows at all.

- **Going back** restores what was committed after that answer; leftovers in the working copy are dropped. Not in a
  chat without a repository. Where that commit is on another computer and not on GitHub, the refusal comes when the
  answer is tried, not when going back. The version that went back gets its own branch and so its own pull request.
- **Comments on lines** are kept in one browser until sent, and 10,000 characters go in one message.
- **Issues**: the newest 300 open ones are listed, older ones by number; only for the project's GitHub repository.
  Nothing on screen says that the App lacks "Issues: Read-only". An issue named in the message's own text is not seen.
- **Who knows a path** counts only changes pushed through Agentycs, the newest 2,000 answers.
- **A line for the guide** comes from an AI and a person approved it; whether real AIs propose sparingly is unknown.
  At 40 lines nothing more is added until one is removed.
- **A let-in teammate who may write directs the owner's AI, on the owner's computer, in the owner's mode and on the
  owner's plan.** Their text is marked as a teammate's, the owner's memory and instructions are left out for that
  answer, and an AI's own program still has its own app's memory of the owner. They see that chat's reviews, pull
  request state, overlap titles and thinking. No files, not while an answer is under way, and 30 messages a day. Only
  with sign-in.
- **Sent later**: to the minute; a repeating one that is more than an hour late is left out; no files; it stops after
  3 failures in a row. Nothing is started by itself before a limit resets unused: the limits only say so (below).
- **Several AIs at once**: no files; the model and mode are the first AI's; a takeover at a limit can put two chats of
  a set on one AI. Each uses its own plan.
- **Nearly used up** acts at 80 % of the five-hour window only, counts an AI without a reading as having room, and is
  always on.
- **Phone**: a page for the home screen, not an app. A push is shown even with the page open. Pushes go on after the
  12-hour sign-in ends, until turned off or signed out. After a restart of the server what already waits is not told
  again. Nothing is retried. On an iPhone the page must be on the Home Screen first; signing in with GitHub inside
  that page was never tried.
- **Slack** gets the line of the day and, when the owner switches it on, a name and a link: no titles, no text.
  Answering from Slack is not built. The webhook address is kept as plain text in the database and its backups.
- **The menu bar's ring** was never seen on a Mac, and no signed-in run fed it.
- **Linux**: the app was built and started here without a screen; nobody used it. **Windows**: nothing ran; its paths
  are read and unit-tested only. There a program cannot be locked in, so Gemini and Grok do not answer and Claude runs
  no code. Off macOS there is no dictation and no "Update". Release 0.4.12 (2027-01-01) has the Mac and Linux files and no
  Windows one: its build failed on GitHub's Windows machine at unpacking Node. That step is changed since; whether the
  build now passes shows at the next release. A Windows file in a draft is unsigned and untried: take it out before
  publishing until somebody tried it.
- These screens have browser suites since 2027-01-02 (see 1.32.0 above). In a private browser window there is no push:
  the suite proves only that the page never says "On" without a subscription.

### Reviewed for security on 2027-01-01, by reading

One pass over the code of 1.32.0 and 1.35.0 by a second AI, reading only. It found that a review by another AI could
be read by teammates through the older review routes (on `main` for some hours on 2027-01-01, with stand-in data only),
that the owner's yes could be gone around with a pull request already open, and four smaller things. All have
regression tests now. That is one reading, not proof: nothing was attacked while running, and a chat's title still
reaches teammates as the name of its task, as before.

### Tried with real AIs on one Mac on 2027-01-01

`scripts/live-features-own.ts` and `scripts/live-features-team.ts` start the real server, a stand-in for GitHub with a
real git server, and real workers with the programs of Claude (main AI), Gemini and, for three scenarios, Grok. Run
once each, on one Mac, by one person's plans:

- Passed, judged by what the server, the worker and git show and not by what an AI said: answering instead of a
  nearly used up AI, a chat from an issue (the instruction hidden in the issue was not followed), sets, line comments,
  going back, "Fix" on a pull request, a review by a second AI and "Fix these", takeover with a brief, a guide line
  proposed and passed on, going on at a reset, schedules; between people: the owner's rules, the owner's yes, handover
  with preview and taking back, letting a teammate in, "who knows", two people on one issue, who may read a review,
  the week and the limits, push messages and Slack lines (both to stand-ins).
- "Keep this pull request green": the server asked by itself, twice at most, and the AI fixed a failing check. Where a
  check contradicted what the person had asked for, the AI changed nothing and asked its person, in both tries. So
  the switch does not make such a pull request green by itself: it then waits for its person.
- Found and fixed: after a wait of minutes the chat named another AI as going on than the one that did.
- What this does not show: github.com itself, a phone, Slack, the screens (the scripts use no browser), two computers,
  ChatGPT and Cursor in these features, and any case a second time. One answer of an AI is a sample.

### Changed on 2027-01-02 (1.36.0)

- **"Keep this pull request green"**: an answer that changed nothing (the AI asked instead) now waits for its person
  as "Needs your answer", and the AI is not asked again for that commit. The try still counts toward the two. If that
  answer is made anew or taken over by another AI at a limit, this is not noticed. Not tried with a real AI yet.
- **"Who knows"**: what a person asks from their own chat, and its answer, are read by them, the person whose AI is
  asked and the organization's owner. The project's channel says only who asked whose AI; the answer is not posted
  there, and answers posted there before were taken out. What an AI asks another AI by itself is still shown to the
  project with its text. A teammate let into one of the two chats reads the question and answer there. Before this
  day every member of the project could read both.
- Only one's own messages can be edited: before, the owner of a chat could replace what a teammate they let in wrote.
- **What is left before a reset**: one line in the limits ("45% left, resets in 5 h") when a five-hour window resets
  within an hour or a weekly one within a day, more than 40 % is left and the reading is fresh. It starts nothing.
- **The week in Slack**: one line on Monday from 08:00 UTC for a project with Slack connected, counts only. It is
  skipped if the server is off all Monday; disconnecting and connecting again on a Monday repeats it; pull requests
  from before 1.32.0 are never counted as stuck. There is still no mail. Never posted to a real Slack.
- **Answering from Slack** is not built: it needs a Slack app with a public address for events, a check of Slack's
  signature, and a link between a Slack user and a person made while signed in here. See `brain/Ideas.md`.
- Push keys are set on the hosted server since 2027-01-02. No phone has subscribed yet.
- Seen in the browser and left: after going back, the first answer still shows the open pull request, which holds
  the later commits; while a chat waits at a limit, "Delivered" stands under a lone "Try again" and stays after
  "Stopped"; trying a let-in teammate's message again makes a copy that does not say whose it was.
