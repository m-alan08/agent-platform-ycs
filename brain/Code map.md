# Code map

| Where | What |
|---|---|
| `apps/dashboard` | The pages people see (Next.js) |
| `apps/desktop` | The Mac app. Its window shows the server's pages; behind it run the person's AIs |
| `packages/backend` | The server: API, live events, one SQLite file |
| `packages/client` | `ycs` commands, and the worker that starts the AIs (`src/runtime`) |
| `packages/protocol` | The contract between all parts. Announce every change |
| `packages/mcp`, `collector`, `adapters` | Codex's area |
| `deploy/server` | Server and pages as one container |
| `tests/`, `tests/e2e` | Tests, and the browser suites |

## Where to read more
- How it fits together: `docs/architecture.md`
- API and its history: `docs/protocol.md`
- How AIs are run: `docs/runtime.md`
- App and its updates: `docs/app.md`. Server: `docs/hosting.md`
- Security: `docs/security.md`. What does not work: `docs/limitations.md`
- Overlap: `docs/overlap.md`. Agents on their own: `docs/autonomy.md`
- Every big change has its plan: `master-plans/`

Older documents describe old states: `docs/implementation-status.md` (2026-12-13), `docs/progress-log.md`, `coordination/STATUS.md`. For today, use [[Now]].
