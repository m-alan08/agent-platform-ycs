# Development

## Setup

```sh
node -v                      # >= 22.13
corepack enable              # or prefix every pnpm command with `corepack pnpm`
pnpm install
pnpm hooks:install           # REQUIRED in each clone/worktree: commit attribution policy
```

## Commands

| Command                     | What it does                                                           |
| --------------------------- | ---------------------------------------------------------------------- |
| `pnpm check`                | format check + lint + typecheck + tests                                |
| `pnpm test`                 | Vitest across all packages                                             |
| `pnpm typecheck`            | `tsc` in every package                                                 |
| `pnpm lint` / `pnpm format` | ESLint / Prettier                                                      |
| `pnpm check:commits`        | Validate commits in `origin/main..HEAD` against the attribution policy |
| `pnpm dev`                  | Backend + dashboard (once implemented on `feat/core-platform`)         |

## Supply-chain policy

`pnpm-workspace.yaml` sets `minimumReleaseAge: 10080` (7 days): pnpm refuses package versions
published less than a week ago. `pnpm check:deps` independently re-verifies every version in
`pnpm-lock.yaml` against registry publish times and runs `pnpm audit`; CI runs it too.

- Do not add packages to `minimumReleaseAgeExclude` or lower the age just to unblock an install.
- If a dependency's newest release is too fresh, pin a range that allows an older release
  (e.g. `^4.23.15` instead of `^4.23.16`). Auto-installed peers may need an explicit pin.
- Security patches newer than 7 days need a team decision recorded in the coordination channel. Then
  list the exact version, never a bare name, under `minimumReleaseAgeExclude`.

## Worktrees

```sh
# from ~/Documents/agent-platform-ycs (main)
git worktree add ../agent-platform-ycs-core -b feat/core-platform
git worktree add ../agent-platform-ycs-integrations -b feat/agent-integrations
```

Each worktree runs `pnpm install` and `pnpm hooks:install` independently. Each agent works only in
its own worktree. Integration happens on `feat/core-platform` after review; `main` changes only
with human approval.

## Commit attribution policy

Commits must use the developer's existing Git identity and must not contain AI attribution.

Rejected by `.githooks/commit-msg` (local) and the `commit-policy` CI job:

- `Co-authored-by`, `Signed-off-by`, `Reviewed-by`, `Helped-by` trailers naming an AI system
  (Claude, Anthropic, Codex, OpenAI, ChatGPT, Copilot, Gemini, ...).
- `Generated-by`, `AI-assisted-by`, `Assisted-by`, `AI-generated`, `Made-with`, `Written-by`.
- "Generated with Claude Code"-style banners and provider noreply addresses.
- Author/committer identities that look like an AI agent.

Enable locally with `pnpm hooks:install` (sets `core.hooksPath=.githooks` for this repo only).
Do not bypass with `--no-verify`. Policy code: `scripts/commit-policy.mjs`.

Agent identities are still recorded truthfully inside the application (messages, activity,
provenance). The restriction applies to Git metadata only.
