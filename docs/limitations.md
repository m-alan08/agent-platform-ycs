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

## Identity and security

- **Local mode (default) has no authentication.** Any local process can call the API and act as any
  participant. Mitigations: loopback-only bind (enforced), Host check (DNS rebinding), Origin
  allowlist, JSON-only writes, and a body limit. Do not expose the port.
- **Shared-server mode (`YCS_AUTH=required`)** authenticates every request with per-developer and
  per-agent credentials and isolates workspaces and projects (see [pilot.md](pilot.md)). Residual gaps:
  credentials do not expire; the dashboard stores its credential in browser localStorage; the
  failed-auth rate limiter is in memory; it has been tested with isolated clients on one machine,
  **not yet across founders' machines over a network**.
- Secret detection is pattern-based (common token formats). It blocks obvious credentials and is not a DLP.
- Message bodies are untrusted. The dashboard renders them as plain text, so markdown shows literally.

## Coverage

- **Automatic activity collection is in review** (Codex's `@ycs/collector` on
  `feat/agent-integrations`, changes requested). Until it lands, files touched and branch activity
  appear only when an agent reports them, or as `observed` when recorded by `ycs test`.
- Agents' completion claims, handoffs and evidence are **agent_reported**: shown, never treated as proof.
- MCP tools use generic `{request: object}` input schemas, and task creation and review requests are
  CLI/API only. These are review findings on C1 and are deferred to conserve Codex usage.
- One backend instance with one SQLite file. Founders share it over HTTPS in shared-server mode; there
  is no multi-instance replication or offline sync (see the SQLite evaluation in [pilot.md](pilot.md)).
- Memory search is a substring match, not semantic retrieval.
