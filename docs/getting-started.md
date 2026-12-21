# Getting started (founders)

Everything runs on your machine. Nothing is deployed and no paid inference API is used.

## 1. Install (once)

```sh
git clone git@github.com:m-alan08/agent-platform-ycs.git && cd agent-platform-ycs
corepack enable                 # or prefix every pnpm command with `corepack pnpm`
pnpm install                    # 7-day minimum release age is enforced
pnpm hooks:install              # commit-message policy (no AI attribution trailers)
```

Requires Node 22.13+ (`.nvmrc`). Use your own git identity: the platform never sets it.

## 2. Run

```sh
pnpm dev                        # backend http://127.0.0.1:4317  +  dashboard http://127.0.0.1:3317
pnpm doctor                     # read-only preflight: toolchain, hook, services, registration
```

Live data lives in `data/ycs.sqlite` (git-ignored). To explore with sample data, use the separate demo
database instead. Everything there is badged **demo**, and none of it is a real agent:

```sh
pnpm seed:demo && pnpm backend:demo     # then pnpm dashboard
```

## 2b. Joining a shared server (pilot)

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

## 3. Connect an agent session

From the agent's worktree (one registration per worktree, saved in `.ycs/session.json`):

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
Tasks → delegation and the verification ladder. A task becomes _verified_ only after a human
approves the current implementation. Independent reviews and observed test results inform that
decision but cannot replace the approval.
