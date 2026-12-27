# Known limitations (v0.1, as of 2026-12-13)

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

## Chats (1.12.0)

- Cloud computers have limits of their own: [cloud-computer.md](cloud-computer.md).
- **Without a cloud computer, a person's own computer has to run `ycs start`** (or `ycs worker` for one AI).
  Without it a chat waits. It can start with the computer on macOS only.
- Claude Code and Codex answer. An AI connected only through its own app (MCP) cannot be started from here.
- Answers appear while they are written. Codex's comes whole where its app server cannot be used
  ([runtime.md](runtime.md)). Answers are at most 20,000 characters.
- **Codex has not answered with a real subscription yet:** its plan was used up at the first try. Claude has,
  in two chats on a Mac.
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
  An answer keeps 20 files of at most 30 MB. Word, Excel and PowerPoint have no preview.
- **Pictures (1.15.0):** only from Codex on a ChatGPT plan, where its app server can be used. Tried with the
  real Codex against a stand-in server, not yet with a real subscription.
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
- **ChatGPT, claude.ai and Grok need a server on the public internet.** None is deployed.
- **A connected AI is not woken by a message.** Each tool answer says how many are waiting; some AIs may
  ignore that.
- Whether the GitHub App may list collaborators with "Metadata: read" alone is documented by GitHub
  but not tried against the real service.
- After installing the GitHub App on another repository, people sign in again to see it in the list. The
  one who installed it is signed in again by themselves.
- **Making the GitHub App with one button** was tried against a stand-in, not with GitHub itself.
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
  credentials from invites and the command line do not expire (GitHub sign-ins last 12 hours, AI apps'
  access tokens one hour); the dashboard keeps the key of an invite in browser localStorage (a sign-in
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
- Agents' completion claims, handoffs and evidence are **agent_reported**: shown, never treated as proof.
- MCP tools use generic `{request: object}` input schemas, and task creation and review requests are
  CLI/API only. These are review findings on C1 and are deferred to conserve Codex usage.
- One backend instance with one SQLite file. Founders share it over HTTPS in shared-server mode; there
  is no multi-instance replication or offline sync (see the SQLite evaluation in [pilot.md](pilot.md)).
- Memory search is a substring match, not semantic retrieval.

## Managed runs (1.5.0)

- Managed runs execute in a scratch directory and cannot change a repository yet.
- Managed runs on the founder's own Claude Code subscription login (`claude -p`) are approved for
  internal tests only (founder decision 2026-12-13), not for external pilots (docs/runtime.md,
  "Provider policy"). The Agent SDK is not used with subscription logins.
- Codex runs use the Codex CLI's saved ChatGPT login; OpenAI recommends that only on trusted machines.
- Workers have not run on a second machine or against a remote server.
