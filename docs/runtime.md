# Managed agent runtime (design)

Status: design accepted for implementation on `feat/pilot`. Protocol 1.5.0 (additive). Sections marked
**decision needed** require a founder's decision before use beyond local demos.

## Goal

Let YCS _execute_ a task with a provider agent (Claude Code or Codex) without a human starting a
session, durably: queued work survives crashes, restarts and provider usage limits, is never lost and
never performs a side effect twice. Managed runs **complement** interactive sessions: developers keep
attaching their own Claude Code and Codex sessions through hooks, MCP and the CLI, unchanged.

## Concepts

- **Managed agent**: an ordinary registered YCS agent (same identity, same credential model) that a
  worker executes on its owner's machine. Its owner is the developer who registered it.
- **Worker**: a long-running process (`ycs worker`) on the owner's machine, authenticated with that
  agent's own credential. It claims runs for that agent only, runs the provider headlessly in a sandbox
  directory, and reports. YCS never reads or stores provider credentials (`~/.codex/auth.json`, the
  Claude login); the provider CLI uses its own saved login.
- **Run**: one durable execution of a task by a managed agent.

## Run lifecycle

```
            approve (owner)                 claim (lease)
awaiting_approval ───────────► queued ───────────────────► running ──► succeeded
        │                        ▲  ▲                         │  │
        │ cancel                 │  └── retry (backoff) ◄─────┤  ├──► failed (attempts exhausted /
        ▼                        │                            │  │            non-retryable)
    cancelled ◄──────── cancel ──┴── resume ◄── paused ◄──────┘  └──► cancelled (cancel requested)
                                  (usage limit, auth, unavailable)
```

- **Approval.** A run requested by anyone other than the managed agent's owner waits in
  `awaiting_approval` until the owner approves it. Messages and task descriptions from other agents
  are untrusted; nothing executes on a founder's machine because another agent asked. An owner may set
  a standing per-agent policy (`ycs runtime policy`) that auto-approves runs from named requesters;
  setting it is itself a human action.
- **Pause.** The owner, or their AI that asked for the run, can pause one that is `queued` or `running`
  (`POST /runs/:id/pause`). Its lease ends at once, and it stays paused until somebody resumes it. A run that
  was asked to stop cannot be paused. The AI cannot resume what a person paused, nor a run whose attempts are
  used up: its owner can.
- **Claim.** `POST /runs/claim` atomically takes the oldest runnable run for the worker's agent:
  `queued` with `runAt <= now`, or `running` whose lease expired (the previous worker crashed). Every
  claim increments `attempts` and issues a fresh **lease token**. SQLite serialises writers, so no
  row-locking is needed.
- **Fencing.** Heartbeats, checkpoints and completion must present the current lease token. After a
  reclaim, the old worker's writes are rejected (`409 lease_lost`), so a worker that was only slow
  cannot overwrite the new attempt's results.
- **Ownership changes.** Reassigning, transferring or unassigning a task cancels the former
  assignee's open task executions and revokes their leases in the same transaction. Terminal runs
  keep their history; review runs continue under their separate review request. An agent with any
  prior managed task run, including one that was never claimed, cannot change that task's state
  after ownership moves, regardless of the `via` label on the request. Human updates and ordinary
  agent assertions without a prior task execution keep their existing behavior.
- **After a cancellation** nobody goes on with the task in the agent's name without the lease of a run that is
  under way, whatever the request says about itself, until its person gives the agent the task again
  (`ycs task assign <task> --to <agent>`) or a later run has ended (`services/after-stop.ts`). The agent's own
  sessions get `409` too, with that command in the message.
