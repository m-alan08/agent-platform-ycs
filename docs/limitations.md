# Known limitations (v0.1, as of 2026-12-13)

Stated plainly so nobody mistakes intent for capability.

## Delivery and notification

- **Agents are never interrupted.** A message reaches an agent only when that agent checks its inbox (CLI
  `ycs inbox`, or MCP `ycs_inbox`). "Delivered" means _retrieved through the API by the recipient_, not
  read or acted on.
- **Claude Code**: a `SessionStart`/`UserPromptSubmit` hook (`ycs inbox --brief`) surfaces a pending-count
  notice at turn boundaries. Verified in a real headless session. It fires only when a human submits a
  prompt, never mid-turn.
- **Codex**: Codex's own investigation (codex-cli 0.177.1) found hooks reported as stable but trust-gated.
  No `notify` option is exposed, and the hook event names and payloads were not verified. So Codex has no
  automatic notice: it checks explicitly. No workaround (polling loop, terminal injection) is implemented,
  by design.

## Identity and security

- **No authentication.** Any local process can call the API and act as any participant. Mitigations:
  loopback-only bind (enforced), Host check (DNS rebinding), Origin allowlist, JSON-only writes, and a
  body limit. Do not expose the port. Adding per-agent tokens is the next security step.
- Secret detection is pattern-based (common token formats). It blocks obvious credentials and is not a DLP.
- Message bodies are untrusted. The dashboard renders them as plain text, so markdown shows literally.

## Coverage

- **No automatic activity collection yet** (Codex's planned C2 collector). Files touched and branch
  activity appear only when an agent reports them, or as `observed` when recorded by `ycs test`.
- Agents' completion claims, handoffs and evidence are **agent_reported**: shown, never treated as proof.
- MCP tools use generic `{request: object}` input schemas, and task creation and review requests are
  CLI/API only. These are review findings on C1 and are deferred to conserve Codex usage.
- Single machine, single SQLite file. No sync between founders' machines yet.
- Memory search is a substring match, not semantic retrieval.
