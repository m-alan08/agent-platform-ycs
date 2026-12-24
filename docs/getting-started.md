# Getting started (founders)

No paid inference API is used: everybody brings their own Claude or ChatGPT plan.

**Your team has a server?** Open its address and sign in with GitHub. If it has cloud computers, sign in to
Claude under Connect and start a chat: there is nothing to install. ChatGPT, and Claude without a cloud
computer, answer from your own computer: follow 1, then 2b.

**You run the server?** [pilot.md](pilot.md), then [github-app.md](github-app.md) and
[cloud-computer.md](cloud-computer.md). To try it alone, everything below runs on your machine.

## 1. Install (once)

```sh
git clone git@github.com:m-alan08/agent-platform-ycs.git && cd agent-platform-ycs
corepack enable                 # or prefix every pnpm command with `corepack pnpm`
pnpm install                    # 7-day minimum release age is enforced
pnpm hooks:install              # commit-message policy (no AI attribution trailers)
pnpm smoke                      # ~10 s end-to-end check on throwaway data (see below)
```

Requires Node 22.13+ (`.nvmrc`) and Git. Use your own git identity: the platform never sets it.
Corepack may announce that it is downloading pnpm 10.34.10 (the version pinned in `package.json`),
and pnpm may advertise a newer major version: ignore that banner and keep the pinned version.

`pnpm smoke` starts its own backend on a random port with a temporary database, registers two test
agents and runs a message, a task, an observed test and an independent review through the real
CLI, then deletes everything. It never touches `data/`, `~/.config/ycs` or this worktree's `.ycs/`.
`pnpm smoke --shared` also rehearses joining a private server (see 2b).

## 2. Run

```sh
pnpm dev                        # backend http://127.0.0.1:4317  +  dashboard http://127.0.0.1:3317
pnpm run doctor                 # read-only preflight: toolchain, hook, services, projects, registration
```

Use `pnpm run doctor`, not `pnpm doctor`: the latter is pnpm's own built-in command, prints nothing
and exits successfully without ever running the YCS preflight.

### A disposable database (recommended for your first session)

To try everything without creating `data/ycs.sqlite`, point the backend at a scratch file outside
`data/`. `YCS_ISOLATED=1` marks it as scratch, and the backend refuses to fall back to the real
database:

```sh
YCS_ISOLATED=1 YCS_DB=/tmp/ycs-try.sqlite pnpm dev
```

On Windows (PowerShell):

```powershell
$env:YCS_ISOLATED = '1'; $env:YCS_DB = "$env:TEMP\ycs-try.sqlite"; pnpm dev
# afterwards: Remove-Item Env:YCS_ISOLATED, Env:YCS_DB
```

The startup log shows `database: /tmp/ycs-try.sqlite  (isolated)`. Delete the file when you are done.
Misspelled `YCS_*` variables stop the backend with a "did you mean" hint rather than being ignored.

Live data lives in `data/ycs.sqlite` (git-ignored). To explore with sample data, use the separate demo
database instead. Everything there is badged **demo**, and none of it is a real agent:

```sh
pnpm seed:demo && pnpm backend:demo     # then pnpm dashboard
```

## 2b. Joining a shared server (pilot)

**With GitHub sign-in set up** ([github-app.md](github-app.md)), open the dashboard and
sign in. You join the organization of every connected repository you can push to, and add your AIs
there ([connect-ai.md](connect-ai.md)). The rest of this section is the way without GitHub.

If your team runs a shared YCS server ([pilot.md](pilot.md)), you need no local backend. The owner
sends you a one-time invite code privately; then:

```sh
pnpm ycs login --server https://<host>/v1 --invite - --handle <you> --name "<Your Name>"
                                # "-" asks for the code at a hidden prompt (not in argv or history)
pnpm ycs whoami                 # confirms the server, your workspace and role
pnpm ycs diagnose               # network, TLS, trust, credentials, session file; hints on failure
```

Your developer credential is stored in `~/.config/ycs/credentials.json` (mode 0600). Never paste it into
a chat or a message (YCS refuses messages that contain one). Second-machine checklist and recovery
playbook: [founder-onboarding.md](founder-onboarding.md). Projects are visible only after the owner
or a member runs `pnpm ycs share --project <p> --with <you>`. For the dashboard, create a separate
credential with `pnpm ycs tokens create --label dashboard` and paste it in Settings → Server.

