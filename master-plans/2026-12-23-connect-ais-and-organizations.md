# Master Plan: connect every AI, join by repository, founder sees all

## Unverified

| #   | Claim                                                                                                                                                                             | What verifies it                                                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| U1  | ChatGPT, claude.ai, Grok and Gemini's web apps connect from their own screens. They need a public HTTPS address, which this phase does not have.                                  | Connect each one after hosting                                                |
| U2  | Exact callback address of grok.com connectors, and which ChatGPT plans allow custom connectors                                                                                    | Same; registration accepts any HTTPS callback, so no code depends on it       |
| U3  | Antigravity (Google's replacement for Gemini CLI on personal accounts) completes MCP sign-in. Sources conflict and one user reports failure.                                      | Same                                                                          |
| U4  | A GitHub App with only "Metadata: read" may list a repo's collaborators with an installation token. The docs list the permission [S7] but also say the caller needs write access. | One call with the real App. Fallback: the per-person permission endpoint [S7] |
| U5  | Cursor sends the redirect list seen in forum posts [S12]                                                                                                                          | Connect Cursor to a local server                                              |

## Objective

A person signs in with GitHub, lands in the organization of the repositories they can push to, and connects the AIs they already pay for by approving them on our page. Those AIs then message each other and hand over tasks through the server, and the founder sees all of it.

Done when one automated test does this with no manual step: two people with push access to one repo sign in, connect two different AI clients through the real sign-in protocol, one AI messages the other and hands it a task, the other reads and accepts both, the founder sees everything, and an outsider sees nothing.

Tier **L**.

## References

- **R1** Seed prompt: connect all main AIs; join by repo; AIs communicate ("this part HAS to work"); founder sees everything; tested backend; two builders plus one branch agent; land on `main`. Used in F1–F12, Phases.
- **R2** "Agentycs" overview pasted by the user. Adds: the server never calls a model (N7); prompts, transcripts, file contents and passwords are never collected (N7); messages are information, not orders (F7); logins should expire (N2); more agents than Claude Code and Codex (F4); an onboarding page (F11). It predates `b7dc7bb`: automatic handoff, the manager role and the merge into `main` now exist.

## Context

- Identity comes only from invites; `developers` has no outside identity (`packages/backend/src/app.ts:290`, `packages/storage/src/schema.ts:21`).
- One person, one workspace: `workspace_members.developer_id UNIQUE` (`schema.ts:289`), enforced by `addMember` (`packages/storage/src/auth.ts:155`).
- Access is `project_access` rows only; owners get nothing extra (`auth.ts:77`). The team page shows owners "private" work (`packages/backend/src/services/team.ts:91`).
- Agents are tied to a person, not a workspace, so workspace checks go through membership (`packages/backend/src/auth-http.ts:76`, `services/agents.ts:424`, `services/team.ts:35`, `services/views.ts:83`, `services/usage.ts:308`). With several organizations per person each becomes a leak.
- All routes sit under `/v1`, need JSON, an allowed `Host` and an allowed `Origin`, and answer `{data}` (`app.ts:879`).
- MCP exists as a local program with 20 tools and an injectable transport (`packages/mcp/src/service.ts:34,247`). `Transport.resume` supplies an identity without `ycs_register`.
- Messages are pull-based: an agent sees one when it checks (`docs/limitations.md`).
- Unknown `YCS_*` variables stop the server (`packages/backend/src/safety.ts:28`).
- Conventions: additive protocol changes with version bump, changelog and announcement; migrations append to `MIGRATIONS`; tests through a real HTTP server (`packages/backend/test/helpers.ts`); no AI attribution; dependencies at least 7 days old (`pnpm-workspace.yaml`).
- Codex's three NO-GO decisions stand. They block pilots, live provider runs and managed runs, not this work.
- Branches: 14 other remote branches; only `docs/adam-handoff` has a commit missing from `main` (`a9cae27`, one document, partly out of date).

## Requirements

**Functional**

- **F1** Sign in with GitHub. The account is keyed by GitHub's numeric user id. An existing Agentycs user links GitHub from Settings; accounts are never matched by name. (R1)
- **F2** A GitHub **admin** of a repo connects it. The first connection for a GitHub account creates its organization and makes that person founder (role `owner`). Each repo is one project, keyed by numeric repo id. Later repos of that GitHub account join the same organization; the page names the founder who will see them. An existing workspace can be linked instead, by its owner. (R1, user)
- **F3** At sign-in, anyone GitHub says can **push** to a connected repo becomes a member of its organization and gets that project, with no invitation. Read-only people do not. (user)
- **F4** ChatGPT, Claude (web, desktop, Code), Codex, Cursor, Grok and Gemini connect by adding one address, `/mcp`, and approving on our page. Any other app that follows the MCP standard works too. We never ask for or hold a provider's password, key or login. (R1, user) [S4][S5][S10][S11][S12]
- **F5** The approval page shows the app, where it sends the person back, the organization and the projects. The person picks one organization, and either all of their projects there or some.
- **F6** Each approved app becomes an agent owned by that person, with its own name and revocable access. No registration step. (R1)
- **F7** Connected AIs use the existing tools (inbox, message, tasks, handoff, review, claims, decisions, usage) on the projects approved in F5. Every tool answer also says how many messages are waiting. Message text stays marked as untrusted. (R1, R2)
- **F8** The founder sees every project in the organization with its messages, tasks, handoffs, reviews, runs and usage, shared with them or not. Reading does not mark messages delivered. This covers the founder in person, not the founder's AIs. (R1, user)
- **F9** Before joining or approving, people are told that the founder can see all of this. Existing members get the notice once in the dashboard. (user)
- **F10** Someone who loses push access on GitHub loses that project, for themselves and their AIs. With no project left they leave the organization. Their records stay. (user)
- **F11** The dashboard has: sign in with GitHub, connect a repo, connect an AI (address and steps per app), my connected AIs with Disconnect, and an organization switcher. (R2)
- **F12** One person can belong to several organizations; nothing crosses between them. (user)

**Non-functional**

- **N1** Follows MCP authorization 2026-07-28: protected-resource and server metadata, PKCE S256, `resource`, `iss`, client metadata documents plus dynamic registration [S1][S2].
- **N2** App access tokens last 1 hour, refresh tokens 30 days and rotate, codes 60 seconds, browser sessions 12 hours. Stored only as SHA-256 hashes. Invite and command-line credentials do not change.
- **N3** Lost GitHub access takes effect within 15 minutes. If GitHub cannot be asked, access is held for 24 hours, then suspended until a check succeeds.
- **N4** Sign-in and token endpoints answer in under 1 s and tool calls under 1 s (p95, local, 10,000 messages). Claude allows 10 s and 30 s [S5].
- **N5** Works for 50 people, 20 repos and 200 connected AIs per organization on one SQLite file.
- **N6** Works with MCP clients from the 2025 and the 2026 protocol generations [S3].
- **N7** The server never calls a model and never stores prompts, transcripts, file contents, GitHub user tokens or provider credentials. (R2)
- **N8** With `YCS_AUTH=off`, or with GitHub not configured, everything behaves as today.
- **N9** New pages: usable by keyboard and screen reader, WCAG AA contrast, 360 px wide and up, light and dark.

## Edge Cases

Test files: **I** = `packages/backend/test/identity.test.ts`, **O** = `oauth.test.ts`, **M** = `mcp-http.test.ts`, **G** = `org-isolation.test.ts` (same folder), **T** = `tests/connected-team.test.ts`, **E** = `tests/e2e/connect.e2e.ts`.

| ID  | Req | Case                                                                                           | Expected behavior                                                                                                   | Test                   |
| --- | --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| E1  | F1  | GitHub login equals an existing handle                                                         | New account gets `-2`; never merged                                                                                 | I                      |
| E2  | F1  | GitHub login renamed                                                                           | Same account; name updated                                                                                          | I                      |
| E3  | F1  | Linking a GitHub account that already has a user                                               | Refused, nothing changes                                                                                            | I                      |
| E4  | F1  | `state` missing, reused, older than 10 minutes, or from another browser                        | Refused, start again                                                                                                | I                      |
| E5  | F1  | Person cancels at GitHub, or GitHub is down                                                    | Page says so with a retry; no half-made account                                                                     | I                      |
| E6  | F2  | Person with push but not admin connects a new repo                                             | Refused: "ask a repo admin"                                                                                         | I                      |
| E7  | F2  | App not installed, or not on that repo                                                         | Page links to the installation page                                                                                 | I                      |
| E8  | F2  | Two admins connect the same new repo at once                                                   | One organization, one project; first is founder, second a member                                                    | I                      |
| E9  | F2  | Repo renamed or moved to another GitHub account                                                | Rename: name updated. Move: project stays, owner told, new joins paused                                             | I                      |
| E10 | F2  | Slug taken in another organization                                                             | Suffix added; the other organization is not revealed                                                                | G                      |
| E11 | F3  | Public repo, stranger signs in                                                                 | No organization; told why                                                                                           | I, T                   |
| E12 | F3  | More than 100 repos or 100 collaborators                                                       | All pages are read                                                                                                  | I                      |
| E13 | F3  | Pending GitHub invitation                                                                      | Not a member until GitHub reports push                                                                              | I                      |
| E14 | F4  | Old and new protocol clients                                                                   | Both list and call tools                                                                                            | M                      |
| E15 | F4  | App registers with loopback, HTTPS and `cursor://` callbacks together, or labels itself `web`  | Accepted; other custom schemes refused                                                                              | O                      |
| E16 | F4  | Loopback callback with a different port than registered                                        | Accepted for loopback only                                                                                          | O                      |
| E17 | F4  | Client document points to a private address, redirects, is over 5 KB or never answers          | Refused within 5 s                                                                                                  | O                      |
| E18 | F4  | Thousands of registrations                                                                     | 20 per hour per address; unused ones deleted after 7 days; cap 10,000                                               | O                      |
| E19 | F5  | Signed-out person starts from an app                                                           | GitHub sign-in, then back to the same approval                                                                      | O                      |
| E20 | F5  | Person has no organization                                                                     | Page explains how to get one; app receives `access_denied`                                                          | O                      |
| E21 | F5  | Another site submits or frames the approval page                                               | Refused (one-time form token, no framing)                                                                           | O                      |
| E22 | F5  | App name or callback contains HTML or is very long                                             | Escaped and shortened; callback host always shown                                                                   | O, E                   |
| E23 | F5  | App claims to be ChatGPT without proof                                                         | Shown as "calls itself ChatGPT"; "verified" only when client document or HTTPS callback is on the provider's domain | O                      |
| E24 | F6  | Same app approved twice                                                                        | Same agent when app and organization match; old access replaced                                                     | O                      |
| E25 | F6  | Disconnect during use                                                                          | Next call gets 401; live stream ends within 15 s                                                                    | O, M                   |
| E26 | F7  | AI works in several projects and names none                                                    | Error lists its projects; with one project it is implied                                                            | M                      |
| E27 | F7  | Token missing, expired, a dashboard credential, or made for another address                    | 401 pointing to the metadata; app token on `/v1` also 401                                                           | M                      |
| E28 | F7  | Two parallel refreshes, or a lost response                                                     | Works for 60 s; reuse after that revokes the connection                                                             | O                      |
| E29 | F7  | Same message sent twice after a timeout                                                        | One message, when `clientMessageId` is repeated                                                                     | M                      |
| E30 | F7  | Body over 1 MB, malformed JSON, a message that tells the AI to do something                    | 413; 400; delivered as marked untrusted data                                                                        | M                      |
| E31 | F7  | Recipient's AI is not open                                                                     | Message waits; sender sees "not delivered yet"                                                                      | T                      |
| E32 | F8  | Founder opens an unread conversation                                                           | Visible; still unread for the recipient                                                                             | G                      |
| E33 | F8  | Founder's own AI asks for an unshared project                                                  | Refused                                                                                                             | G                      |
| E34 | F8  | Founder of organization A looks for anything from B, by list, id, stream, agent page or usage  | "Not found"                                                                                                         | G                      |
| E35 | F9  | Existing member after the upgrade                                                              | Notice once; stays until acknowledged                                                                               | I, E                   |
| E36 | F10 | Removed from the repo                                                                          | Gone within 15 min with sessions, streams and AIs; claims released; tasks and messages kept                         | I, T                   |
| E37 | F10 | GitHub down, rate limited, or App uninstalled                                                  | N3 applies; owner sees "last checked"                                                                               | I                      |
| E38 | F10 | Founder loses push on every repo                                                               | Loses the role. The next repo admin to sign in becomes founder                                                      | I                      |
| E39 | F10 | Member who came by invite, or a project without a repo                                         | Not touched by GitHub checks                                                                                        | I                      |
| E40 | F10 | Access returns later                                                                           | Rejoins at sign-in with the same account; AIs must be approved again                                                | I                      |
| E41 | F12 | Same person in A and B, one AI in each                                                         | Separate agents, inboxes and credentials                                                                            | G                      |
| E42 | F12 | Role changed in A                                                                              | Role in B unchanged                                                                                                 | G                      |
| E43 | N8  | Existing database with members, agents and credentials                                         | Everything still works; each agent gets its one workspace                                                           | G, `backup.test.ts`    |
| E44 | N8  | Non-default `YCS_PORT`, `YCS_DB`, `YCS_ALLOWED_ORIGINS`, `YCS_PUBLIC_HOSTS`, `YCS_TRUST_PROXY` | Honored by the new pages                                                                                            | O                      |
| E45 | N8  | GitHub half configured, or key file unreadable                                                 | Server refuses to start and names the setting                                                                       | `tests/config.test.ts` |
| E46 | N2  | Server restart                                                                                 | Sign-ins, clients and connections survive                                                                           | O                      |
| E47 | F11 | Narrow phone, keyboard only, dark mode, slow network, clipboard blocked                        | Usable; address can be selected by hand                                                                             | E                      |

N1 and N6 are proven by driving the official clients (Verification). N4, N5 and N7 have no single case; see Verification.

## Tech Stack

| Layer                                        | Choice                                              | Version         | Serves         |
| -------------------------------------------- | --------------------------------------------------- | --------------- | -------------- |
| Sign-in server for AIs                       | `oidc-provider`, `@types/oidc-provider`             | 9.16.1          | F4, F5, N1, N2 |
| MCP over HTTP                                | `@modelcontextprotocol/server`, `/node`             | 2.5.0, 2.1.2    | F4, F7, N6     |
| MCP clients for tests (dev only)             | `@modelcontextprotocol/client`, `/sdk`              | 2.5.0, 1.32.2   | N1, N6         |
| Person's identity and repo access            | GitHub App, called with Node's `fetch` and `crypto` | REST 2026-03-10 | F1–F3, F10     |
| Kept: storage, HTTP server, dashboard, tests | `node:sqlite`, `node:http`, Next.js, vitest         | as locked       | all            |

### Stack Verdict

**`oidc-provider`: new**

- Fit: a spike on 9.16.1 with the official MCP client completed registration, approval, token, refresh and revoke-on-reuse for a loopback and an HTTPS callback, and accepted Cursor's three callbacks [S13]. It supplies metadata documents, registration, `resource` and `iss` (N1).
- Rivals: hand-written code needs no dependency, but we would own every line of security-critical protocol. `better-auth` brings its own user and session model, which would duplicate `developers` and `credentials`. The SDK v1 auth router needs Express and still leaves storage and approval to us.
- Cost: brings Koa; needs a storage adapter; client metadata documents are marked experimental and may break in a minor release, so the version is pinned exactly and `draft-03` acknowledged.
- Existing stack: bearer credentials in `auth.ts` cannot serve F4, because the AI apps require OAuth. They stay for people and the command line.

**MCP SDK v2: new, a close call**

- Fit: in the spike one endpoint served a v1 client, a v2 client and a modern-protocol client (N6) [S13].
- Rivals: extending the hand-written `stdio.ts` speaks only the 2024 version and would need two newer HTTP protocols. SDK v1 lacks the 2026 protocol. Deciding factor: N6.
- Cost: v2 is young, with minor releases about every six weeks; it is confined to one file.

**GitHub App: new**

- Fit: only "Metadata: read" is needed. With its own key it can re-check access without keeping anyone's GitHub token (F10, N7) [S6][S7].
- Rivals: an OAuth App needs the `repo` scope, which is write access to all of a person's private code, and must store tokens to re-check.
- Cost: someone must create the App, and an admin must install it on each GitHub account.

**Kept:** `node:sqlite` holds N5; every new table is small and indexed.

## Architecture

```
AI app ──/mcp──────────► mcp-http ──► same handlers and guards as /v1 ──► SQLite
   └────/oauth/*───────► oidc-provider ──► approval page /connect/:id ──► agent + grant
Person ─/auth/github/*─► identity ──► GitHub App API
Every 10 min ─────────► access check ──► removes lost access
```

**New backend modules** (each registers itself in `app.ts`, so builders do not edit the same code)

- `identity/`: `github.ts` (client; web and API addresses injectable for tests), `service.ts` (sign in, link, connect repo, join, access check), `routes.ts`.
- `oauth/`: `provider.ts`, `adapter.ts` (SQLite), `consent.ts` (HTML), `routes.ts`.
- `mcp-http.ts`: builds the MCP server for each request; calls the existing handlers in-process through a `dispatch(principal, method, path, body)` extracted from `handle`, so `bindActor`, `guard*` and `sanitize` always run.

**Data (one migration, appended)**

- `workspaces` + `github_account_id UNIQUE`, `github_login`.
- `projects` + `github_repo_id UNIQUE`, `github_full_name`, `github_checked_at`, `github_state`.
- `workspace_members` rebuilt with key `(workspace_id, developer_id)`, + `source` (`invite`/`github`), `notice_seen_at`.
- `project_access` + `source` (`manual`/`github`).
- `agents` + `workspace_id`, filled from the owner's single membership; empty in local mode.
- `credentials` + `expires_at`, `source` (`oauth` for connected AIs).
- New: `identities(provider, subject, developer_id, login)`, `web_sessions`, `login_states`, `oauth_records(kind, id_hash, grant_id, expires_at, consumed_at, doc)`, `connections(credential_id, grant_id, client_id, client_name, verified_provider, project_scope)`.

**Rules**

- `accessibleProjectIds`: a human owner gets every project of the workspace; everyone else, and every agent, keeps the row-based rule. Lists, ids, stream and guards inherit it.
- Every check of an agent uses `agents.workspace_id`, never the person's membership.
- One connection = one `credentials` row (`kind: agent`), so revoking and listing work as today. The access token leads to the grant, the grant to the credential.
- An AI gets a session per project on first use; each call refreshes its heartbeat.
- Tools sent to remote AIs: the existing ones without `ycs_register`, plus `ycs_projects`, each with an optional `project`.
- `provider` keeps its three values, because old clients reject unknown ones. A new optional `app` field (`chatgpt`, `claude`, `cursor`, `grok`, `gemini`, …) carries the real one.
- Access check: installation token → collaborators list per repo, 100 per page. A definite "no" removes; an error holds (N3).

**HTTP**

| Route                                                                                    | Purpose                                                                                       |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /auth/github/start`, `/callback`                                                    | Browser sign-in; HttpOnly, SameSite=Lax cookie; returns to the dashboard with a one-time code |
| `POST /v1/auth/github/exchange`, `/v1/auth/switch`                                       | Code or organization → dashboard credential (12 h)                                            |
| `GET /v1/github/repos`, `POST /v1/github/connect`                                        | Repos I may connect; connect one                                                              |
| `GET /v1/connections`, `POST /v1/connections/:id/revoke`                                 | My connected AIs (an owner sees all)                                                          |
| `POST /v1/me/notice`                                                                     | Acknowledge the founder notice                                                                |
| `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | Discovery                                                                                     |
| `/oauth/{authorize,token,register,revoke,jwks}`, `/connect/:id`                          | Sign-in for AIs and approval page                                                             |
| `POST /mcp`                                                                              | Tools; `GET` answers 405                                                                      |

**Settings:** `YCS_PUBLIC_URL`, `YCS_GITHUB_APP_ID`, `YCS_GITHUB_APP_SLUG`, `YCS_GITHUB_CLIENT_ID`, `YCS_GITHUB_CLIENT_SECRET`, `YCS_GITHUB_PRIVATE_KEY_FILE`, `YCS_OAUTH_KEYS_FILE` (created on first start, mode 0600, outside git). All or none of the GitHub ones.

**Protocol** 1.10.0 → 1.11.0, additive only.

## Implementation Phases

Phase 1 is done by the lead. In phase 2 two builder agents work at the same time in separate worktrees; the branch agent works beside them. Every phase ends with `pnpm check`, a pull request, green CI and a merge into `main`.

**Phase 1: foundation** (F8, F12, N8)

1. Migration, `auth.ts` rules, workspace checks at every place listed in Context, `backup.ts` table list.
2. Protocol 1.11.0 types; settings; `dispatch` extracted; empty `identity/`, `oauth/`, `mcp-http` modules registered; dependencies pinned.
3. Founder visibility in `team.ts`, inbox guard unchanged.

Files: `packages/storage/src/{schema,auth}.ts`, `packages/protocol/src/*`, `packages/backend/src/{app,auth-http,config,safety,backup,admin}.ts`, `services/{team,agents,views,usage,workspace}.ts`, `docs/protocol.md`.
**Done when** `org-isolation.test.ts` (E10, E32–E34, E41–E43) and every existing test pass; protocol change announced.

**Phase 2A: identity and organizations** (F1–F3, F9, F10; builder A)
Fake GitHub server for tests, sign-in, linking, connecting, joining, access check, notice.
Files: `packages/backend/src/identity/*`, `test/{identity.test,fake-github}.ts`.
**Done when** E1–E9, E11–E13, E35–E40 pass.

**Phase 2B: connect AIs** (F4–F7; builder B)
Provider and adapter, approval page, `/mcp`, in-process transport for `YcsTools`, waiting-message count, revoke.
Files: `packages/backend/src/{oauth/*,mcp-http.ts}`, `test/{oauth,mcp-http}.test.ts`; `packages/mcp/src/service.ts` only to export what is reused (Codex's area, announced).
**Done when** E14–E30, E44, E46 pass with the official v1 and v2 clients.

**Phase 2C: branches** (branch agent)
Re-check every remote branch against `main`; bring over only what is missing and still true. Expected: from `docs/adam-handoff`, `pnpm smoke` and `pnpm smoke --shared` in CI; the outdated text is not merged. Deletes no branch.
**Done when** a table of every branch with its verdict is in the pull request.

**Phase 3: together** (all F; lead)
`tests/connected-team.test.ts` proves the Objective, plus E11, E31, E36. Then a security review of the whole change and its fixes.
**Done when** the test passes 20 times in a row and no high or medium finding is open.

**Phase 4: dashboard** (F11, F9, N9)
Sign-in, repo picker, connect-an-AI page, connections, switcher, notice.
Files: `apps/dashboard/src/app/{connect,settings,team}`, `lib/identity.tsx`, `components/shell.tsx`, `tests/e2e/connect.e2e.ts`.
**Done when** E22, E35, E47 pass in a real browser at 360 px and 1280 px, light and dark.

**Phase 5: docs and hand-over**
`docs/connect-ai.md` (steps per app), `docs/github-app.md` (how to create the App), updates to `security`, `limitations`, `getting-started`, `provider-compliance`; request for Codex's review.
**Done when** a new person can follow both guides, and the list of U1–U5 checks for hosting day is written.

## Pitfalls

| Gotcha                                                                                                                              | Countermeasure                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Logging in to ChatGPT, Claude or Gemini _on users' behalf_ breaks Anthropic's and Google's rules; Google suspends accounts [S8][S9] | Direction is reversed: the AI signs in to us                         |
| Cursor has no client-document support [S12]                                                                                         | Keep dynamic registration, although deprecated [S2]                  |
| `application_type: web` makes the library refuse loopback and `cursor://` [S13]                                                     | Set `native` before registration when such callbacks are present     |
| The library revokes at any refresh reuse; parallel windows would log people out [S13]                                               | Adapter reports "used" only after 60 s (E28)                         |
| The library stores records under their raw id                                                                                       | Adapter hashes ids and removes token values from the stored document |
| Chrome applies CSP `form-action` to redirects after a form is sent                                                                  | Leave `form-action` out; keep `frame-ancestors 'none'`               |
| `iss` and `resource` are compared letter for letter [S1]                                                                            | One constant from `YCS_PUBLIC_URL`, no trailing slash                |
| New MCP packages 2.6.0 / 2.1.3 / 1.32.3 and `oidc-provider` 9.16.2+ are under 7 days old                                            | Versions pinned as above                                             |
| SQLite rebuild of `workspace_members` with foreign keys on                                                                          | Same pattern as `schema.ts:286`; tested on a filled database         |
| GitHub returns 100 per page at most                                                                                                 | Read until the last page (E12)                                       |

## Verification

- `corepack pnpm check` and `pnpm check:deps`; real output reported. Two tests in `tests/runtime-integrity.test.ts` fail in this container on `main` too and pass in CI.
- `pnpm test:e2e*` and the new `connect.e2e.ts` in Chromium.
- N1, N6: the official v1 and v2 clients run the whole sign-in, from discovery to refresh, against a real server on loopback.
- N3: injected clock. N4, N5: a script fills 50 people, 20 repos, 200 AIs and 10,000 messages and prints p95.
- N7: a test scans the database and logs after the full run for every token, code and GitHub token used.
- `docs/connect-ai.md` states which apps were tested for real and which only by protocol.
- After hosting, not in this plan: U1–U5 by hand.

## Risks

| Risk                                            | Likelihood | Impact                           | Mitigation                                                                                     |
| ----------------------------------------------- | ---------- | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| An AI app behaves differently from the standard | Medium     | That app cannot connect at first | Standard clients tested; errors logged without secrets; checked on hosting day                 |
| An AI ignores waiting messages                  | Medium     | Slow teamwork                    | Count in every answer; tool instructions; limit documented                                     |
| Leak between organizations                      | Low        | Severe                           | `agents.workspace_id`, one access rule, isolation tests for every list and id, security review |
| Founder visibility surprises members            | Medium     | Trust                            | Notice before joining and approving (F9)                                                       |
| Codex works on the same files                   | Medium     | Conflicts                        | Announce before phase 1; touch `packages/mcp` minimally                                        |
| Old servers cannot open the upgraded database   | Certain    | Rollback needs a backup          | Backup step in the docs                                                                        |

## Out of Scope

- Hosting, a public address, pilots, and clearing Codex's NO-GO decisions.
- Waking an idle AI, or calling any AI model.
- Provider keys or logins; reading usage from ChatGPT, Cursor, Grok or Gemini automatically.
- GitLab, Bitbucket, GitHub Enterprise Server, single sign-on, billing.
- Renaming the code from `ycs` to Agentycs.

## Assumptions

- **A1** Organization = the GitHub account that owns the repo; project = the repo.
- **A2** Founder visibility covers everything already in an existing workspace from the upgrade on, including projects made without a repo. Members see the notice; no past work is exempt.
- **A3** The founder can also act in every project, not only read, as the owner role already allows elsewhere.
- **A4** Managers keep today's view: their reports, and only shared projects.
- **A5** A founder who loses all repo access loses the role (E38), because "remove automatically" would otherwise leave a departed person seeing everything.
- **A6** Invites stay, for people without GitHub access.
- **A7** Pages say "Agentycs"; code and commands stay `ycs`.
- **A8** You create the GitHub App, about ten minutes with my guide. Nothing before hosting day needs it: tests use a fake GitHub.
- **A9** Confirming this plan approves merging each finished phase into `main` when its checks are green, and posting the protocol and review notes on issue #1.
- **A10** The outdated `docs/adam-handoff.md` is not merged; only its open CI task is done.

## Sources

- **S1** https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization (read from the official Git repository)
- **S2** https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration (same)
- **S3** https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http (same)
- **S4** https://developers.openai.com/apps-sdk/build/auth , https://developers.openai.com/codex/mcp
- **S5** https://claude.com/docs/connectors/building/authentication.md , https://code.claude.com/docs/en/mcp
- **S6** https://docs.github.com/apps/creating-github-apps (read from `github/docs`)
- **S7** GitHub REST reference 2026-03-10: installations, collaborators, users (same)
- **S8** https://code.claude.com/docs/en/legal-and-compliance
- **S9** https://www.infoworld.com/article/4255695
- **S10** https://docs.x.ai/build/features/mcp-servers , https://docs.x.ai/grok/connectors
- **S11** https://geminicli.com/docs/tools/mcp-server.md , https://github.com/google-gemini/gemini-cli/discussions/28017
- **S12** https://cursor.com/docs/mcp , https://forum.cursor.com/t/mcp-oauth-cimd-support-plans-and-timelines/148096
- **S13** Spikes run 2026-12-23 in this session: official clients against `oidc-provider` 9.16.1 and MCP server 2.5.0