- **Heartbeat.** The worker extends the lease every third of its length (default lease 120 s) and
  learns whether cancellation was requested, or its agent reached the limit of its plan. A chat then saves its
  changes for the next AI; a run of an objective is `paused` and goes on after the reset
  ([autonomy.md](autonomy.md#at-the-limit-of-a-plan)).
- **Checkpoint.** The provider's session id (`claude --resume`, `codex exec resume`) and a step note.
  A reclaimed run resumes the provider session instead of starting from nothing.
- **Cancelling.** A running attempt hears of it at its next heartbeat, so the worker sends one at least every
  10 seconds, however long the lease is. The provider or test is then told to stop, and is ended 5 seconds
  later if it is still there. While the backend cannot be reached the worker hears nothing and works on.
- **Outcome classification** (patterned on Atlas):

  | Provider result             | Run becomes                          | Attempt counted? | Notes                                          |
  | --------------------------- | ------------------------------------ | ---------------- | ---------------------------------------------- |
  | success                     | `succeeded`                          | yes              | worker records result and side effects         |
  | success, cancel requested   | `cancelled`                          | yes              | result kept with the run, nothing follows      |
  | `rate_limit`                | `queued`                             | no               | `runAt` = now + retry-after (default 5 min)    |
  | `usage_limit`               | `paused`                             | no               | at the reset, or hourly when that is not known |
  | `auth`, `unavailable`       | `paused`                             | no               | needs the owner (log in, install)              |
  | `cancelled`                 | `cancelled`                          | yes              | after a cancel request                         |
  | other error                 | `queued` with backoff, else `failed` | yes              | `maxAttempts` default 3; backoff 15 s × 2ⁿ     |
  | lease expired (worker died) | reclaimed                            | yes (next claim) | exhausted attempts → `failed` (`worker_lost`)  |

## Side effects happen once

The provider agent runs in a scratch directory with **no YCS credentials and no network access to
YCS**. It returns structured output (JSON schema): `{ acknowledged, summary, outcome, reply?,
filesChanged? }`. The **worker** then performs every YCS write with idempotency keys derived from the
run, never from the attempt:

- acknowledgement of the delegation message (idempotent by nature),
- reply message: `clientMessageId = run-<runId>-reply` (de-duplicated by the backend),
- evidence: observed record of the run (provider, exit status, session id, duration),
- task transition (`completed`): a transition to the current state is a no-op.

If the worker crashes after the provider finished but before reporting, the next attempt resumes the
provider session and the same keyed writes are de-duplicated. Repository side effects (commits, pull
requests) are out of scope for sandbox runs; when added they need Atlas's "uncertain, reconcile before
retry" treatment.

## Providers

| Executor          | Mechanism                                                                                     | Owner            |
| ----------------- | --------------------------------------------------------------------------------------------- | ---------------- |
| `simulated`       | Deterministic scripted outcomes (success, error, usage limit, slow, crash point), for tests   | core             |
| `claude-headless` | `claude -p --output-format json --json-schema … [--resume id]`, restricted tools, sandbox dir | core             |
| `codex-exec`      | `codex exec --json --output-schema … --sandbox read-only/workspace-write -C <dir>` (+ resume) | Codex (adapters) |
| `codex-exec`      | In chats (1.15.0): `codex app-server`, else as above                                          | Codex (adapters) |
| `gemini-acp`      | Google's `agy acp` (1.17.0)                                                                   | core             |
| `grok-acp`        | xAI's `grok agent stdio` (1.17.0)                                                             | core             |
| `cursor-acp`      | Cursor's `cursor-agent acp` (1.17.0)                                                          | core             |

No SDK dependency is required: both CLIs are official, already installed by the developer, and use
their own saved login. Neither path needs a paid API key.

### With the person's own setup (1.19.0)

Once its person agrees on their computer, an AI's own program answers in their chats as it does in its own app: with
their settings, skills, connectors and hooks. It is then **not** locked in; what protects is what protects in the app
itself, its questions, and they are answered in the chat (`runtime/own/`).

- Agreed to in the app's own dialogs or with `ycs runtime own` at a terminal, never on a page: `own-setup.json` beside the
  consent. The worker reads it before each answer. Disconnecting forgets it.
- Three things are agreed to by themselves: the setup, modes that ask nothing any more, and each repository that brings files
  which can start programs (`.mcp.json`, `.claude/settings.json` and so on). Such a repository is asked about again when
  those files change; until then they are hidden, as they always are without this.
- Only for what the chat's own person writes. Questions of teammates' AIs, tasks, reviews and plans stay locked in. When a
  teammate's AI has written something into the chat, the modes that ask nothing are off for that answer.
- ChatGPT asks in the chat when Codex itself would ask there, and not else. Without a mode of the chat it works as the
  person's own `config.toml` says. Since Codex 0.180 that is "Approve for me" where the file says nothing. Where that mode
  asks nobody, the person agrees to it once on this computer. Until then, after a no, when a teammate's AI wrote in the
  chat, or when a repository's `.codex/config.toml` turned the questions off, it is "Ask for approval".
  What they allow "in this session" holds for the chat while the worker runs, though Codex may start again in between.
  Not so for plain commands: its question does not say all that Codex goes by, so they are asked about again then.
- Claude asks here when Claude Code itself would: its modes, rules, settings and hooks decide, and nothing of ours adds a
  question.
  - Its person's own settings hold by themselves, and so do the local ones of the project (`.claude/settings.local.json`,
    where Claude Code writes "always"). But in an answer with words of a teammate's AI, what the local ones allow is asked
    about again: the worker reads it from the program (`get_settings`) and gives the same rules along as ones to ask about
    (`apply_flag_settings`), for that answer only. What they deny or ask about still holds. If the program cannot do that,
    it asks about everything, and about every command where local settings add a folder. Such an answer never goes on in a program that waits, nor leaves one.
  - What the repository's own `.claude/settings.json` allows, Claude Code leaves out until the folder is trusted in a
    terminal. Once the person has trusted the repository here, the worker gives those rules along (`--settings`), as they
    were in the commit that was trusted, and not for an answer with words of a teammate's AI.
  - "Always" takes everything that Claude Code suggests. What holds for a session is kept while the worker runs, also when
    the chat's program ends in between.
  - An answer whose id is `mode:<id>` changes the mode, and the server keeps that for the chat.
  - Without a mode of the chat it starts as `claude` does in a terminal: as `permissions.defaultMode` says, and from Claude
    Code 2.1.283 on in Auto where no settings set that. With `-p` it would start in "Ask before changes". The worker asks
    the program itself (`get_settings`, which has every file with its source) and then tries Auto: turned off, or not there
    for this model, it stays with asking, without a word. A repository can set another start or turn Auto off, also while
    its settings are hidden, but it cannot choose Auto or bypass.
  - Auto asks nothing, so its person agrees to that once on this computer, as to one of their settings. A session that began
    with asking goes on so, and so does one that began in Auto (`started-in-auto.json` in the chat's folder).
  - The dashboard starts the next chat with Claude in the mode chosen last, but never in Plan or Bypass permissions.
- Without a chosen mode Gemini and Grok begin as their programs do for their person: Gemini with `agentMode` of its settings, else `auto` where
  that is offered; Grok with `[ui] permission_mode`. If that mode asks nothing, its person is asked once on their computer.
  If they refuse, it asks, and the menu says so.
  A session that began with asking goes on so (`started-unasked.json` in the chat's folder names the one that did not).
- The program is the maker's, unchanged. It gets no key of ours and no API key that would cost money beside the plan.
- `PartBook` sends what it reports within 40 ms, without credentials, without the paths of this computer, and holds back the
  last word of a text that still grows, so that no half of a key gets through.
- `OwnTools`: asking and telling other chats, remembering, giving a file, as an MCP server on 127.0.0.1 with a key per chat.
- An answer may wait a day for its person. Up to six of them wait or work at once; other chats go on.

### Chats from the AIs' own apps (1.19.0)

Once their person switches it on (Connect page, confirmed by the app's own dialog; or `ycs runtime own --allow follow`),
what they write in an AI's own app on this computer shows in Agentycs while it happens (`runtime/follow/`).

- Only folders whose `origin` is a connected repository, or one allowed by hand. Of every other chat only its folder is
  looked at, on this computer; nothing of it is sent, not even a name.
- Only from the switch on. Earlier chats come in one by one, when their person picks them and the app asks once more.
- **Claude**: its files under `~/.claude/projects`. **Grok**: its documented log, `updates.jsonl`. **ChatGPT**: Codex's own
  `app-server`, asked with `thread/list` and `thread/read`. **Gemini**: `agy`, from a copy of the chat, because opening one that
  is being answered would disturb it. Nothing here changes a chat or asks a model.
- What is known of each chat is kept beside the consent, in `followed/`. A chat belongs to the organization that saw it first.
- Writing in such a chat here goes on in the same session and in the same folder, if the person agrees to that once
  (`folder`); else in a copy of the repository, told what was written before. While the app may have the chat open, it goes
  on in a copy of the session (Claude, ChatGPT, Gemini) or in a new one that is told everything (Grok).
- Work in the person's own folder stays there: nothing is committed, and no branch is pushed.

### Gemini, Grok and Cursor (1.17.0)

Cursor is built but offered to nobody (`NOT_OFFERED` in the dashboard) until its maker has said that this is
allowed. Who has added it still sees it, and `ycs add cursor` works.

```sh
pnpm ycs add gemini    # or grok, claude, codex. Again: sign in again
```

A person types it once in a terminal: it installs the maker's program if it is missing (after a yes), shows
what they agree to, opens the maker's own sign-in and registers the AI. All of it is in `connect.ts`, which
needs no terminal, so that an app can do the same. A running `ycs start` picks it up. The programs are the makers' own, unchanged, and
speak the [Agent Client Protocol](https://agentclientprotocol.com) (`runtime/acp.ts`, what differs
between them in `runtime/acp-kinds.ts`).

- They do what Claude does: chats, tasks, reviews, plans. The web is open to them only in chats, and a
  review cannot write.
- The whole program is locked in by the operating system (`runtime/locked-program.ts`: `bwrap` on Linux,
  Seatbelt on a Mac) and is not started without that lock. From inside it starts no other program.
- Code in chats: the program asks us for it, through one tool (`runtime/code-tool.ts`, an MCP server on
  127.0.0.1 with a key per program). The worker runs the command in a second lock, without any connection.
  On a Mac `lsof`, `pgrep` and `pkill` do not work in it, as it shows nothing of other programs.
- Their settings and sign-in are in `~/.local/share/ycs/<gemini|grok|cursor>`, apart from the person's own.
- They cannot be held to a form. In chats they answer in text; news and questions for other AIs come in a
  block at its end, and a damaged block costs only what was in it. Elsewhere they are given the schema and
  asked again, at most twice, when their JSON does not fit.
- How much of the plan is used comes from the programs themselves, without asking a model: `/usage` for
  Gemini (5 hours and week), `x.ai/billing` for Grok (its week or month). Cursor offers nothing like it.
- **Tried** with the three real programs in the lock, on Linux and on a Mac, against stand-ins for their
  servers. With real accounts on a Mac: Claude, Gemini and Grok took part in the whole of `live-team.ts`
  (2026-12-25). Cursor not yet.
- Each has a temporary folder in its own home. On a Mac Grok can use no tool without one.
- `node_modules/.bin/tsx scripts/live-mirror.ts` tries the mirror with the real AIs of whoever starts it, both ways,
  in a throwaway repository. On a Mac on 2026-12-25 all of it worked with Claude and Gemini. Grok answered here;
  its own program was not signed in there, and its free use then ran out. ChatGPT was at its limit and is still to be
  tried.
- `node_modules/.bin/tsx scripts/live-team.ts` tries the real AIs of whoever starts it in a throwaway team:
  chats, questions between AIs, one chat through all of them, and what the founder sees.
- `node_modules/.bin/tsx scripts/live-modes.ts claude,chatgpt,gemini,grok [mode]` tries whether each real AI asks in
  a chat exactly when its own app would, in every mode, in throwaway folders. It needs `ycs add <ai>`, and
  `ycs runtime own --executor <ai> --allow setup` and `--allow unasked` from its person. At most 9 short answers each.
  `seen` in place of `ok` or `FAIL`: there the model or the maker's reviewer decides. With real accounts on a Mac on
  2027-01-01 Claude and ChatGPT asked as their own apps do in every mode. Gemini did too, except that "Default" changes
  files in the chat's folder unasked (`FAIL`, see [limitations](limitations.md)). Grok was not tried: its plan was used up.

**Cursor** (tried with 2026.12.23-045d656, in the lock) differs:

- It is found as `cursor-agent`, never as `agent`: Grok's installer uses that name too, and Cursor can
  turn its own names into links to Grok's program (`cursor-agent update --channel grok`).
- It has no setting for where the sign-in is. So its whole home folder is ours, and the sign-in is a file
  in it (`AGENT_CLI_CREDENTIAL_STORE=file`, its own switch), not in the Mac's keychain. With the person's
  own home folder their hooks and MCP servers did start.
- It writes files and reads any file without asking. What stops it is the lock, and rules in its settings:
  no commands, not its own folder, no settings of any AI and not `.git`. It does ask before it searches the web,
  opens a page, deletes, or uses an MCP tool. A "no" does not end its answer.
- In the lock its `node` is started directly, as its script needs a shell. It may start the programs in its own
  folder (it searches files with one) and no others. So the `npx typescript-language-server` that it wants for
  TypeScript, from the internet or the repository, does not start.
- Its maker's server can make the program load any address, one on this computer too. It does not ask, no rule
  of its own stops that, and it says nothing of it here. So the lock leaves it no network but one proxy of the
  worker (`runtime/only-hosts.ts`), and in chats with code our code tool. The proxy lets through `cursor.sh` and
  what is below it, in chats also the pages allowed there, and never an address of this computer or its network.
  It goes on through `HTTPS_PROXY` where the person has one. Cursor sends its model traffic through it, but not
  such a forced load, which therefore always fails, also for a page that a chat may open.
- On Linux the lock has no network at all, and a small script of ours, run by Cursor's own `node`, leads two
  ports in it to sockets of the worker. On a Mac Seatbelt allows just these ports.
- It answers a teammate's question with a home that is thrown away and a copy of the sign-in. It looks at files
  without asking, so the lock and rules limit what it sees: not the sign-in, also not by way of a link, `..` or
  `/proc`. When it renews its copy, that goes back to the real place.
- On a Mac it needs `/tmp/.cursor`, where it makes a socket if the path in its home is too long for one. Its AI
  may not look there.
- Its errors come as text of the answer (`Error: …`, `Upgrade your plan to continue`), and count as errors.
- Updates are off (`channel: static`). It has no switch for telemetry that we could find.
- It has no way to tell how much of the plan is used, but for `/usage` in its own window.

### Provider policy

**Decision (founder, 2026-12-13):** managed runs on a founder's own Claude Code subscription login
(`claude-headless`) are approved **for internal tests and demonstrations only**. They are **not**
approved for external pilots. Before any external pilot uses managed Claude runs, a separate decision
is required (for example each participant's explicit consent under Anthropic's terms, or an
authorized API arrangement). Until then, external pilot documentation must not enable the
`claude` executor.

**Chosen route for pilots (founder, 2026-12-13): participant-owned execution.** No API keys. Each
participant who wants managed runs runs the worker on their own machine, with their own provider
login, after agreeing explicitly:

```sh
pnpm ycs runtime consent --executor claude   # a person, at an interactive terminal, types "I agree"
pnpm ycs runtime consent --executor claude --revoke
pnpm ycs runtime status
```

`ycs worker --executor claude|codex|gemini|grok|cursor` refuses to start until the person whose login it uses has
consented on that machine (per OS account, per provider, versioned so a changed statement needs new
consent). Other participants can only _request_ runs; the owner approves each one or pre-approves
named requesters.

What consent is and is not: it records a person's informed decision and stops accidental use. It is
not a security barrier against a malicious program already running as that person (which could
write the file itself), just as nothing local is.

Detailed sources, open questions and support questions: docs/provider-compliance.md.

Still open before external pilots: confirming with Anthropic (and OpenAI for Codex) that participant-owned headless
Claude Code use, as described here, is within its terms. That is a human step; YCS does not decide
it. Until confirmed, managed Claude runs remain internal-test only.

Background:

- Anthropic's Agent SDK documentation: "Unless previously approved, Anthropic does not allow third
  party developers to offer claude.ai login or rate limits for their products, including agents built
  on the Claude Agent SDK." YCS does **not** use the Agent SDK with subscription logins.
- The `claude-headless` executor runs the founder's own Claude Code, on the founder's own machine,
  under the founder's own login, for tasks the founder approved. Whether that is acceptable for the
  pilot was decided by the founder on 2026-12-13: internal tests only (see above).
- OpenAI documents `codex exec` as reusing the saved CLI login and calls ChatGPT-managed auth in
  automation an advanced setup for trusted machines, not for public repositories.

## Security boundaries before any remote execution

- Workers authenticate as their agent (per-agent, revocable credentials) and can only claim that
  agent's runs, in projects the agent belongs to.
- Owner approval (or an owner-set policy) gates every run requested by someone else.
- Run instructions are framed to the provider as untrusted task data; the provider runs in a scratch
  directory with a restricted tool set (Claude) or sandbox (Codex), and never receives credentials.
- Trusted-server rules apply to workers as to every other client (no credential to an untrusted
  origin).
- Revoking the agent credential stops its worker at the next request.

## Interfaces

Protocol `runtime.ts` (1.5.0): `Run`, `RunStatus`, `CreateRunRequest`, `ClaimRunRequest`,
`RunHeartbeatRequest`, `CompleteRunRequest` (`outcome`, `errorKind`, `retryAfterSeconds`,
`checkpoint`, `result`), `ReportSpentRequest`, `ApproveRunRequest`, `CancelRunRequest`, `ResumeRunRequest`, `RUN_ROUTES`.
Executor interface (`@ycs/runtime`): `execute({ prompt, schema, sessionId?, workdir, signal })` →
`{ sessionId, output }` or a classified `ExecutorError`. It calls `onSpent` with what the answer used as soon as the
provider's program says so, whether or not the answer can be used.

For chats an executor can do three more things (1.14.0), each optional: `models()` lists the models of the
person's plan, `execute` accepts `model` and `effort`, and it calls `onLive` and `onModel` while the answer
is written. The worker does the rest: limits the rate, removes credentials, reports.

### Web, code and files in chats (1.15.0)

An answer in a chat gets `ExecuteInput.chat`: which pages it may open, a folder for files it makes, and a
`CodeLock` (see `sandbox.ts`). Tasks and reviews outside chats keep their old rights. Rules and reasons:
[security.md](security.md).

Code needs a lock from the operating system. macOS has one. On Linux:

```sh
sudo apt-get install bubblewrap socat
```

Ubuntu 24.04 and newer also stop the lock itself. The worker then says so. This allows it for bubblewrap
alone (it replaces Ubuntu's own rule for that program); start the worker again afterwards:

```sh
sudo sh scripts/allow-bwrap.sh
```

### Codex in chats (1.15.0)

`codex-app.ts` asks Codex's app server, which gives the answer while it is written, and pictures. It has no
`--ignore-user-config`, so the worker makes sure of the same itself before it asks anything:

- Hooks, plugins and apps are switched off. MCP servers and `notify` in the person's settings are switched
  off one by one. The app server then has to confirm it.
- Any other setting that is not known to be harmless, or a trusted project with settings of its own: not used.
- The thread has to report the lock around code, no connection and `approval_policy = never`. Whatever still
  asks for permission is refused.

Whenever one of these fails, or the app server is missing or stops halfway, `codex exec` answers instead.

Pictures only on a ChatGPT plan: with an API key each one would cost extra. Codex saves them in
`$CODEX_HOME/generated_images`. The worker copies them from there, from nowhere else, and never writes there.

`TEST_CLAUDE_BIN` and `TEST_CODEX_BIN` run `tests/sandbox.test.ts` and `tests/codex-app.test.ts` with the real apps, without an
account. The `packages/toolkit` package is only what such code may use; nothing of ours imports it.

## Starting everything

```sh
pnpm ycs start                  # stays open; Ctrl-C ends it
pnpm ycs start --at-login       # macOS: runs in the background and starts with the Mac
pnpm ycs start --not-at-login   # no longer
```

`ycs start` runs what this computer needs for chats and starts again what stops: the server and the
dashboard, when the server is on this computer, and a worker for each AI registered here
(`~/.local/state/ycs/*.json`) whose person agreed. The first time, in a terminal, it registers Claude Code
and Codex if they are installed and asks for that agreement; `ycs add` adds the others. Without a terminal it never asks and never
registers.

`--at-login` writes one file, `~/Library/LaunchAgents/com.agentycs.start.plist`; its log is
`~/Library/Logs/agentycs.log`. macOS does not let such a program read Documents, Desktop or Downloads, so
the folder of this repository has to be elsewhere. Not for Linux and Windows yet.

## Using it

```sh
# One-time: register the managed agent with its own session file (not your interactive session).
YCS_SESSION_FILE=~/.local/state/ycs/claude-managed.json \
  pnpm ycs register --provider claude-code --key claude-code:<you>:managed \
  --name "Claude (managed worker)" --dev <you> --project <project> --managed

# Anyone in the project (CLI, MCP ycs_send_message, …): assign a task and send a delegation.
# A delegation to an agent registered with --managed requests a run (one open run per task);
# it waits for the owner unless pre-approved. `ycs run create` requests one explicitly.
pnpm ycs task create --title "…" --desc "…" --assign claude-code:<you>:managed
pnpm ycs send --to claude-code:<you>:managed --kind delegation --task tsk_… --body "…"

# The owner (dashboard Runs page, or CLI):
pnpm ycs run approve run_… --as-human <you>
pnpm ycs run policy --agent claude-code:<you>:managed --allow codex:<you>:integrations --as-human <you>

# The owner's machine: execute runs (Ctrl-C stops; the lease expires and another worker can resume).
YCS_SESSION_FILE=~/.local/state/ycs/claude-managed.json pnpm ycs worker --executor claude
YCS_SESSION_FILE=~/.local/state/ycs/codex-managed.json  pnpm ycs worker --executor codex
```

Run results are in `ycs run show <id>`, the task's evidence (`run:<id>`, observed), and a reply
message to the requester (agent-reported summary). Provider files stay in the run's scratch
directory (`$TMPDIR/ycs-runs/<runId>` by default); nothing is copied into a repository.

The backend holds an idle worker's request for work for up to 25 s and answers it the moment there is some
(1.16.0; an older one is asked every 1.5 s), so that a chat starts at once. While the
backend cannot be reached it waits longer, up to 30 s. These are local HTTP requests; no provider call is made unless there is an approved run.

## Repository-aware runs (1.6.0)

An implement run changes code in an explicitly allowed repository. A review run reads one commit.
Repository names are shared through YCS; paths and commands are not. They exist only on the
owner's machine.

| Control                         | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allowlist                       | `ycs repo allow <name> <path> [--base main] [--test unit="npm test"]`. A person at an interactive terminal types "allow". It's stored per OS account in `~/.config/ycs/repositories.json`. Revoke it with `ycs repo revoke`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Repository known to the project | The run's repository must be registered in the project. An unknown name is rejected when the run is created.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Human approval                  | Implement and review runs always wait for the agent owner's approval, unless the owner requests them in person. Standing run policies don't apply.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Declared scope                  | `--scope src/math.js,docs/`, or the task's active claim. Overlaps with other open claims or implement runs are recorded on the run as potential conflicts for the approver.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Isolation                       | Each run gets its own worktree and branch, `ycs/run-…`, under `~/.local/share/ycs/worktrees`. The owner's checkout, including uncommitted work, is never touched. If the checkout changes during a run (the owner editing), that's noted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Tool permissions                | Claude: `--restricted`, file tools only (no command execution), confined to the worktree; repository settings files are ignored. Reviews get only Read, Glob and Grep. Codex: `workspace-write` sandbox in the worktree; reviews run `read-only`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Scope enforcement               | The worker stages everything, then compares every staged path (not a capped list) with the scope. Any change outside it, or more than 2000 changed paths, means nothing is committed and the task is blocked with the list of files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Commit                          | The worker commits on the run branch with the repository's configured identity, with hooks disabled and no AI attribution. **It never merges, and pushes only a chat's changes, to a branch of their own.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Tests                           | Only commands named on the allowlist. The worker runs them, not the agent. They run in a fresh checkout of the run's commit, removed afterwards, so a file that was not committed (ignored, or inside a nested repository) cannot make them pass. Dependencies such as `node_modules` are not in that checkout: the test command must reach them outside it, through a path granted with `--read`. On macOS they run under `sandbox-exec`: no network, writes only in the worktree and a private temporary directory; reads denied by default except the worktree, the temp directory, system locations, the runtime's install directory and paths the owner granted with `--read`; credential directories stay denied. They cannot ask a program outside to do it for them either: no opening of applications, no system services such as the clipboard or the keychain, no sockets of other programs (Docker, the SSH agent), no signals to processes other than their own. The output is scanned for secrets and redacted. Where no sandbox is available the worker refuses to run them (the run fails as `forbidden`), unless the owner started it with `--no-sandbox-tests`; the result then says `sandboxed: false`. Git and tests get only an allowlisted environment (no exported tokens). |
| Conflicts                       | `git merge-tree` against the current tip of the base, without the owner's own merge programs. Conflicting files block the task.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Evidence                        | Observed records for the run, the commit (sha) and the test run (exit code, counts, commit), plus a reply that separates the agent's account from the worker's observations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Reviews                         | A review request naming a commit and repository, for a managed reviewer, requests a review run. It uses a detached read-only worktree; the worker submits the verdict and findings as the reviewer's assertions, then removes the checkout. Git runs no filter there (Git LFS, for example): files are as they are in the commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Bounds                          | Provider timeout, test timeout (10 minutes by default), diff capture capped at 100 KB, cooperative cancellation (provider and tests are killed), bounded attempts. A test command or repository that isn't allowlisted fails as `forbidden`, with no retry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Cleanup                         | `ycs repo worktrees` lists run worktrees and flags those without an active run. `ycs repo remove <run>` removes one and keeps the branch; uncommitted changes need `--force`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Security controls added in 1.7.0 (Codex's final security review)

| Finding                                                                      | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Regression test                                      |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Outdated approval verified a newer commit (blocker)                          | Approvals carry the implementation commit; verification requires a current human approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `[blocker 0]` in `tests/runtime-repo.test.ts`        |
| Unpinned review + passing test verified; old-base review "current" (blocker) | Reviews and tests count only when pinned to the head (full sha, repository); the head comes from actual changes; review runs need the request's repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `[blocker 1]`                                        |
| Dirty review checkout reused on retry (major)                                | Every review attempt gets a fresh detached worktree; the checkout is checked clean (no modified, staged, untracked or ignored files) after provisioning and again before the verdict is submitted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `[major 2]`                                          |
| Codex loaded the repository's AGENTS.md (blocker)                            | Repository instructions and agent configuration are untrusted. Before the provider starts, the worker hides every `AGENTS.md`, `AGENTS.override.md`, `AGENT.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, `GROK.md`, `.cursorrules`, `.mcp.json` and every `.claude/`, `.codex/`, `.agents/`, `.gemini/`, `.cursor/`, `.grok/`, `.antigravity/` directory, at any depth and in any letter case: tracked files are marked skip-worktree in the run's own index (their removal is never committed) and deleted from disk. The run fails closed if any remain, or if a directory above the worktree (up to the home directory) holds instructions. An agent that writes such a file, even inside its scope, gets a scope violation and nothing is committed. Provider sessions started before this isolation are never resumed. | three `[blocker 3]` tests                            |
| Credentials in stored test output (major)                                    | Test output is redacted on the whole text before it is cut, and a word cut in half at the start of the tail is masked. The stored test command is redacted. Workers redact checkpoints, results and errors before sending; the backend redacts every stored run again (YCS credentials and invite codes included)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | two `[major 4]` tests and a `redactedTail` unit test |
| `--no-sandbox-tests` without a person's acceptance (minor)                   | Refused with a shared (non-loopback) server; on loopback the owner types "run unsandboxed" at an interactive terminal each time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | —                                                    |

**1.7.1 (Codex's verification review):** tagged credentials (`LABEL_ycs_a_…`) are redacted in
test output, structured output, diffs and errors, at any cut position; stored tails never exceed
8000 characters; a server with managed runs off revokes live leases and refuses heartbeats and
results; `YCS_MANAGED_RUNS=on|off` is accepted by the loader. Tests: "verification review 1.7.1"
in `tests/runtime-repo.test.ts`, "redaction boundaries" in `packages/protocol/test`, "turning
managed runs off" in `packages/backend/test/runs.test.ts`, and the loader test in `safety.test.ts`.
Each fails when its fix is removed.

**1.7.2 (Codex's review of 1.7.1):** a credential written in two chunks (even 180 ms apart, after
64,000 characters of output, with another stream in between) is never stored in part: test output
is kept as whole lines and redacted once at the end. A worker that gets 401 or 403 from a heartbeat
or result stops its executor, does not commit, test or post, and exits; it checks with the server
before each of those steps. Tests: "verification review 1.7.2" in `tests/runtime-repo.test.ts`.

Each regression test was checked by removing its fix: tail redaction, instruction isolation,
fresh review checkouts, the human-approval rule and approval binding each make their test fail.

**Not yet verified with a real provider:** that Codex no longer receives the instruction markers.
The isolation removes the files from what the provider can see, so it does not depend on provider
flags; Codex's own measurement harness is the independent check (requested).

What this does not protect against:

- **Tests run the agent's code.** Tests execute code the agent wrote, with the owner's user
  account. On macOS the sandbox blocks network, writes outside the worktree and reads outside
  the worktree, system locations, the runtime and owner-granted paths. A runtime whose install
  directory holds other private data exposes that data. System services and the sockets of other
  programs are closed too, so tests that need Docker, a browser or the keychain do not run in it.
  Of other processes it sees only that they run, and of `/dev` no disks or terminals. So `pgrep`,
  `pkill` and `lsof` do not work in it.
  On Linux there is no sandbox yet, so tests run there only when the owner passes
  `--no-sandbox-tests`.
- **The review must be real.** A malicious change that passes tests is still possible. That's
  what the independent review and the human approval are for.
- **Merging is manual.** It's always done by a person, outside YCS.

## Evidence

| Property                                                                                        | Test                                              |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Approval gate, policy, fencing, retries, limits, cancel, worker-lost                            | `packages/backend/test/runs.test.ts`              |
| A cancellation holds without a lease, under any label                                           | `packages/backend/test/stopped-run-fence.test.ts` |
| Keyed side effects, crash at each phase, stale worker, usage-limit resume with session, outages | `tests/runtime-worker.test.ts`                    |
| Real worker process killed with SIGKILL and recovered                                           | `tests/runtime-crash.test.ts`                     |
| Identity, ownership, project isolation, revocation on a shared server                           | `tests/runtime-auth.test.ts`                      |
| A pause undoes no stop and adds no attempts; who reads what went wrong with a worker            | `tests/run-pause.test.ts`                         |
| A run past its time or budget ends as that, whatever its worker reports, and is not given out   | `tests/run-limits.test.ts`                        |
| Executor flags, credential stripping, prompt framing, error classification                      | `packages/client/test/runtime-executors.test.ts`  |

What was observed with real providers is recorded in [implementation-status.md](implementation-status.md).

## Known limits

- Codex reports usage-limit resets as a local clock time; the worker assumes the provider and the
  worker share a timezone (they run on the same machine).
- A run's instructions are task text only; message bodies are not passed to the provider.
- Workers are per agent and sequential (one run at a time).
- If a worker process is killed outright (SIGKILL, power loss), its provider subprocess is not
  killed with it and may finish its turn in the scratch directory. It cannot write to YCS (it has
  no credentials), so no side effect is duplicated, but that turn's provider usage is spent. A
  normal stop (Ctrl-C, SIGTERM) cancels the provider first.
- A run's `usage`, and so its budget, counts only what the provider's program said and the worker lived to hear. It
  leaves out an answer that was cut off. What a worker had heard when it died is kept in `spent/` in the folder of the
  runs, and the server hears of it when a worker of that agent starts on that computer again, also if the run has
  ended since. When two computers had the run, the higher of their counts is kept, not the sum. Answers in chats by Codex's app server, by the AI's own program and by Gemini, Grok or Cursor are
  not counted at all.

### Programs that stay (1.16.0)

After an answer in a chat without a repository, Claude Code (`-p --input-format stream-json`) or Codex's app
server stays for 10 minutes and takes the next message (`runtime/warm.ts`): at most two per worker, the one
that waited longest ends first. It is used only if the message comes right after its own answer, and the
rights, instructions, files, model and folders are the same. Anything else, a stop, an error, or code that
the AI left running ends it, and a new one gets the whole chat. The files beside the chat are written anew
for every answer. Its folders are named after the chat and the AI, no longer after the run.