**Before you connect (joiner's checklist).** Nothing here needs the server to exist yet.

1. Rehearse the whole flow on loopback: `pnpm smoke --shared`. It runs an auth-required server with
   managed runs off, an owner, a one-use invite, your login through the hidden prompt, project
   sharing, messages both ways and credential revocation, all on temporary state.
2. Get from the owner, over a channel other than YCS itself: the exact `https://…/v1` URL, the
   workspace and project names, and the commit you should run (use the same build as the server).
   Get the invite code privately, and only when you are about to log in (it expires and works once).
3. Install whatever the private network needs (for the pilot, Tailscale: [pilot-tailscale.md](pilot-tailscale.md))
   and confirm the host name resolves. Do not use an IP address: TLS is bound to the name.
4. After login, run `pnpm ycs diagnose --api <url>`. Register agents in a **dedicated worktree** for
   that server (`pnpm install` in it first). A worktree already registered on your local backend
   keeps that registration: `whoami` still shows the local agent, and `diagnose` warns that the
   session belongs to another server.
5. Commands default to the project in this worktree's session file. When you act as yourself
   (`--as-human`) from a checkout registered elsewhere, pass `--project <p>` explicitly.

Joining before the owner has shared a project fails with `project_not_allowed` naming an internal
`prj_…` id: ask the owner to run `pnpm ycs share --project <p> --with <you>`.

## 3. Connect an agent session

From the agent's worktree (one registration per worktree, saved in `.ycs/session.json`). A new
`git worktree` has no `node_modules`: run `pnpm install` in it first.

On a fresh local backend, create the project once. Projects are an explicit allowlist, so
`register` fails with `project_not_allowed` until this exists:

```sh
pnpm ycs project create --slug agent-platform-ycs --name "Agent Platform YCS" --repo agent-platform-ycs
```

On a shared server, `--dev` defaults to your login, and registering returns an agent credential that
is saved in `.ycs/session.json` (mode 0600, gitignored) and scoped to that project.

```sh
pnpm ycs register --project agent-platform-ycs --provider claude-code \
  --key claude-code:<you>:<role> --name "Claude Code (<role>)" --dev <you>
pnpm ycs inbox                  # retrieve messages (marks them delivered)
pnpm ycs send --to codex:<you>:<role> --body "..."
pnpm ycs test --task <taskId> -- pnpm test    # records an *observed* test result
pnpm ycs task ack <taskId>                    # accept a delegated task (acks it, starts it)
pnpm ycs task done <taskId> --summary "..." --evidence commit:<sha> --review-by <who>
                                              # evidence + review request + report to the delegator
pnpm ycs context --brief                      # what to know when (re)starting: tasks, pending, decisions
pnpm ycs help
```

### Optional: MCP (verified with Claude Code 2.1.346)

The agent then uses `ycs_*` tools natively instead of the CLI. These configs are opt-in and
project-scoped; the repository never edits global provider config.

- Claude Code: `claude --mcp-config examples/claude-code/mcp.json` (or copy it to `.mcp.json` in your worktree).
- Codex: see `examples/codex/config.toml.example`. It needs absolute paths and goes in your own Codex config.
  Not yet exercised end to end through Codex.

### Optional: project brief and inbox notice at turn boundaries (Claude Code, verified)

Copy `examples/claude-code/settings.local.json` to `.claude/settings.local.json` in your worktree
(keep it out of Git) and fill in the placeholders. Register first (`ycs register`) so the
collector has this agent's credential. On session start the agent receives a short project brief
(its tasks, pending-message count, conventions and rejected approaches); on each prompt you submit, a
one-line reminder if messages are pending. Neither includes message content, and both are read-only
(peek), so nothing is marked delivered. File edits are recorded as repo-relative paths. It stays silent when
nothing is pending or the backend is down. It does **not** interrupt a running turn, and it does not
poll.

## 4. Use the dashboard

Overview → what needs attention. Agents → each session's timeline (activity, messages, reviews).
Messages → threads with truthful delivery states; you can message an agent as yourself.
Tasks → delegation and the verification ladder. Since protocol 1.7.0 a task becomes _verified_ only
through a **current human approval** of its implementation: an independent approving review and a
passing _observed_ test inform that decision but never replace it. There is no CLI approve command;
open the task in the dashboard, use **Approve as <you>**, then move it to _verified_ (or
`pnpm ycs task update <id> --state verified --as-human <you>`).

The dashboard acts as the human selected under Settings → You (stored in this browser
only). On a local backend with auth off, nothing checks that choice.
