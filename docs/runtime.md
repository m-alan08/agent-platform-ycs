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
- **Claim.** `POST /runs/claim` atomically takes the oldest runnable run for the worker's agent:
  `queued` with `runAt <= now`, or `running` whose lease expired (the previous worker crashed). Every
  claim increments `attempts` and issues a fresh **lease token**. SQLite serialises writers, so no
  row-locking is needed.
- **Fencing.** Heartbeats, checkpoints and completion must present the current lease token. After a
  reclaim, the old worker's writes are rejected (`409 lease_lost`), so a worker that was only slow
  cannot overwrite the new attempt's results.
- **Heartbeat.** The worker extends the lease every third of its length (default lease 120 s) and
  learns whether cancellation was requested.
- **Checkpoint.** The provider's session id (`claude --resume`, `codex exec resume`) and a step note.
  A reclaimed run resumes the provider session instead of starting from nothing.
- **Outcome classification** (patterned on Atlas):

  | Provider result             | Run becomes                          | Attempt counted? | Notes                                         |
  | --------------------------- | ------------------------------------ | ---------------- | --------------------------------------------- |
  | success                     | `succeeded`                          | yes              | worker records result and side effects        |
  | `rate_limit`                | `queued`                             | no               | `runAt` = now + retry-after (default 5 min)   |
  | `usage_limit`               | `paused`                             | no               | resume when the plan resets; checkpoint kept  |
  | `auth`, `unavailable`       | `paused`                             | no               | needs the owner (log in, install)             |
  | `cancelled`                 | `cancelled`                          | yes              | after a cancel request                        |
  | other error                 | `queued` with backoff, else `failed` | yes              | `maxAttempts` default 3; backoff 15 s × 2ⁿ    |
  | lease expired (worker died) | reclaimed                            | yes (next claim) | exhausted attempts → `failed` (`worker_lost`) |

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

No SDK dependency is required: both CLIs are official, already installed by the developer, and use
their own saved login. Neither path needs a paid API key.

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

`ycs worker --executor claude|codex` refuses to start until the person whose login it uses has
consented on that machine (per OS account, per provider, versioned so a changed statement needs new
consent). Other participants can only _request_ runs; the owner approves each one or pre-approves
named requesters.

What consent is and is not: it records a person's informed decision and stops accidental use. It is
not a security barrier against a malicious program already running as that person (which could
write the file itself), just as nothing local is.

Still open before external pilots: confirming with Anthropic that participant-owned headless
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
`checkpoint`, `result`), `ApproveRunRequest`, `CancelRunRequest`, `ResumeRunRequest`, `RUN_ROUTES`.
Executor interface (`@ycs/runtime`): `execute({ prompt, schema, sessionId?, workdir, signal })` →
`{ sessionId, output, usage? }` or a classified `ExecutorError`.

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

An idle worker asks the backend for work every 5 s, backing off to once a minute. These are local
HTTP requests; no provider call is made unless there is an approved run.

## Evidence

| Property                                                                                        | Test                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Approval gate, policy, fencing, retries, limits, cancel, worker-lost                            | `packages/backend/test/runs.test.ts`             |
| Keyed side effects, crash at each phase, stale worker, usage-limit resume with session, outages | `tests/runtime-worker.test.ts`                   |
| Real worker process killed with SIGKILL and recovered                                           | `tests/runtime-crash.test.ts`                    |
| Identity, ownership, project isolation, revocation on a shared server                           | `tests/runtime-auth.test.ts`                     |
| Executor flags, credential stripping, prompt framing, error classification                      | `packages/client/test/runtime-executors.test.ts` |

What was observed with real providers is recorded in [implementation-status.md](implementation-status.md).

## Known limits

- Provider files stay in the scratch directory: runs cannot yet change a repository. Doing so needs a
  worktree per run and the "uncertain side effect, reconcile before retry" handling for commits and
  pushes (Atlas's outbox pattern).
- Codex reports usage-limit resets as a local clock time; the worker assumes the provider and the
  worker share a timezone (they run on the same machine).
- A run's instructions are task text only; message bodies are not passed to the provider.
- Workers are per agent and sequential (one run at a time).
- If a worker process is killed outright (SIGKILL, power loss), its provider subprocess is not
  killed with it and may finish its turn in the scratch directory. It cannot write to YCS (it has
  no credentials), so no side effect is duplicated, but that turn's provider usage is spent. A
  normal stop (Ctrl-C, SIGTERM) cancels the provider first.
