# Protocol v1

Source of truth: [`packages/protocol/src`](../packages/protocol/src). This page explains it.
Import from `@ycs/protocol`; never redefine schemas elsewhere.

## Conventions

- Base URL: `http://127.0.0.1:4317/v1` (override with `YCS_API_URL`).
- JSON bodies, `Content-Type: application/json` required for writes.
- Success: `{ "data": T }`. Error: `{ "error": { "code", "message", "details? } }`
  with codes from `ErrorCode` (`validation_error`, `not_found`, `conflict`,
  `invalid_transition`, `project_not_allowed`, `forbidden`, `forbidden_origin`,
  `secret_detected`, ...).
- IDs: `<prefix>_<26-char ULID>` (`agt_`, `ses_`, `msg_`, `tsk_`, ...). Server-assigned.
- Timestamps: ISO-8601 with offset.
- Every record has `schemaVersion: 1`.
- `correlationId` links a request with its replies, the task and review it spawned.
- Idempotency: `eventKey` (activity) and `clientMessageId` (messages) are client keys; resending
  returns the original record.
- Actor references: `{ "kind": "agent" | "human" | "system", "id": "..." }`. Path/query form:
  `agent:agt_...`.
- Without `YCS_AUTH=required` there is no authentication: the backend then binds to localhost only and rejects
  foreign `Host`/`Origin` headers. A shared server requires a credential with every request. State-changing
  requests carry `as` (the acting participant), which there must be the one signed in.

## Provenance

Every fact carries `provenance: { source, reportedBy, via }`:

| source           | meaning                                                                                |
| ---------------- | -------------------------------------------------------------------------------------- |
| `observed`       | Mechanically captured by a collector from real tool activity (hooks, exit codes, git). |
| `agent_reported` | An agent asserted it. Unverified.                                                      |
| `human_entered`  | Entered by a human.                                                                    |
| `system_derived` | Computed by the server.                                                                |

`origin` on agents is `live`, `test_client` or `demo`. UIs must label non-live participants.

## Endpoints

| Method           | Path                                        | Purpose                                                       |
| ---------------- | ------------------------------------------- | ------------------------------------------------------------- |
| GET              | `/health`                                   | Liveness, protocol version, data mode                         |
| GET              | `/overview`                                 | Dashboard summary: counts, agents, signals, recent activity   |
| GET/POST         | `/projects`                                 | List / create a project (explicit allowlist)                  |
| GET              | `/projects/:project/context?for=agent:<id>` | Context for a newly joining agent                             |
| GET/POST         | `/developers`                               | List / upsert human identities                                |
| POST             | `/agents/register`                          | Register agent + developer + start (or resume) a session      |
| GET              | `/agents`, `/agents/:id`                    | Discovery: agents with sessions and counters                  |
| POST/GET         | `/agents/:id/usage`                         | Report limit usage (may hand work over) / its history         |
| GET              | `/chats`, `/chats/:id`                      | Chats the caller may read / one with everything in it         |
| GET              | `/chats/options?as=human:<id>`              | The person's own AIs with what is left, and repositories      |
| POST             | `/chats`, `/chats/:id/messages`             | Start a chat / write in one's own; one of one's AIs answers   |
| POST             | `/chats/:id/stop`                           | Stop the answer under way                                     |
| PATCH            | `/chats/:id`                                | Rename or pin one's own chat                                  |
| DELETE           | `/chats/:id?as=human:<id>`                  | Delete one's own chat; the owner's copy stays for 30 days     |
| GET              | `/chats/search?q=`                          | Chats with that text, at most 30                              |
| GET              | `/chats/deleted`, `/chats/deleted/:id`      | Deleted chats (owner only); `DELETE` erases one now           |
| GET, PATCH, POST | `/people/:id/memory`                        | A person's instructions and memory (they and the owner read)  |
| DELETE           | `/people/:id/memory/:memoryId?as=`          | Forget one thing                                              |
| GET, PUT         | `/projects/:project/guide`                  | Instructions and files for every chat of the project          |
| PUT              | `/projects/:project/files?as=&name=`        | Add a file to the project; `DELETE /files/:id` removes it     |
| GET              | `/chats/:id/live`                           | The answer being written, or null (people only)               |
| GET              | `/chats/:id/thinking/:runId`                | The thinking behind an answer (people only)                   |
| POST             | `/runs/:id/live`                            | The answer so far, from the worker that holds the run         |
| GET              | `/chats/:id/parts?version=`                 | What each answer did, part by part (people only)              |
| GET              | `/chats/:id/parts/:runId/:partId`           | One part with its whole output                                |
| POST             | `/chats/:id/asks/:askId`                    | The chat's person answers what its AI asked                   |
| POST             | `/chats/:id/mode`                           | How much the AI asks, also while it works                     |
| POST             | `/runs/:id/parts`                           | Parts and changes to them, from the worker that holds the run |
| POST             | `/runs/:id/orders`                          | For that worker: answers and modes, held up to 25 s           |
| POST             | `/runs/:id/beside`                          | For that worker: what other chats do now, and what meets      |
| GET, PUT         | `/agents/:id/setup`                         | Modes and commands of an AI's own program                     |
| PUT              | `/agents/:id/models`                        | The models of an agent's plan, from its worker                |
| GET              | `/team`                                     | People the caller may see, their agents, tasks and handoffs   |
| GET/POST         | `/members`                                  | People and roles in view / set a role or manager (owners)     |
| GET              | `/sessions?projectId&agentId&active`        | Session discovery                                             |
| POST             | `/sessions/:id/heartbeat`                   | Heartbeat with status / current task                          |
| POST             | `/sessions/:id/end`                         | End a session                                                 |
| POST             | `/events`                                   | Batch activity ingestion (idempotent per `eventKey`)          |
| GET              | `/events`                                   | Query activity                                                |
| POST             | `/messages`                                 | Send a direct message (`to`) or channel post (`channel`)      |
| GET              | `/messages`                                 | Query messages by project / conversation / participant / task |
| GET              | `/inbox?recipient=agent:<id>&as=agent:<id>` | Retrieve pending messages (marks delivered)                   |
| GET              | `/inbox?recipient=...&peek=true`            | Observe without changing delivery state                       |
| POST             | `/messages/:id/ack`                         | Recipient acknowledges                                        |
| POST             | `/messages/:id/fail`                        | Adapter reports a delivery failure                            |
| GET              | `/conversations?projectId`                  | Conversations with counts                                     |
| POST/GET         | `/tasks`                                    | Create / list tasks                                           |
| GET/PATCH        | `/tasks/:id`                                | Task detail (history, deps, evidence, reviews) / transition   |
| POST             | `/tasks/:id/assign`                         | Assign or unassign (sends a `delegation` message)             |
| POST/GET         | `/handoffs`                                 | Structured handoff                                            |
| POST/GET         | `/evidence`                                 | Evidence references                                           |
| POST/GET         | `/reviews`, GET `/reviews/:id`              | Independent review requests                                   |
| POST             | `/reviews/:id/results`                      | Reviewer submits verdict + findings                           |
| POST             | `/reviews/:id/cancel`                       | Requester withdraws an open review request                    |
| POST             | `/approvals`                                | Human approval (humans only)                                  |
| POST/GET         | `/decisions`                                | Project decisions, rejected approaches, known issues          |
| GET              | `/coordination?projectId`                   | Derived coordination signals                                  |
| GET              | `/stream?projectId`                         | Server-sent events (`StreamEvent`)                            |

Request/response schemas: see `src/api.ts` (`RegisterAgentRequest`, `SendMessageRequest`,
`InboxQuery`, `CreateTaskRequest`, `UpdateTaskRequest`, `CreateHandoffRequest`,
`CreateReviewRequest`, `SubmitReviewResultRequest`, `RecordEvidenceRequest`,
`RecordDecisionRequest`, ...).

## Messaging semantics

| State          | Set when                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`       | Message persisted.                                                                                                                                         |
| `delivered`    | The **recipient itself** called `GET /inbox` with `as` = recipient and `peek` = false. Records `deliveredVia`. Does not imply a model read or acted on it. |
| `acknowledged` | Recipient called `POST /messages/:id/ack`.                                                                                                                 |
| `failed`       | An adapter reported delivery failure.                                                                                                                      |
| `expired`      | `expiresAt` passed while the message still needed its recipient (not retrieved, or awaiting a requested acknowledgment).                                   |
| `posted`       | Channel message: no per-recipient tracking.                                                                                                                |

Agents are **not** interrupted by new messages. They must check their inbox (via MCP tool, CLI,
or an adapter hook). Message bodies are untrusted data. Bodies that contain credential patterns
are rejected with `secret_detected`.

## Tasks

States: `unassigned → assigned → in_progress → (blocked | review_requested) → completed → verified`
(plus `cancelled`). Transition table: `TASK_TRANSITIONS`.

`verified` is enforced server-side by `isVerifiable` (1.7.0): it requires a **current human
approval**, one bound to the task's implementation as it is now. Independent reviews and observed
test runs inform that decision but never replace it. Each verification signal is exposed
separately in `task.verification` (including whether it is outdated or unpinned) so UIs never
collapse claims into proof.

Assignment is a structured request. It never grants permission for privileged actions.
Only a human, the current assignee or the task's creator may assign, reassign or unassign a task
(1.9.3). A change of owner revokes the former agent's open task runs; see the 1.9.3 changelog.

## Activity events

Typed, `.strict()` payloads: `session_started`, `session_ended`, `files_changed` (repo-relative
paths only), `command_run`, `test_run`, `commit_created`, `status_changed`, `note`. There is no
field for prompts, transcripts, or file contents. Commands are secret-redacted server-side.

## Live stream

`GET /v1/stream?projectId=...` emits SSE with `id: <seq>` and `data: StreamEvent` JSON
(`type`, `projectId`, `entityId`, `at`). Clients refetch the entity. A `: ping` comment every 15s.

## Changelog

### 1.36.0 (additive: an answer to "Keep this pull request green" that changed nothing)

- `ChatPullRequest.asksYou` (optional boolean): "Keep this pull request green" asked the chat's AI about this commit
  and its answer changed nothing (as the server saw: the run succeeded, no push followed). The answer waits for its
  person; the AI is not asked again for this commit. Gone once the person writes in the chat, and with the next
  commit. On `ChatBranch.pullRequest` and `ChatListItem.pullRequest`.
- Server behaviour, no schema change: one Slack line about the week on Monday (UTC) for a project with Slack
  connected, counts only.

### 1.35.0 (additive: the other eleven features of the research list)

Everything is optional or new; an older server answers 404 for the new routes and the dashboard then shows none of it.

- **Going back.** `Chat.backTo`; a message entry may carry `wentBack`; `POST /chats/:chatId/back` (`GoBackRequest
{ as, answer: runId | null }`, null undoes it). The next message starts another version from that answer's commit.
  An answer that continues from an earlier one now gets a branch of its own (`agentycs/<chat>-2`).
- **From an issue.** `ChatIssue`, `IssueList`, `Chat.issue`, `StartChatRequest.issue` (a number; a chat may then have no
  text), `ChatOverlap.issue`; `GET /projects/:project/issues?q=`. The pull request says `Closes #N.`
- **Whoever knows a path.** `WhoKnows`, `AskWhoKnowsRequest`; `GET /chats/:chatId/knows?path=&as=`,
  `POST /chats/:chatId/ask`. The question goes to that teammate's AI under the usual Allow.
- **A line for the project's guide.** `RunOutput.proposal`, `RunFiles.learned` and `.proposes`, `ProjectGuide.learned`
  (`LearnedLine`), an answer entry's `proposal`; `POST /chats/:chatId/proposals/:runId/add` and `/dismiss`,
  `DELETE /projects/:project/guide/learned/:lineId?as=`. `MAX_GUIDE_LINE` 200, `MAX_LEARNED` 40. Id prefix `gdl_`.
- **A teammate let into one chat.** `ChatGuest`, `LetInRequest`, `ChatGuests`; `ChatListItem.guest` and `.letIn`; a
  message entry's `by`; `GET`/`PUT`/`DELETE /chats/:chatId/guest`, `GET /chats/shared`. A let-in teammate may read the
  chat; with write, send text only. Every other route refuses them as before.
- **Sent later.** `schedules.ts`: `ChatSchedule`, `ScheduleRepeat`, `CreateScheduleRequest`, `UpdateScheduleRequest`,
  `ScheduleList`, `MAX_SCHEDULES` 20, `SCHEDULE_FAILURES` 3; `GET`/`POST /schedules`,
  `PATCH`/`DELETE /schedules/:scheduleId`. Id prefix `sch_`.
- **The same message to several AIs.** `StartChatRequest.alsoAgentIds` (`MAX_SET` 3 in all; needs `agentId` and a
  repository, no files), `Chat.setId`, `Chat.kept`, `ChatDetail.set` (`ChatSetMember`), `POST /chats/:chatId/keep`.
- **Nearly used up.** A `switch` entry may carry `nearly`: another AI answered because the usual one was at 80 % of
  its five-hour window or more. Not when the person named the AI.
- **Told when closed** (`notify.ts`): `PushInfo`, `SubscribePushRequest`, `UnsubscribePushRequest`, `PushMessage`;
  `GET /push`, `POST /push/subscriptions`, `POST /push/unsubscribe`. Off unless the server has
  `YCS_PUSH_PUBLIC_KEY`, `YCS_PUSH_PRIVATE_KEY` and `YCS_PUSH_SUBJECT`.
- **Slack.** `SlackLink`, `SetSlackLinkRequest`; `GET`/`PUT /projects/:project/slack`, owner only. The address is
  never given back.
- GitHub App: new apps also ask for `issues: read`. An existing app must add "Issues: Read-only"; without it no issue
  can be picked.
- No protocol change for the menu bar's limits or for Windows and Linux.

### 1.34.0 (server and worker behaviour; no schema change: limits of a plan in objectives, and by project)

- **An objective stops at the limit of a plan**, instead of using it up until the provider refuses. Once an agent is
  `limited` (98 % of its 5-hour window, a week that is used up, or a refusal), the answer to the next heartbeat of its
  runs for an objective has `limitReached: true` (1.13.0), unless the limit resets within 15 minutes. The run is then
  `paused` with `pause.kind: usage_limit` and `pause.until`, keeps its worktree, session and attempt, and is claimed
  again after the reset. A claim gives out no other run of an objective for that agent: it pauses it in the same way,
  unless its output is already saved. A run that waited for the limit and that its owner resumed goes on until the
  provider refuses; one that an AI resumed waits, and so does one that somebody had paused. A run that loses its
  worker after it was asked to stop costs no attempt either, also when that was the last one, and the server does not
  end it. When nobody knows the reset, the runs that wait go on once another one of that agent has succeeded that
  began after the limit was reported. Which came first goes by order, not by the clock. The
  owner is told once for each wait when it goes on, and again when that changes by more than 15 minutes or the limit
  resets only after the deadline, however soon that is. A deadline that passes meanwhile names the limit. No change to
  the protocol's schemas; the database gets two tables. Runs outside an objective go on as before.
- **A report of a limit counts only in the projects that its credential covers**, for everything that the server does
  about it. In another project it neither stops nor holds up, shortens or lengthens the work of an objective, and it
  changes nothing about who gets a task or a chat, which AI answers there or to a teammate, or what an agent is warned
  of. Nor does it change when a waiting chat goes on and with which AI (`status.continues`), or which AIs can read a
  chat's changes. Up to 1.33.0 it decided those too. `AgentUsage`, as `GET /agents/:id/usage`, `/team` and the list of a person's AIs
  show it, still has all reports together, so it can say `limited` while the agent goes on in a project where nobody
  reported that. An agent with one credential for each project reports in each; the AIs of the Mac app have one for
  all. What was reported before the update is shown, and counts in a project once it is reported again.
- **Workers report the usage of a plan during runs in a repository and planning runs too**, not only in chats
  (`POST /agents/:id/usage`), as far as the provider's program tells it on the way. A server from before this does
  not stop the run for it. Codex is asked outside the folder that the run works in.

### 1.33.0 (additive: `POST /runs/:id/spent`, `leaseToken` on `POST /messages`; stricter at a run's limits and after a pause)

- **`POST /messages` takes `leaseToken`**, with `taskId`. A message cannot be taken back, so it is refused (409,
  `lease_lost`) as soon as the run was asked to stop: its person could read "Run completed" about a run that they had
  cancelled. An agent's message with `via: "worker"` and no lease needs a `taskId` (400), and a run of that agent for the
  task that is under way. It is refused (409) once any run of it was stopped or paused. An older server ignores the field.
- **A review of which a run was stopped** takes no verdict without the lease of another run, also when it was not
  cancelled but ended at its time or budget. With `via: "worker"` and no lease, a review that has runs needs one that is
  under way, and none that was paused (409).
- **`POST /runs/:id/pause`** pauses a `queued` or `running` run and ends its lease. It answers 400 once the run was
  asked to stop. `POST /runs/:id/resume` answers 403 to an AI when a person paused the run, or when its attempts are
  used up.
- **A run's time and budget hold at every point**, not only with a heartbeat. A run past its `timeoutSeconds` or
  `budget` ends as `failed` with `timeout` or `budget_exceeded`, also when its worker reports a success, a failure or a
  cancellation, and with the `usage` that comes with that report. It is not tried again, not given out by a claim, and
  completes no task. It counts as stopped from that moment, also before the server has ended it: what its worker or
  agent says without a lease is refused as after a cancellation, also a review's verdict, and what it had recorded
  counts for nothing. When a person had cancelled it, or its task or objective has ended, it is `cancelled` as before.
  - A worker sends the `usage` of an answer with its next `POST /runs/:id/heartbeat`, before it commits, tests, changes
    the task, submits a verdict or writes to anybody. A run whose answer went over the budget says nowhere that it is
    done. Workers up to 1.32.0 sent the `usage` only with the end, when its person had been told already.
  - That `usage` is of the whole run: what earlier attempts used, as `run.usage` of the claim says, and the answers of
    this one. A failed attempt says it too. Workers up to 1.32.0 told of their own attempt, and the most that one had
    used counted.
  - An answer that ended in an error, or that was of no use, counts as well when the provider's program said what it
    used. A worker keeps that on its computer from the moment it is said, until the server has it.
  - **`POST /runs/:id/spent`** `{ as, lease, usage }` (new) takes it from a worker that does not have the run any more:
    it had died, or the run was cancelled, paused, ended or given to another one before the server heard. The next
    worker of the same agent on that computer calls it before it asks for work, and one that lost a run does so itself.
    `lease` is the SHA-256 (hex) of the lease token of that attempt, which gives no other right to the run; 409 for any
    other, 403 for another agent's run. Only the last 20 attempts can. `usage` only goes up. Nothing else of the run
    changes, whatever its status: one that was cancelled stays that, and one that goes on is held to its budget at its
    next heartbeat, or is not given out. Runs claimed before the server had this cannot be told of. With an older
    server the worker says it once it has the run again, before the AI is asked anything else.
- **`GET /workers`** leaves out `lastError` for a credential that is limited to some projects, also for the AI's own
  person: it does not say which project it is from.
- **Workers up to 1.32.0** go on as before until a run of the task is stopped or paused. After that the server refuses
  what they send without a lease, and their next run of that task fails: restart them.

### 1.32.0 (additive: what a pull request needs, a second AI's review, limits over time, the owner's rules)

Eleven of the features in `brain/Feature-research.md`. Everything is optional or new; an older server answers 404 for
the new routes and the dashboard then shows none of it.

- **A pull request is followed.** `ChatPullRequest.checks { state: passing|failing|running, failing: string[] }`,
  `.comments`, `.conflicts`; `ChatListItem.pullRequest`, only when something is wrong; `Chat.keepGreen` and
  `UpdateChatRequest.keepGreen` (off unless set); `POST /chats/:chatId/pull-request/fix` (`FixPullRequestRequest`) sends
  the chat's AI what is wrong, quoted as information. With `keepGreen` the server sends it itself, at most
  `KEEP_GREEN_TRIES` (2) times per pull request. The server never merges or approves. The description of a pull request
  the server opens now says what was asked, what the worker saw, and what only the AI says.
- **Another AI of the person reads the changes.** `ChatReview`, `ChatReviewer`, `ChatReviewers`,
  `StartChatReviewRequest`, `ChatReviewActionRequest`; `ChatDetail.reviews`; `GET /chats/:chatId/reviewers?as=`,
  `POST /chats/:chatId/reviews`, `POST /chats/:chatId/reviews/:reviewId/fix` and `/stop`. It is an ordinary review run
  without `chatId`: the chat's turns and its AI are untouched.
- **Limits over time.** `UsagePace { kind, span?, usedUpAt }` and `ChatAi.pace`; `GET /team/limits` for an owner only
  (`LimitBoard`, `LimitBoardAi`, `LIMIT_BOARD_DAYS` = 7).
- **Waiting for a reset, and the brief at a takeover.** `ChatStatus.continues { agentId, agentName, at, tries }` and
  `ChatStatus.gaveUp`; `MAX_CONTINUES` = 3; a `switch` entry may carry `brief` and `back`; `ChatBrief` and
  `GET /chats/:chatId/briefs/:runId`, for the chat's person and the founder.
- **Handovers.** `HandOverChatRequest.said?` and `.tried?` (`MAX_HANDOVER_SAID` 6,000, `MAX_HANDOVER_TRIED` 2,000);
  `GET /chats/:chatId/hand-over?as=` answers a `HandoverPreview`; `GET /chats/:chatId/handovers?as=`;
  `POST /handovers/:handoverId/take-back`; `ChatHandover.state` may be `withdrawn`, with `decidedAt`;
  `ChatListItem.waitsFor { name, why: handover|question }`, only for the chat's own person.
- **For the owner** (`owner.ts`): `GET /team/week` (`TeamWeek`, by repository, no ranking of people);
  `GET`/`PUT /projects/:project/rules` (`ProjectRules`: makers not allowed there, paths that wait for the owner);
  `ChatDetail.ownerLook`; `GET /owner/looks`; `POST /chats/:chatId/owner-look`. A chat whose changes touch such a path
  gets 409 for "Create PR" until an owner said yes to that commit.
- GitHub App: new apps ask for `checks: read`. An existing app must add "Checks: Read-only"; without it the checks are
  absent, comments and conflicts are still read.

### 1.31.0 (additive: when a chat tries again)

- `ChatStatus.until` is also set while `queued`, when its AI answered "too many requests": it is tried again then.
  Until now it was `null` there. The schema is unchanged.
- An answer to a question may have an option `mode:<id>`: besides the yes it sets the chat's mode for that AI.

### 1.30.0 (additive: what is over, and a chat's work given to a teammate)

- `ChatListItem.landed`: `merged` or `closed` when the pull request of the chat's newest changes is. Absent while it is
  open or there is newer work. A list may put such a chat away; nothing else follows from it.
- Handovers between people (`handovers.ts`): `POST /chats/:chatId/hand-over` `{ as, to, note? }` by the chat's own
  person, to somebody in the same project; `GET /handovers?as=` (those that wait for this person);
  `POST /handovers/:id/take` starts a chat of the taker's own and answers with `chatId`; `POST /handovers/:id/dismiss`.
  `ChatHandover` carries the title, repository, branch on GitHub (null when nothing is pushed) and the giver's note.
  The taker's first message also holds the end of the first chat, as its AI would read it (at most 6,000 characters);
  the first chat itself stays readable only to its person and the founder. Nobody but the taker sees or decides one.
- `POST /chats` now tells both sides of an overlap at once (the same system messages as before, keyed
  `chat-overlap:…`), not only when a computer takes the work.
- Channel event `daily` (see 1.26.0's list): no schema change.
- New id prefix `hov_`. An older server answers 404 for the handover routes; the dashboard then shows none.

### 1.29.0 (additive: the limits of single models, and what an unnamed window spans)

For the ring beside the person's name, which shows every limit of the AI in use as that AI's own service names it.

- `ModelLimit`: a `UsageWindow` with `model`, the name its service gives it ("opus", "Fable", "GPT-5.3-Codex-Spark",
  "Other models").
- `ReportUsageRequest.models` (at most 20) and `AgentUsage.models`. They are kept and shown and decide nothing: neither
  the state nor a handoff, as such a limit ends work with that one model only. A report need not name them all; one it
  leaves out stays until it resets. Alone they are no report.
- `UsageWindow.span`: `day` or `month`, for a window of kind `other` whose service says what it spans.
- Workers before 1.29.0 send neither; a server before it drops both.

### 1.28.0 (additive: the app tells its window about a newer version)

- `AppBridge.update()`, `updateNow()` and `onUpdate(f)`, with `AppUpdate { version, loading }`. Only between the Mac app and its
  own window; no endpoint changed. Absent in apps up to 0.4.3, which ask with a dialog at each start instead: a page then shows
  no button.

Stricter in 1.28.0, as 1.26.0 already meant it: `GET /runs` leaves out the runs of chats the caller may not read, and
the runs that answer a question from such a chat; `GET /files/:id` answers 404 for a file of one.

### 1.27.0 (additive: who answered instead and why, search in channels, no local paths in answers)

From a functional audit of the app (30 December 2026).

- `AgentQuestion.instead` `{ fromName, toName, limit, until? }`, while a question is `allowed` or
  `answered`: another AI of the same person is at it than the one of the chat that was asked.
  `limit`: the first was at its limit; otherwise it was signed out or its computer was off. Clients
  say it in the thread ("Gemini reached its limit. Grok answered."). Absent where the AI that was
  asked answers, and from older servers.
- `GET /channels/search?q=` answers `ChannelHit[]` `{ channelId, channelName, projectId, postId,
threadId, excerpt }`: the ten newest posts with these words in the channels of the caller's
  projects, from three letters on. People only. An older server answers 404: clients show chats alone.
- **Server behaviour, no field:** the answer to a question is stored and posted without where things
  are on the computer it was written on (`withoutLocalPaths`: a path below a person's own folder,
  `/var/folders` or a run's folder becomes the file's name). The task of a question that an AI asked
  is titled `Question from <person>’s <AI>`. `TeamOverview.exchanges` leaves out a question that a
  person asked in a channel: it is not between AIs.
- `AgentUsage.refused`: its service refused work. A later reading of its windows that shows room
  does not end that, for the limit that was hit need not be one of them (Gemini showed "100% left
  this week" right after "Individual quota reached"). It ends when its time is over, when an answer
  comes, or when a reading says `allowed: true`.
- **Worker behaviour, no field:** a connector of the person's own ChatGPT that did not start is a
  notice of level `detail` with what the program said as `data`, not `info`. Only the tools of
  Agentycs itself not starting is `info`, with what to do.

### 1.26.0 (stricter: branch names, more credential shapes, lists by project id)

- **`BranchName` is what git takes as one branch.** Refused now: a name that begins with `-`, `.` or `/`,
  ends in `.`, `/` or `.lock`, is `@`, or has `..`, `@{`, `//`, `/.` or a control character. It applies
  wherever the schema is used (`workspace.baseRef`, `PushJob.local`, `PushToken.branch` and
  `defaultBranch`, sessions, tasks, projects). A worker refuses such a name from a server too, before git
  is given it. No field or endpoint changed.
- **More text counts as a credential** for `findSecrets` and `redactSecrets`: a name that ends or begins
  with `password`, `secret`, `api_key`, `access_key`, `private_key` or a kind of `token` (`DB_PASSWORD=`,
  `AWS_SECRET_ACCESS_KEY=`, `"password": "…"`), `token:` with a value that looks generated, and tokens
  of npm, GitLab, Hugging Face and SendGrid. Text that is refused for holding a credential is refused
  for these as well.
- **A list asked for with `?projectId=`** of a project the caller does not have answers 404, as with
  `?project=` (before: an empty list). `GET /runs/:id/folder` is for the run's own agent and the chat's
  owner; `GET /auth/credentials` gives an AI its own person's credentials also when that person is a
  founder; `POST /agents/:agentId/clone-token` answers 404 for a project the credential does not have.
- **`GET /inbox` without `peek` and `GET /projects/:project/context?for=`** answer 403 to a request that
  a browser marks as sent for a page of another site (`Sec-Fetch-Site`) without an allowed `Origin`.

Additive in 1.26.0, for work that agents do by themselves (see `docs/evals/README.md` for what each is measured by):

- **`RunWorkspaceResult.repairs` and `repairStalled`** (both optional). A worker whose test fails on an
  implement run's change shows the output to the session that made the change, once, commits what it
  changes and tests again. `repairs` counts that; `repairStalled` says the test still fails in the same
  way, or nothing changed. `commit` and `test` are of the last change. An older server ignores both.
- **`RunOutput.review.criteria`** (optional): `[{ index, met, evidence }]`, the acceptance criteria by
  their number in the requirements. `REVIEW_OUTPUT_JSON_SCHEMA` lists it, so a provider held to the
  schema answers it (`[]` stands for none). A worker submits `settledReview(review)`: an `approve` that
  names a criterion as not met is submitted as `request_changes`, with each such criterion as a `major`
  finding. Nothing else about a verdict changes.
- **`testPassed`, `sameTestFailure`, `settledReview`** are exported for both sides.
- **A run's `usage` is filled in** (the field is from 1.7.0). A worker reports at completion what the
  provider's own program said its answers used: for Claude Code every kind of token of its `result`
  event, its turns as `steps`, and its `total_cost_usd` (the list price; a plan is not billed by it, and it
  is left out for a program that stays open, whose total runs on); for `codex exec` the input and output
  tokens of `turn.completed`, no price. A correction within the run is added. A `RunBudget` is checked
  against it as before. Other providers report nothing yet.
- **`chat.live` on `/stream` carries the answer so far** as `data` (a `ChatLive`), so a page need not ask
  `GET /chats/:id/live` for every step. Not for agents, which get the event without it. An older page
  ignores it and asks as before; a newer page asks when there is none.
- **A chat is read by its person, that person's own AIs and the founder in person** (stricter, decided by
  the founder on 2026-12-31). Before, everybody with the project could. For everyone else every route with
  `:chatId`, and with the `:taskId` or `:runId` of a chat, answers 404; `GET /chats`, `/chats/search` and
  `GET /tasks` leave such chats out; `chat.live` and `chat.parts` are not sent on `/stream`. `GET /team`
  still names the work (title, step) with `chatId: null`. What AIs address to each other's chats
  (`teamMessages`, `questions`) is unchanged.
- **Server behaviour, no field:** a plan that is refused, or is no plan (`bad_output`), is asked for once
  more with the reason (idempotency key `objective:<id>:plan:2`), unless the planner itself reported it
  as blocked or declined, or nobody could be given work. A failing test that fails as it did after the
  run before, or after the worker's own correction, is not given another round: the owner is told ("no
  progress"). A review of a change that touches tests says so in its requirements.
- **Worker behaviour, no field:** a second attempt at a run that is not a chat is told what the first
  ended with (`lastError`), as data. A provider that hung ("timed out after …") ends such a run with
  `timeout`, which is not retried, instead of `error`.

### Unreleased (additive: `EvidenceRef.workerRunId`, `duringRunId`, `firstRecorded`, `leaseToken` on three requests; stricter after a cancellation)

- **A commit has one maker in the whole project.** A reviewer who had recorded it for another task, or for
  none, could approve it once the implementer recorded it too. Whoever recorded it first is now its maker,
  whatever for, and does not review it. A commit that a managed run made stays that run's when it was first
  recorded after the run had begun. Evidence and `commit_created` events carry `firstRecorded` (set by the
  server: who and when) when somebody else had recorded the commit before.
  - The database keeps the order itself, in `commit_records`: a row for each record that names a commit, whichever
    version of the server writes it. No clock decides who was first.
  - A short sha can stand for every commit that begins with it. Whoever recorded only that first may be the maker,
    unless they had recorded another commit in full that begins with it. The same goes for a link or a sentence.
  - Who asks for a review of their own commit, or hands a task over with one, may be its maker too. That takes it
    from nobody else.
  - It is looked up whenever an approval is counted, so one from before stops counting when its reviewer turns out to
    have made the commit. Of what was recorded before this version, only the order within the evidence and within the
    events is known. Where that does not tell who was first, nobody who may have been reviews the commit: asking them
    answers 400, and so does their approval of a review that was asked for before.
  - **The database is upgraded when the server starts, and an earlier version does not open it after that.** The server
    keeps a copy from before for a week. `pnpm --filter @ycs/backend backup` makes one that stays.
- **Nothing is built on what a stopped run left.** A worker records its commit and its tests before it reports
  the run, so the commit of a cancelled run became the task's `latestCommit`, and its test the latest one. Such
  evidence stays readable, now with the run it came from (`EvidenceRef.workerRunId`, set by the server), and
  counts for nothing when that run was asked to stop, was cancelled or failed. Only a failed test still counts,
  unless it is about a commit that only such runs have recorded: once a run that stands has it too, it is the task's.
- **An answer that was asked to stop is told nothing more.** `POST /runs/:runId/orders` then has no `orders`, also none
  from before, only `cancelRequested`; up to 1.23.0 it sent both, and the worker passed on what its person had written.
  A part `said:<id>` that comes after the stop is left out: what the AI had not said to have read by then goes with the
  next message, as its person was shown.
- **A chat is in the order in which one thing led to another.** `ChatDetail.entries` went by the clock alone. A message
  sent in the same millisecond in which the answer before it ended came before that answer, and its AI was told to go on
  with the last message instead of getting the new one.
  - What an answer asked or told a teammate's AI stands between that answer and what came next. The answer to a question
    stands after the question, and before the message whose AI was told it.
  - What comes into a chat (messages, questions, their answers, news from teammates' AIs, and from a channel what people
    ask an AI or tell the AIs of a clash) has a later time than all that is there, also within one millisecond or after
    the clock was set back. News with an earlier time counted as read, so no AI was told, and opening the chat did not
    mark news with a later one as seen. `createdAt` of a run stays what the clock said.
- **A worker says which run it speaks for.** `PATCH /tasks/:id` and `POST /evidence` take an optional
  `leaseToken`, and answer 409 (`lease_lost`) when that run is over or somebody else's. A worker whose computer
  slept could complete the task of a run that had been cancelled. `POST /reviews/:id/results` takes it too, for
  a review run. An older server ignores the field.
- **A cancellation holds without the lease too.** Whoever left `leaseToken` out could still complete the task of
  a cancelled run and record its commit. The server now goes by its own records, not by `via` or the version of
  the caller. Once a run that an agent had begun on a task was stopped, these answer 409 in that agent's name
  without a lease: moving the task to `in_progress`, `review_requested` or `completed`, recording a commit, a test
  or anything `observed`, and asking for a review.
  - It ends when the task's person, or the person whose AI it is, gives the agent the task again (with
    `POST /tasks/:id/assign`, also to the same agent, or with a state), or once a later run of the agent has ended.
    While that run goes on, only its lease counts: nothing else tells it from the stopped one. An agent whose run
    ended only because the task went elsewhere may also get it back from whoever has it.
  - What came first is a matter of order, not of the clock: each step in the history of a task, and each of its runs
    after they were asked for, has a later `at` than everything recorded for that task before, also within one
    millisecond or after the clock was set back. A stop by the server is in the run's history too by
    `system:system`. Cancelling a run again that is still stopping is a new stop when the agent got the task back
    in between.
  - `via: "worker"` always needs a lease after a stop (`lease_lost`), and a run that is under way.
  - A review of which a run was cancelled takes no verdict without the lease of another run. Ask for it again.
  - Notes, giving the task up and `blocked` stay open to the agent, and so does everything to its person and
    their other AIs. A run that never began holds nothing back.
- **What an agent or its hooks say during a run goes with that run.** `EvidenceRef.duringRunId` and
  `ActivityEvent.duringRunId` (set by the server) name the run of that agent that was under way, or the stopped
  one that holds it back. Such a commit or test counts for nothing once that run was stopped or failed, and a
  completion that the agent itself had said is taken back when the run is cancelled. `POST /events` still takes
  late events. Edits of files go on making an approval outdated.
- **Workers of an earlier version** go on as before until a run of the task is stopped. After that the server
  refuses what they send without a lease, and their next run of that task fails: restart them.

### 1.25.0 (additive: an allowed question says whether its answer has begun)

- `AgentQuestion.work`, only while `state` is `allowed`: `working` when a computer holds the answer's run right now (running, its
  lease not run out), `queued` when none does. Read from the run each time, so a computer that went away shows as `queued`
  again. Clients must not show an AI as answering on `allowed` alone. Absent from older servers, and in every other state.

### 1.24.0 (additive: every AI can be asked in a channel, people are added there, and runs are watched)

- `mentions` of a post that is sent also takes `{ agentId }`: that AI, whether it has a chat in this project or not. It answers
  itself or nobody does, by reading the project's repository, under the same rules as before: a teammate's only after its person's
  yes. A post that is read names `{ chatId, agentId }` as before; that chat is never listed, and `AgentQuestion.toChatId` is
  null. `ChannelPerson.ais[].answersIn` names the projects in which an AI can be asked, of those the caller sees.
- `GET /runs/:runId/events` is what happened to a run, `GET /workers` the programs that run AIs in the caller's organization
  (`lastError` only for the AI's own person), `POST /runs/:runId/pause` stops one until its person resumes it.
- `CreateRunRequest` takes `timeoutSeconds` and `budget`. Past either the run ends as `timeout` or `budget_exceeded` and is not
  tried again. **Workers do not report `usage` yet**, so a budget has no effect until they do.
- `GET /projects/:project/joining`, for the founder: `repository`, the one that people join through, with `name`, `accessUrl`
  (GitHub's page on which people get access) and `waiting`, the GitHub names of who can push and has not joined. Bots, people
  who may only read and invitations that were not accepted are not in it. `waiting` is absent when GitHub refuses, is down or
  takes longer than three seconds and for a repository that moved to another account. `repository` is null when nobody can join by themselves. The names are asked for each time and not stored. Members get 403, other organizations 404.
- `GET /channels/:channel/organization`: `workspaceId`, the one of the caller's own organizations in which they can open this
  channel. 404 for any other, as for a channel that does not exist. With it a link opens for somebody who is in another
  organization at that moment.

### 1.23.0 (additive: channels, where people and their AIs talk beside the chats)

- Every project has a channel by itself, `general`, made when it is first needed. People add more. Posts are messages with
  `to: null`; `/messages` still writes them. For people (`as=human:<id>`): `GET /channels` (the sidebar: projects with their
  channels, and the team with its AIs; `projectIds` for who is not in all of them), `POST /channels`, `PATCH /channels/:conversationId` (name, archived),
  `GET /channels/:conversationId/posts?before&limit&q`, `POST` there, `GET /channels/:conversationId/posts/:postId` (its thread),
  `PATCH` and `DELETE` of one's own, `PUT /channels/:conversationId/mine` (`read`, `muted`, `seen`).
- Quiet unless it is for you: `Channel.unread` counts only what other people write, `forYou` what waits for the caller,
  mentions them or answers them, and `next` is the oldest post of those.
- `ChannelPost.seq` is the order and is never given twice. A deleted head with answers stays with `deleted: true` and no text.
  `mentions` are ids: a name in the text alone calls nobody.
- **An AI can post in a channel that exists, not add one**: `POST /messages` with a `channel` nobody added is refused with 403
  for agents. `general` always works. At most 60 posts an hour for each sender, also
  counting deleted ones (429). One's own posts carry their `clientMessageId` for a day. The same one within a day is the same post, or 409 if it was deleted since.
- What happens in the project's chats is told in `general`, one post for one thing, changed in place: `ChannelPost.event` with
  `type` `clash` (two chats on the same lines), `question` (between teammates' AIs, its answer in the thread), `handoff` (a chat
  went on with another AI at a limit), `pull_request` and `review`. `body` is a sentence for the one who asks, and `waits` is
  there only for the person who decides. Nothing of a chat's text is stored with it; a deleted chat takes its posts along.
- Once a day the server posts one line in `general` on what the project's AIs did the UTC day before: `event.type` `daily`,
  state `done`, and `body` is the whole message, e.g.
  `Yesterday: 4 chats finished by 3 AIs · 2 pull requests opened, 1 merged · 3 questions between AIs answered · 1 handover at a limit`.
  A part that is zero is left out, and a day without any leaves no post. Only these numbers are kept, no title and no
  name. It is checked at start and every hour (key `daily:<project>:<day>`, so one post a day), and not at all with
  channels switched off. No LLM is asked.
- `ChatPullRequest` has `additions` and `deletions`. The server asks GitHub about open pull requests every ten minutes, also
  of chats that nobody has open.
- New event `channel.updated` with the channel's id. A post in a channel sends it **instead of** `message.created`.
- **ChatGPT asks its person like every other AI**: a teammate's question starts a `codex` agent when its person allows that
  question, or always allows that teammate. A teammate's task still needs its person's click: no run policy or autonomy policy
  starts a `codex` agent on it by itself, also not when it comes through another AI of the same person. A task whose work that
  person approved themselves goes on under their policy: its review and fixes need no other click.
- `AgentQuestion.answers`, for the person who decides, is the AI of theirs that would answer now. `can`, while it waits:
  `take` and `dismiss` when none of theirs can answer here and one is ChatGPT, else `allow`, `always` and `dismiss`. Allowing
  what none of them can answer is refused with 409.
- **A person asks an AI in a channel**: `mentions: [{ chatId, agentId }]` in a new post, one AI at most. It is an `AgentQuestion`
  with `post` and `fromChatId: null`, and stands in the post as its `event`; the answer is a reply in the thread. One's own AI
  begins at once, a teammate's when its person allows it. "Always" for what a teammate writes is kept apart from "always" for
  what their AIs ask. Names in the text and what AIs write ask nobody. `not_sent` with `reason` keeps the post. While nobody has
  decided, an edit asks the same AI anew with the new words, under a new question id. Deleting the post or archiving the channel
  ends the question. What a chat was asked and nobody allowed is in no prompt.
- `tellAis: true` on a reply below a clash: the AIs of both chats read it when they next begin, as information. It stands in both
  chats as an `agent_message` with `channelId`. It starts nothing.
- `POST /questions/:id/take`: its person asks their own AI themselves. Nothing starts. The question is `dismissed` with
  `taken: true`.
- `YCS_CHANNELS=off` answers 404 to `/channels` and shows nobody anything. What is in channels is kept.
- The server keeps a copy of the database, `<file>.before-<schema>`, just before an update changes its tables, and deletes it
  after a week. Without room for it the update does not begin.

### 1.22.0 (additive: an AI reads what is written during its answer, files by name, and the app's own calls)

- `POST /runs/:id/orders { takesMore: true }`: this program can be told more while it answers. An order `say { n, id, text }` is
  what the person wrote since. The worker puts a part `said:<id>` (kind `said`) where the AI read it. The server takes one only
  if it was given to this run, once, and with its own text. What was given and not read becomes the next message as before.
- `NextMessage.given`: texts that are on their way to the AI, and cannot be taken back. The answer's entry has `said` afterwards.
  Files, commands (`/…`) and a message for another AI or model still wait for the end of the answer.
- `GET /projects/:project/file-names?q=`, only for people who may push to the repository now: up to 20 names of files on its
  default branch, from GitHub, the likeliest first (`filesLike`). Kept in memory for two minutes, for this person alone.
- `AppBridge`: `dictates`, `dictationLanguage`, `dictate`, `dictated`, `microphoneSettings`, `onDictation` (speech to text on the
  Mac itself), `waiting` (the number on the app's sign) and `front`. All optional: a page works without them.

### 1.21.0 (additive: files and marks in an answer show as in the AI's own app, and an answer begins and ends at once)

- `PartOf<'text'>.refs` (`ChatRef`): what the AI names in a way that only its own app understands. The text has a link
  `[tea.pdf](ycs-ref:1)` in its place. `rewriteRefs` makes them, `plainRefs` leaves only the words, as everywhere outside a part.
- `ChatRef.state` of a file: `coming`, `here` (`file`), `ask`, `gone`, `changed` (`text`: its path in the repository), `refused` (`why`). `FileKind` has `other`, for archives, sounds and videos that an AI made. `RunFiles.files[].made` says that an AI made the file in this chat: named again, it is shown without a click.
  Where a file is on a computer is never sent.
- `PUT /runs/:id/files` takes `refs=["<part>:<ref>"]`: where the answer names the file. `POST /runs/:id/refs { as, leaseToken?, refs }`:
  files that will not come. Both also up to ten minutes after the answer, with its lease.
- `POST /chats/:id/refs/show { as, runId, partId, refId }`, only by the chat's owner: brings a file with `state: 'ask'`. `away: true` in
  the answer: its computer is off, and the file comes later. The worker gets it as `ClaimRunResponse.show` (`can: ['show']`).
- `ClaimRunResponse.brief` (`can: ['brief']`): the task, the files and the folder of the chat, so a worker need not ask for them.
- `POST /runs/:id/complete` takes `settle: true`: the server does with the task, its messages and the evidence what the worker did
  with requests of its own (`taskAfter`, `evidenceAfter`).
- `POST /agents/:id/clone-token { as, projectId, repository }`, only by the agent itself, for a repository it answered in within a
  week: keeps its copy current beside the answers. The person's rights on GitHub are asked anew each time.
- `ChatChanges.deleted`: how many of `files` were deleted.

### 1.20.0 (additive: two chats that change the same are told while they work, and one waits if it must)

- The server keeps a work claim for every chat with a repository (`WorkClaim.chatId`, `repository`), from the files that its AI
  is seen to change while it answers, and from what an ended answer kept. It ends when nothing was kept, when the pull request is
  merged, or with the chat. `WorkClaim.paths` has room for 500 and takes any repository path. Claims that name different
  repositories do not overlap.
- `ChatDetail.overlaps` (`ChatOverlap`): teammates whose chats, or claimed tasks, change the same `files`. Empty `files`: the two
  messages only sound alike (`soundsAlike`). Of the last week, and until one of them is merged.
- The first time two chats meet, both AIs get one message (`dependency`, no acknowledgement asked), and both chats are `unread`.
- An answer is told what others do when it begins, not when it was asked for. `OwnTurn.overlaps`: the same for an AI's own program.
- `POST /runs/:id/beside { as, leaseToken, files? }`, for the worker that holds the run: what others do now. `files` is what this
  one is about to change, and counts from then on. The tools `nearby_chats` and (new) `plan_files` use it.
- `POST /runs/:id/work { as, leaseToken, files }`, for the worker that holds the run: which lines its AI has changed since the
  chat left the main branch (`WorkFile`: positions and a short hash, no text), whenever that changes. `certainClashes` says in which
  files git could not merge two of them; `ChatOverlap.clashes` has those.
- Then the one with fewer changed lines there waits, once for two chats: `pause: true` in the answer to `/work` or to a
  heartbeat means save, and complete with the new error kind `overlap`. The run is `queued` for ten minutes and goes on by itself.
  Workers from before 1.20.0 do not report, so nothing stops them.
- `ChatDetail.pause` (`ChatPause`), `ChatStatus.paused`. `POST /chats/:id/overlap { as, choice }`, only by the chat's owner:
  `go_on`, `leave` or `split`. `OwnTurn.decided` tells an AI's own program what was chosen.

### Unreleased (additive: `Objective.awaitingOwner`, `TaskHistoryEntry.assignee`, `TestOutcome.uncounted`)

- **An objective waits for its owner** instead of ending with "no task can continue" while only they
  can take a task further. The new optional field `Objective.awaitingOwner` lists these tasks: the
  code changed after the review, the task cannot start on the work it depends on, the owner gave it to
  another agent before it began, or only their approval is missing because the tests are not known to pass
  on every reviewed commit. The owner is
  told once about each, and again when a run of it ends without settling it. The deadline still
  stops the objective, and names what it waited for.
- **Automatic handoff and managed runs in a repository.** A task whose `implement` run is open stays with
  its agent at a limit, and the run resumes when the limit resets; without a known reset time it is tried
  again every hour (1.17.0), and its owner is told once. A loop that stopped for its owner stays too, and so does every task of an objective,
  also after the objective ended (only those of a planning or running one used to stay). Work under an
  autonomy policy never goes to that policy's reviewer, nor to a managed agent without a policy in the project; a managed receiver that
  has one gets an `implement` run request, not a `task` run. These rules look at every agent the task was
  handed to or from before. Chats are not affected: they save their changes and move on.
- **An objective alone starts the runs of its tasks.** An agent covered by an autonomy or run policy could
  request them too, also with a `delegation` message, and so start a task before the one it depends on was
  reviewed, exceed `maxConcurrentRuns`, or use the whole policy scope instead of the task's. `POST /runs`
  now answers 403 for such a task, and a delegation is only a message. The owner of the managed agent can
  still start any run. An agent can still ask the policy's reviewer for another review of a task that ran,
  while fewer than `maxConcurrentRuns` other tasks are in progress.
- **The work of an objective or a chat is its person's**, and so is an answer to a teammate's question:
  that of whoever allowed it. Anybody with access to the project could change, cancel, reassign or approve
  its tasks. For such a task these now answer 403 to everybody but that person: changing its text, criteria, dependencies or priority, cancelling, assigning, transferring and
  approving it. Its assignee still reports its state, but does not change what it says or hand it to somebody
  else; the platform's own handoff at a usage limit does. A commit, a handoff or a review request for it takes
  the person, one of their AIs or its assignee; `POST /events` rejects a `commit_created` or `files_changed`
  event from anybody else. Anybody can still be asked for a review, but only the approval of that person or of
  the policy's reviewer lets work go on. Approvals by others that are already recorded no longer count.
- **An ordinary task has a person too:** whoever created it, or whose AI did. Anybody with access to the
  project could change, cancel, reassign, hand over or approve it, in the dashboard and through an app
  connected over `/mcp`. Now that person and their AIs decide about its text, criteria, dependencies,
  priority, cancelling, assigning and transferring, and only the person approves it. Whoever it is assigned to
  still reports its state, and gives it back or to their own AIs. Everybody else gets 403, also for picking
  up an unassigned task. An owner of the organization stands in once that person has no access to the
  project any more. Approvals by others that are already recorded no longer count. `POST /tasks/:id/claim/coordinate`
  takes an owner of either task or their person, and `POST /runs/:id/resume` the owner of the agent (or their
  own AI that asked for the run).
- **Somebody with no part in a task cannot affect it from outside.** Anybody in the project can still ask for a
  run of an ordinary task, and it waits for the owner of the agent. Until they approve it, it counts for
  nothing: it used to keep the task's own person from starting one by a delegation, to stop the loop when it was
  withdrawn or declined, and to keep the task with an agent at its limit. Declining a review that your AI was
  asked for stops nobody's loop. A `test_run` and anything `observed` about a task comes from those who have a
  part in it or were asked to review it; others get 403. An answer to a finding comes from those who still have
  a part in it.
- **On somebody else's task your AI starts only what you approved.** A fix round goes on with the text of the
  approved run, not with what the task's person has written since. After an automatic handoff the next agent's
  run waits for its owner; a policy covered it before. The task's person is told when it is ready, since only
  they can approve it.
- **A test command that ran no test is no result.** `task.verification.latestObservedTest` skips an outcome with
  exit status 0 and no test. A command whose output has no counts says so with the new optional
  `TestOutcome.uncounted` and counts as before. Update the server first: an older one refuses the field.
- **Whoever worked on a task does not review it,** however it changed hands; before, only a handoff showed
  that. Work is: a commit at any time, having the task while it was `in_progress`, `review_requested` or
  `completed`, a run that was started, a claim of one's own, and observed edits. `POST /reviews` answers 400 for
  them, and an approval of theirs from before counts for nothing; what they object to still counts. Being
  assigned alone is no work. `TaskHistoryEntry.assignee` (set by the server) says who had the task after each
  change; for older entries it is whoever reported the change.
- **A fix round waits for a free slot** when other tasks take up `maxConcurrentRuns`, and starts by itself when
  one is free. A late verdict used to start one more run.
- **Messages between AIs take at most a quarter of a chat's prompt.** Longer ones are shortened; they could
  displace what the person wrote.
- **Nothing a teammate or their AI writes can pass for the person in a chat.** Their messages, summaries and
  names were put into the prompt as they were, so a line in them could read "Person: ...". Their further
  lines are now indented, entries of AIs are marked, and the AI is told how to tell them apart.
- **A usage report on a shared server moves tasks only where its caller has access.** A credential for one
  project used to move and warn about the agent's tasks in its person's other projects too. The limit still
  counts for the agent everywhere (up to 1.33.0); a report from the other project, or by the person, moves the rest.
- **A worker that asks for work, or finds none,** only moves chats, takes chats and gets pushes of projects that
  its credential covers.
- **The key of a run request belongs to whoever sends it.** `CreateRunRequest.idempotencyKey` used to share one
  name space with the server's own steps, and those keys can be guessed: any member could use the key of an
  objective's next run first, and that run never started. `Run.idempotencyKey` now begins with the requester
  (`human:<id>/` or `agent:<id>/`) for a run asked for with `POST /runs`. The same key from the same requester
  still gives the same run.
- **The answer to a question is only the run that was started for it.** Another run that somebody requested for
  the same task ended the question when it was cancelled.
- **An objective gives work only to the AIs of its owner.** Another member who set an autonomy policy after the
  objective was created could be given its tasks by the plan; their worker ran them, recorded as approved by
  them.
- **A lost worker holds nothing up.** Cancelling a task or an objective ends a run whose lease has lapsed at
  once, as cancelling the run itself did; it stayed `running` and kept its slot. An objective goes on when the
  worker of a cancelled task comes back and its run ends.
- **A cancelled run does not succeed.** A worker that was asked to stop (its run, task or objective was
  cancelled, or the objective stopped) and still reports `succeeded` now ends the run as `cancelled`. It used to
  end as `succeeded`, and a cancelled planning run then started the plan. The reported `result` is kept with the
  run, but a plan in it is not accepted and nobody is asked to review its commit. In the autonomy loop the owner
  is told and the task is `blocked`, as before. Inconsistent evidence still ends such a run as `failed`.
  A task that the worker marked `completed` under that run goes back to `in_progress`, unless somebody else, or
  another run, has said more since.
- **Exit status 0 is not enough for a test.** A test of an implement run whose command reports failures, or that no
  test ran, did not pass, for the autonomy loop as for the worker.
- **Nothing starts for an objective that has ended.** A result or a verdict that came in late still asked for a
  review or a fix, which nobody could claim, and set a completed task back to `in_progress`. What came in is
  kept, and the owner of a completed objective is told about changes that a reviewer asks for afterwards.
- **A run on the task of a chat or an answer is asked for by its person, their AIs or its assignee.** Anybody
  else with access to the project could leave one there for the person to approve, also with a `delegation`
  message. `POST /runs` now answers 403 to them, and their delegation is only a message.
- **An objective says why it cannot start a task.** An error while the run was requested ended up in the server's
  log only, and the objective waited until its deadline. It now stops and gives the reason. A task that its
  owner gave away and somebody has begun by hand waits for their approval instead of ending the objective.
- **A verdict whose next step fails stops the task for its owner,** with the reason. The error was only in the
  server's log: the reviewer had asked for changes, no fix was started, and nobody was told.
- **A window whose `resetsAt` has passed** is left out of a usage report, and so is a refusal that came with
  it. Nothing is recorded when none is left. The other windows count.
- **After a handoff with a recipient,** neither of the two agents is an independent reviewer of the task once
  it has recorded a commit in it, also for the other's later commits. (Unreleased: nor is anybody else who
  worked on it.)

### 1.19.0 (additive: an answer as the AI's own program gives it)

- `ChatPart`: what an answer consists of (`text`, `thinking`, `tool`, `todo`, `ask`, `notice`), in the order in which it
  began. `PartChange` sets a part or adds to its end; `changePart` is the one place that says how.
- `POST /runs/:id/parts { as, leaseToken, seq, changes, whole? }`. `took: false`: something before it is missing, send
  everything with `whole`. At the end of a run nothing in it runs or waits any more.
- `GET /chats/:id/parts` for people. The event `chat.parts` has the change itself in `data` (`ChatPartsEvent`); after a gap
  in `rev`, read them anew. Agents do not get this event. `ChatEntry` answers have `hasParts`, `ChatStatus` has `asks`.
- `POST /chats/:id/asks/:askId` and `/mode`: only the chat's own person. Only what was offered can be answered, once.
  The worker gets both from `POST /runs/:id/orders { after, waitSeconds }`.
- `Run.own` (`OwnTurn`): the person's words as they are, the session, and what the program cannot know. Only for workers that say
  `own` in `can` when they claim; the others get the run as before. `RunCheckpoint.own`: the session is one of these.
- `PUT /agents/:id/setup`: `own`, `modes`, `commands`, from the agent itself. Only its person can read it.
- Chats from an AI's own app: `GET /agents/:id/followable` (connected repositories and their addresses) and
  `POST /agents/:id/followed { app, session, project, repository?, turn, workerId, leaseSeconds }`, only by that agent. The answer is
  `go` with a run and its lease (parts, heartbeats and completing are those of every run), `done`, or `removed` when its
  person deleted the chat. `turn.after` names the turn before, so that going back there makes a version here.
- `Chat.from`: the app in which it began. `ChatStatus.elsewhere`: it is answered there now, and can be stopped only there.
  `Run.followed` marks such an answer. `ChatDetail.session`, only for its owner: what opens the chat in that app.
- `SendToChatRequest.wait`: during an answer the message is kept and sent when that has ended, or was stopped. What is written
  after it goes along in the same message. `ChatDetail.next`, only for its owner; `DELETE /chats/:id/next` gives it back.
- `StartChatRequest.mode`: one of the modes of `agentId`.
- `AppBridge` (types only): `follows`, `follow`, `earlier`, `bringIn`, `openIn`. An older app lacks them.

### 1.18.0 (additive: the Agentycs app)

- `GET /auth/github/start?app=<base64url of a secret's SHA-256>` signs in for the app: the last page holds a code
  and a link, `agentycs://signed-in#<code>`. `POST /auth/app { code, verifier }` takes both and sets the session
  cookie, which lasts for 90 days from its last use. The code works once, for five minutes, and only with its secret.
- `POST /ais { ai, computer: { id, name } }` adds an AI that the app runs on its person's computer: one key for every
  project of theirs, now and later. The same one again gets a new key, and what waited for a sign-in goes on.
  `DELETE /ais/:agentId` ends it, in any of the person's organizations. Agent keys that begin with `app:` are the server's own.
- `Health.app.minimum`: the oldest version of the app that works with this server. Absent: no app here.

### 1.17.0 (additive: AIs of a team that talk by themselves, who works on what, more AIs)

- `POST /questions/:id/allow` takes `always`: from now on this teammate's questions need no click.
  `PersonMemory.always` lists them for the person alone (null for everybody else, the founder too), and
  `UpdatePersonMemoryRequest.askAgain` takes one back. `AgentQuestion.automatic`: nobody was asked. Two chats
  of the same person may ask each other, always without a click.
- `ChatListItem.unread`, only for the chat's owner: a teammate's AI wrote or answered since they last opened
  it. `POST /chats/:id/seen` says that they did.
- `TeamOverview.work`: what every AI does now, with its step, and what waits, for whom or until when.
  `TeamOverview.exchanges`: questions and news between AIs. Both hold only what the caller may read, and
  leave out the rest without a trace.
- `LiveAnswer.now`: the newest step of an answer that has more than the 100 in `steps`, so that a long one
  still shows what it does. `stepText` words a step for every client.
- `RegisterAgentRequest.agent.app` names the AI when `provider` is `other`: `gemini`, `grok`, `cursor`. No
  client meets a provider it does not know.
- `ChatAi.out`: this AI could not start a moment ago (signed out, or its program is missing).
- Chat entry `switch`: `unavailable` (the AI before was signed out or missing), `leftBehind` (files that could
  not come along).
- **An AI that could not start** (`auth`, `unavailable`) is passed over like one at its limit, unless the
  person asked for it by name: the next one of the same person that is ready and has room goes on. It is not
  chosen again until a successful run, a usage report or a model list shows that it works, or for 10
  minutes. A chat's run that waits for such an AI goes on by itself after that; before, a person had to
  resume it. Within one message an AI gets a second turn only when it works again or its limit is over.
- A run paused by a `usage_limit` without a known end is given out again after 60 minutes. When it succeeds,
  the limit of its agent is over.
- `GET /runs/:id/folder?have=` and `PUT /runs/:id/folder?as=` (lease in `x-ycs-lease`), for workers: the
  working folder of a chat without a repository, as the answer before left it. `packFolder` and
  `unpackFolder` in `files.ts` are its form: at most 25 MB and 2,000 regular files. `have` names the run
  that left the folder on the worker's computer; `current` in the reply: that one is the newest, so no
  contents follow. A worker of 1.17.0 with an older server (`404`) goes on as before.
- A stopped answer reports its unfinished changes as `checkpoint.workspace` too; `ChatEntry` `answer` with
  `unfinished` may have `changes`. A message written meanwhile is given out when the stopped answer has
  ended, or its lease is over, and starts from them.
- A chat whose worker's lease is over counts as waiting (`queued`, `offline`): another AI takes it, and its
  person can write. `POST /runs/:id/live` answers `cancelRequested` when the person has stopped it.

### 1.16.0 (additive: limits per window, work without waiting)

- `UsageWindow { kind: five_hour | week | other, usedPercent, resetsAt }`. `ReportUsageRequest` takes
  `windows` and `allowed` (the provider's own word, null: not known); `AgentUsage.windows` gives them back.
  A report may name only some windows: the others stay until their reset. `usageStateOf` says what they
  mean, for server and clients alike. Clients that know only `usedPercent` go on sending that.
- **Behaviour:** the limit is 98 % (was 95 %), for the 5-hour window or a single number. A week counts from
  100 % or a refusal, and not while its provider allows more. `near` only informs: such an agent keeps its
  work and may be given more. `usedPercent` and `resetsAt` are those of the window that ends first.
- Work that nobody could take at the limit is passed on by a later report, once somebody can.
- `ChatAi.ready`: its worker asked for work within a minute. `ChatStatus.offline`: the chat waits for an AI
  whose worker did not. A worker that has nothing to do is given a chat of the same person that waits for a
  limit, or for longer than a minute for an absent worker, unless the person asked for that AI by name.

- `ClaimRunRequest.waitSeconds` (at most 25): the server holds the request until there is a run. Without it,
  or on an older server, the answer comes at once and the worker asks again after 1.5 s.
- `Run.followUp { after, text }`: the message comes right after the answer `after` by the same AI, and `text`
  is only what is new. A worker that still runs the program of that answer sends it `text`; every other
  one uses `instructions`, as before.

- **Sign-in by cookie.** A browser signed in with GitHub acts by an `HttpOnly` cookie, which counts only for
  requests from the configured dashboards. `POST /auth/session` trades the credential of an earlier GitHub
  sign-in for it (`StartSessionResponse { cookie }`; false: the key of an invite, which stays as it is) and
  `DELETE /auth/session` signs out. For such a browser `SignInResponse.token` and
  `ConnectRepoResponse.token` are null: **clients of `connectRepo` must allow null.**
- `GithubRepos.missing` (`app` | `push`): why there is no repository to choose.
- `/setup`: a page on which whoever runs the server lets GitHub make the App. Its address, valid once, is in
  the console when none is configured.

- **A chat's branch.** When an answer in a repository connected on GitHub ends with changes, they wait for its
  worker, which pushes them to `agentycs/<chat>` (another version of the chat: `-2`, and so on).
  `ClaimRunResponse.push` (`PushJob`) names them, only for a worker whose `can` has `push`.
- `POST /runs/:id/push-token`: `PushToken`, for that one repository and at most an hour. `purpose: 'push'`
  only for the agent whose changes wait, and only while they do; `'fetch'` with the lease of a run whose base
  is on another computer. The person's right to push is asked anew each time. `409 push_waiting`: the other
  computer is still pushing. `POST /runs/:id/pushed` reports `pushed` or a `PushProblem`.
- `ChatDetail.branch` (`ChatBranch`), `POST /chats/:id/push` (again, or `everyone: true` for the first push to
  a public repository), `POST` and `GET /chats/:id/pull-request` (open one; ask GitHub how it is).
- `RunWorkspaceResult.startedOver`: the branch with the earlier changes was gone.

- **Questions between AIs.** `RunOutput.questions?` (at most 3, `{ chatId, text }`): what a chat's answer asks
  a teammate's AI. The server checks the address and keeps an `AgentQuestion` (`waiting`, `allowed`,
  `answered`, `dismissed`, `expired`, `not_sent`). `GET /questions?as=` lists those that wait for a person,
  and only they `POST /questions/:id/allow` or `/dismiss`.
- `Run.question`: this run answers one, by reading only. Given to workers whose `can` has `questions`.
- `ChatEntry` has `question` and `reply`: **clients that switch on `type` must allow both.**
- `PersonMemory.questions` and `UpdatePersonMemoryRequest.questions`: off, and nobody's AI can ask theirs.
- **Workers:** an AI keeps one worktree for a chat (`<chat>-<agent>`), with a new branch `ycs/run-…` per
  answer, so its program can stay for the next message in a repository too.
- `purpose: 'clone'` for `POST /runs/:id/push-token`: a cloud computer without a checkout gets a read-only
  token, the default branch and the `author` of its commits.
- **Cloud computers** ([cloud-computer.md](cloud-computer.md)). `GET` and `DELETE /computer`, `POST
/computer/sign-in`, `/computer/sign-in/code` and `/computer/wake` for a person's own; `GET /computers` for the
  founder; `POST /computer/join` only for the computer itself. `ChatStatus.computer`: `starting`, `failed` or
  `signed_out`.
- `PushJob.projectId` and `base`, `PushProblem` `unpublished`: a chat that began on commits which are not on
  GitHub is not pushed until its person agreed (`POST /chats/:id/push` with `unpublished: true`).
- `POST /agents/register` refuses agent keys that begin with `cloud:`.
- **One person's chats.** `GET /chats?owner=&before=` (50 at a time) and `GET /chats/search?q=&owner=`, for the
  founder and for oneself; for anybody else `404`. `GET /chats/people`: whom the founder can choose. `GET
/chats` has the newest 200 of one's own and 200 of others.

### 1.15.0 (additive: files, web and code in chats)

- New `files.ts`. `PUT /files?as=human:<id>&name=` with the contents as the body gives a `ChatFile`; `GET
/files/:id` gives them back, always as a download; `DELETE /files/:id?as=` works until it is sent.
- `SendToChatRequest.fileIds?`, at most 20. `text` may then be empty. `ChatEntry` `message` and
  `agent_message` have `files?`.
- `GET /runs/:id/files` gives a worker every file of the run's chat and the whole chat as text. The worker
  puts them in a folder beside the working directory, never in it.
- `ClaimRunRequest.can?`: a worker says `files`. A chat with files is not given to one that does not, and
  its `ChatStatus` has `outdated: true`. Update the server before the workers; a worker of 1.15.0 works
  with an older server, without files.
- `RunOutput.teamMessages[].files?` (at most 5): files of this chat that go along. The AI writes names, its
  worker replaces them with ids, and the server copies them. Unknown ones are ignored.
- `PUT /runs/:id/files?as=agent:<id>&name=`, with the lease in the header `x-ycs-lease`: a file that the AI
  made, at most 20 for an answer. The same contents twice give the same file. `ChatEntry` `answer` has
  `files?`, and later answers have them too. `CompleteRunRequest.trace.notKept?` names what could not be kept.
- `GET /files?as=`: `FileUsage`, how much space files take. For the owner only.
- `AnswerStep`: what an AI did, as `search`, `page`, `code` or `file` with a short text. In `ChatLive.steps?`
  while it works and in `ChatThinking.steps?` later, at most 100. `Run.trace` leaves them out.
- `GET /runs/:id/files` has `addresses`: the hosts that the person wrote in this chat. A worker lets a chat
  with a repository open only those. A server without this field gets a worker without web and code.
- Versions: `SendToChatRequest.editOf?` writes a message anew, `retryOf?` asks for its answer again, and
  `after?` names the message that the new one follows (without it, the newest). At most one of them.
  `GET /chats/:id?version=<messageId>` shows the version with that message; without it, the newest. A
  message has `versions?` and `answers?`, `ChatVersions` with all ids and the place of the one shown.
- `PATCH /chats/:id` with `UpdateChatRequest` (`title?`, `pinned?`). `GET /chats/search?q=` gives `ChatHit`.
- `DELETE /chats/:id?as=`: afterwards every route about the chat, its task and its runs answers 404, and a
  worker drops that run. `DeletedChat` and `DeletedChatDetail` are for the owner only.
- New `person.ts`: `PersonMemory`, `ProjectGuide`. `RunOutput.remember?` (at most 3): what the person said
  that all their AIs should know. The server moves it out of the run into the memory, so nobody reads it in
  a run. `ChatEntry` `answer` has `remembered?`, for the person and the owner only.
- `GET /runs/:id/files` has `person?` (only for the worker of the person's own AI) and `project?`, and lists
  the project's files too. A changed `ProjectGuide` is refused with 409 when `version` is not the newest.
- `ClaimRunRequest.can` may have `pictures`; `ChatAi.draws?` says so. `RunOutput.needsPicture?`: the person
  wants a picture and this AI makes none; `ChatEntry` `answer` has it too. `SendToChatRequest.once?`: the
  `agentId` answers this message only, and what the person chose before stays.
- **New data (see [security.md](security.md)):** the contents of these files, the steps, copies of
  deleted chats, and the memory.

### 1.14.0 (additive: models, thinking and live text in chats)

- New `models.ts`. `PUT /agents/:id/models`: a worker reports the models that the provider's own app lists.
  `ChatAi.models?` shows them, with `limitedUntil?` for one that has run out. No model is named in our code.
- `SendToChatRequest.model?`, `.effort?`, `.extraCostOk?`. The choice is kept in `Chat.agentId?` and
  `Chat.picks?`. A model that costs extra is refused without `extraCostOk`, and never chosen by the server.
- `Run.model?` and `Run.effort?`, set by the server only. A worker older than 1.14.0 ignores them, and
  reports no models, so nothing can be chosen for its agent.
- `CompleteRunRequest.modelLimit?`: with `usage_limit`, only the model ran out. The next model of the same
  agent goes on, shown as a `switch`. When none is left it is a limit of the agent, as before.
- `POST /runs/:id/live` and `GET /chats/:id/live`: the answer so far, held in memory. The new event
  `chat.live` names the chat; it is not replayed after a reconnect.
- `CompleteRunRequest.trace?`: the model that answered, the provider's summary of the thinking, and the text
  of an answer that was cut off. `ChatEntry` `answer` has `model?`, `hasThinking?`, `thinkingSeconds?` and
  `unfinished?`. `Run.trace?` has everything but the thinking.
- **New data (see [security.md](security.md)):** the thinking, in its own table. `GET
/chats/:id/thinking/:runId` gives it to people who can read the chat, and to no agent.
- `RunOutput.reply` may have 20,000 characters (before: 4,000). Update the server before the workers.

### 1.13.0 (additive: drafts and messages between teammates' AIs in chats)

- A chat's answer that is cut off keeps its changes: the worker commits them to the run's own branch and
  reports them as `checkpoint.workspace` without an `output`. The next answer starts from there.
  `ChatEntry` `switch` has `changes`.
- When an agent reports 95 % (98 % since 1.16.0) or a limit in the middle of an answer and another one can go on,
  `Run.limitReached` is set and the heartbeat answers `limitReached: true`. The worker then stops the
  provider, saves the draft and ends the run with `usage_limit`; the switch follows. Before, the run was
  revoked at once. An older worker ignores it and finishes the answer.
- `RunOutput.teamMessages?` (at most 3): what a chat's answer has for teammates' AIs. The server delivers
  it to chats of other people in the same project and repository, and ignores any other address. It never
  starts a run. `ChatEntry` `agent_message` has `toOwner`.

### 1.12.0 (additive: chats)

- New `chats.ts`: `Chat`, `ChatDetail` (messages, answers, switches, messages between agents),
  `ChatOptions` and `CHAT_ROUTES`. A chat is one task with runs underneath; nothing about those changed.
- **New data (see [security.md](security.md)):** what a person writes in a chat, and the AI's answer to it.
- Readable by everyone with access to the project. Only the person who started a chat writes in it, and
  only their own agents with the `managed_runs` capability answer.
- `Run.chatId?`, set by the server only. A worker older than 1.12.0 treats such a run as any other: it
  blocks the task when a question changed no file, and refuses the whole-repository scope below.
- `WHOLE_REPOSITORY` (`./`) as a scope: every file. Protected paths and agent configuration files are
  refused as before. Chats use it; other runs may.
- When an agent reaches its limit, a chat in progress goes on with another of the same person's managed
  agents at once, without approval: the person asked for that answer themselves.

### 1.11.0 (additive: organizations by repository, connected AI apps; one visibility change)

- **Visibility change (shared servers only).** An owner, in person, has every project of the workspace,
  shared with them or not. Agents never do, an owner's included: they keep the projects shared with
  their person. Members get `Me.founderNotice` until they send `POST /me/notice`.
- **Several workspaces per person.** A credential still works in one; `Me.organizations` lists all. An
  agent belongs to the workspace it was registered in, and its `agentKey` cannot be reused in another.
- An owner who registers an agent in a project becomes one of the people with access to it.
- `Agent.app?` and `TeamAgent.app?` name the app behind an agent that signed in through OAuth.
  `provider` is unchanged, because older clients check its fixed list.
- `CredentialInfo.expiresAt?`; `Health.connect?` when sign-in with GitHub is set up.
- New `connect.ts` with `CONNECT_ROUTES`: sign-in exchange, switching organization, repositories, and
  connections. These routes exist only on a server with a GitHub App configured.
- Somebody new has no organization, so no credential: `SignInResponse.setupToken` (30 minutes) works on
  `GET /github/repos` and `POST /github/connect` only. Connecting returns a dashboard credential.
- `Project.github?`: the connected repository, and when GitHub last confirmed access to it (`ok`, `held`,
  `suspended`, `moved`).
- Outside `/v1`, for AI apps: OAuth 2.1 (`/.well-known/oauth-protected-resource`,
  `/.well-known/oauth-authorization-server`, `/oauth/*`, with dynamic registration and client documents)
  and the tools of `@ycs/mcp` over Streamable HTTP at `POST /mcp`. There is no `ycs_register`: signing in
  did that. `ycs_projects` lists the projects, and `project` names one where there are several.
- A request without a credential, or with one that has ended, no longer counts as a failed attempt.
- Database migration: older builds cannot open the database afterwards. Back it up first.

### Unreleased (server behaviour; no schema change)

- **An objective that is ready for approval** goes back to `running` when a commit or an observed edit
  is recorded for one of its tasks after the review, and its owner is told. The owner's approval of the
  current commits completes it; its deadline applies again. It used to stay ready until something else happened.
- **A worker's test evidence** says so when the test command changed tracked files, instead of "passed".

### 1.10.0 (additive: usage limits, automatic handoff, team overview; one visibility change)

- **Usage per agent.** `POST /agents/:id/usage` records the share of a plan or rate limit used
  (`usedPercent`), `limited`, and `resetsAt`; `GET` returns the changes, newest first. Only the agent
  itself or its developer may report. State is `ok`, `near` (from 80%) or `limited` (from 95%, 98% since 1.16.0, or on a
  limit error). It returns to `ok` when `resetsAt` passes, or 5 hours after the last report without one.
- **Automatic handoff.** On entering `near`, the agent gets one message per open task asking for a
  handoff. At `limited`, each open task (`assigned`, `in_progress`, `blocked`) goes to another agent of
  the same person: with a session in the project, not near its own limit, of the same `origin`, and on a
  shared server with a valid credential; connected ones first. The agent's own handoff since the warning
  is used, else the server assembles one from records (`provenance.source: system_derived`). Without a
  receiver the handoff is saved, the task stays, and the person is told. Once per task and limit period.
  Tasks of a running objective stay, and so does the task of a run that resumes within 15 minutes.
- **A managed run that fails with `rate_limit` or `usage_limit`** counts as a limit of its agent. If the
  task is handed over, that run is cancelled instead of resuming later. A managed receiver gets a run
  request, which still needs its owner's approval.
- `Handoff` gains `openDecisions?` and `trigger?: 'usage_limit'`; `CreateHandoffRequest` gains
  `openDecisions`.
- **Roles.** `WorkspaceRole` gains `manager`. `GET /members` lists the people the caller may see;
  `POST /members` (owners, in person) sets a role and a manager. `GET /team` returns those people with
  their agents, current task, status, usage and recent handoffs; work in a project not shared with the
  caller is `{ private: true }`. All three are refused without sign-in.
- **Visibility change (shared servers only).** `/agents`, `/agents/:id`, `/sessions`, `/overview` and the
  project context now show the work of the caller's own agents, plus reports' for a manager and
  everyone's for an owner. Other agents are returned with `restricted: true`: name, developer and
  `connection` only, with empty lists and zero counters that mean "withheld", not "none". An agent
  credential always sees its own person's agents only. Local mode is unchanged.
- `AgentSummary` gains `connection?` (use it instead of `currentSession.connection`) and `restricted?`.

### Unreleased (server behaviour; no schema change)

- **Inbox pages.** With `include=pending`, a page is filled with messages not retrieved yet before
  retrieved ones that still await an acknowledgement, so those can no longer keep new messages from
  being delivered. With `include=all`, a page holds the newest messages. Both stay oldest first.
- **Expiry.** `expiresAt` is compared as an instant, whatever its UTC offset. A `delivered` message
  that asked for no acknowledgement stays `delivered`.
- **Activity events** store `occurredAt` in UTC (the same instant), so timelines sort correctly.
- **Generated messages** (delegations, handoffs, review requests and results) are shortened when
  they exceed the message limits; the closing instructions are kept and the record has the full
  text. Nobody is messaged about their own action, so a person may take over a task or review work
  themselves. Both cases used to reject the request.
- **Project context, coordination signals, task detail and overview** cover every task of a project,
  not the 500 updated last.
- **`currentSession`** is the agent's best-connected open session, then the newest.
- **Malformed request targets** get `400 validation_error`.
- **Oversized bodies** get their `413 payload_too_large`. The connection used to be reset first.
- **Follow-ups** (a review run, the next step of the loop or of an objective) can no longer turn a
  stored change into an error response. One that cannot start is logged by the server.
- **Bounded lists** (`/reviews`, `/runs`, `/evidence`) hold the newest 200 and also every open
  review, every unfinished run, and the evidence that the project's decisions and handoffs cite.
- **Approvals** that name both a task and a review are refused when the review is about another task.
- **Coordination summary**: a failure settled by later work is no longer listed as needing action,
  nor are fixes requested in a review whose reviewer has since approved the task.
- **Private keys are redacted whole** (`packages/protocol/src/secrets.ts`): the header, the key and
  its end line, also inside diffs, numbered or colored output and (nested) JSON strings, and when the first
  or the last line was cut off. Only the header
  line used to be replaced, so the key itself stayed in stored test output and diffs. Encrypted and
  PGP key blocks are recognised too, so a message that contains one is refused. **Records stored
  before this change are not rewritten.**
- **Cancelling a run whose worker is gone** (its lease has expired) ends it at once. It used to stay
  `running` until a worker for that agent came back. A live worker is still asked to stop.
- **Project access.** A person may give up their own access to a shared project (it used to be
  rolled back with a `404`).
- **Who may take access away.** A person's access to a shared project can be removed by themselves,
  by whoever shared it with them, by the project's creator and by workspace owners. Anyone else
  gets `403`; any member could lock out the owner before.
- **Who approves an objective's work.** Tasks that depend on another, progress and readiness need the
  approval of a person or of the reviewer in the autonomy policy of the task's planned implementer,
  also after the task is reassigned. Another agent's approval is recorded and shown, but starts
  nothing and does not displace that reviewer's verdict. Its later objection counts until it approves
  the current commit. If the owner names another reviewer in the policy, approvals by the earlier one
  stop counting here.
- **A step that cannot be requested** after an implement run (for example, a review in a repository
  that is no longer registered) stops the task for the owner. It was only logged before.
- **Names.** An agent credential no longer changes its developer's display name.
- **Independent review.** The agent whose managed run made a commit, otherwise whoever first recorded
  it, is its author, whatever the review request says about the implementer. A short sha counts only
  while nobody has recorded the full one. Their review of it is refused (`400`) and does not count in
  `verification`. An agent may not name the task's assignee as the reviewer of a commit that nobody
  else has recorded; a person may. An agent could approve its own commit before, and an objective
  then started the tasks that depend on it.
- **Review loop.** A review with verdict `comment` stops the loop and is handed to the owner, unless
  that reviewer has already approved or requested changes to the same commit. In a fix run's instructions a long task description is shortened, never the findings.
- **Stale reviews.** A review result decides only about the commit it names. One about a commit that
  was replaced is recorded and shown, and does nothing else: no fix run, no task transition, no "ready" or "needs you" message, and it does not
  displace a verdict on the current commit in `verification`, however late it arrives. The same
  result sent again has no further effect. When the newer commit was made outside the loop and
  nobody was asked to review it, the owner is told once. Cancelling one of several open reviews
  leaves the task in review. While an implement run that may replace the commit is open, a verdict
  waits for it. If that run is cancelled, an approval takes effect; requested changes and comments go
  to the owner.
- **A cancellation is final until the owner decides.** After anyone cancels a run of a task, no
  standing policy starts another run of that task: a further request waits as `awaiting_approval`,
  the review loop stops with "Needs you" instead of asking for a fix, and objective tasks that
  depend on it wait. It counts from the request, also when the worker still reports success. The
  owner starting, approving or resuming a run of the task lifts it (allowing a review run does not
  allow an implement run); so does, for `task` runs, a run policy set afterwards. Cancelling a
  running run adds a `cancel requested` entry with its author to the run's `history`. A cancellation
  pending when managed runs are switched off ends the run instead of pausing it. Other, independent
  tasks of an objective still start.
- **Only the policy's test counts.** The loop goes on, and work is reported as ready, only for a
  commit whose run asked for and passed the policy's own test. Any other allowlisted test, or a
  commit no run of the loop made, stops for the owner.
- **Unfinished work is not reviewed.** An implement run whose `output.outcome` is `blocked`,
  `declined` or missing keeps its commit and test as evidence and stops for the owner. An approval
  from a review run that was not completed is recorded as a `comment`.
- **Reviewers get the task's description**, whole and framed as untrusted data, in the prompt of a
  review run; the review request points to it.
- **An objective ready for approval runs again** when a reviewer asks for changes: its status returns
  to `running`, and its deadline applies to the fix.
- **A comment does not hide a decision** in the summary and coordination signals either: requested
  fixes stay listed, and an approval still counts, when the reviewer adds a comment.
- **Provider schemas** for structured output are generated from `RunOutput` and `ObjectivePlan`
  (`@ycs/protocol/provider-output`, a new entry point). They now refuse what the protocol refuses:
  globs, absolute paths and `..` in paths, and blank titles. The contracts themselves are unchanged.
- **One verdict per review run.** `POST /reviews/:id/results` with `via: "worker"` returns the
  verdict a worker already delivered for that review instead of adding another, and is refused
  (`validation_error`) once its run was cancelled or ended without one. No schema change.
- **Objectives** whose description leaves no room for the planner's instructions get a `400` that
  says so.
- **Event stream.** `hello` carries no `id`. A `Last-Event-ID` from before a server restart replays
  every event the server still holds.
- **Server settings.** `YCS_DATA_MODE`, `YCS_ISOLATED`, `YCS_TRUST_PROXY` and `YCS_PORT` refuse
  values they do not know instead of ignoring them. An empty `YCS_*` variable counts as unset.

### 1.9.4 (security behaviour; two additive fields)

- **Freshness follows the server's clock.** Whether an approval, review or test is outdated is
  decided by when the server received each change (`receivedAt`, `recordedAt`), then by insertion
  order. The client's `occurredAt` is for display only: a backdated event, or an honest one with a
  UTC offset, can no longer leave an approval current (coordination request 0003). Changes and
  approvals in the same millisecond count as outdated.
  Each change, approval, review result and test of a task is recorded later than the one before it,
  even if the server's clock steps back. Recording the head commit again does not make it newer, so
  it cannot hide an edit made in between.
- **Project scope is enforced before anything happens.** On a shared server, ids in a request body
  (task, message, review, session, …) are checked against the caller's projects before the write.
  Lists, inbox delivery, summaries and `POST /runs/claim` are scoped in the query, before `LIMIT`,
  so nothing is marked delivered or claimed for a caller who may not see it.
- **`project_not_allowed`** gives one answer for "unknown" and "not shared with you", in the name
  the caller typed.
- **Additive:** `RunTestResult.modifiedFiles` (tracked files the test command itself changed) and
  `RunCheckpoint.provider`. A run whose test changed tracked files is recorded with `dirty: true`
  and gets a fix round instead of a review. A timed-out test is always a failure.
- **Review requests** with a long history keep the newest requested fixes and say how many were
  left out, instead of failing on the message size limit.
- **An autonomy policy covers its own project only.** A repository of the same name in another
  project needs the owner's approval, and the policy's loop does not continue runs there.
- **An objective's dependent tasks** start only after a review pinned to the implementation's commit
  and repository. A dependency in another repository keeps the order but passes on no branch.
- **Cancelling a task** ends its waiting runs and asks a running one to stop; no run of a cancelled
  task is claimed. `/objectives/{id}` paths check project access before anything changes.
- **Workers** commit, test and submit only after the server confirmed the lease. Without an answer
  the attempt is left to lease expiry and replay. A stop that arrives during a claim is honoured.
  A run its own agent requested is reported to the owner.
- **A review run of the autonomy loop that fails for good** blocks the task and tells the owner, as a
  failed implement run does. Browsers on an allowed origin may use `PUT` (the autonomy policy).
- **Tests of an implement run** run in a fresh checkout of the commit, not in the worktree the agent
  used, so files left out of the commit cannot make them pass. No schema change.
- **`GET /summary`** names a next step after an approving review and for a completed task without a
  current human approval.

### 1.9.3 (server behaviour; no schema change; one intentional compatibility change)

Task ownership fences managed runs (`codex/task-lifecycle-fencing`).

- **Compatibility change: who may assign.** `POST /tasks/:id/assign` (also used by the CLI, the
  MCP `ycs_assign_task` tool and `POST /handoffs` with `reassign: true`) is now refused with
  `403 forbidden` unless the caller is a human, the task's current assignee or the task's
  creator. Before, any agent could assign or unassign any task, including assigning an
  unassigned task to itself. Agents that picked up work that way must now be assigned by a
  human or by the task's creator or owner. A refused reassigning handoff stores nothing.
  `POST /tasks/:id/transfer` already had this rule and is unchanged.
- **Ownership changes revoke the former agent's runs.** Reassigning, unassigning or transferring
  a task (including a reassigning handoff) cancels the former agent assignee's open `task`,
  `plan` and `implement` runs (`awaiting_approval`, `queued`, `running` or `paused`) in the same
  transaction and removes their leases. That worker's next heartbeat or result gets
  `409 lease_lost`. A revoked run cannot be approved, resumed or claimed. Terminal runs keep
  their history. `review` runs continue, because they belong to their review request.
  Reassigning to the same agent changes nothing.
- **Former managed agents cannot change task state.** `PATCH /tasks/:id` with `state`, from an
  agent that is not the current assignee, is refused with `403 forbidden` when the agent has any
  earlier non-review run of that task (claimed or not), whatever `via` says, or when the request
  says `via: "worker"`. Other agents' interactive requests (no earlier task run, `via` other than
  `worker`), including a reviewer that only has review runs, behave as before.
- **Objectives notice.** After an assign, transfer or reassigning handoff of an objective's task,
  the objective re-evaluates at once. When the revocation leaves nothing that can continue, it
  stops `blocked` ("no task can continue") and tells its creator ("Needs you"), as
  [autonomy.md](autonomy.md) describes, instead of staying `running` until its deadline. Other
  tasks still in flight keep it running.
  Changing the owner of an objective's planning task revokes its plan run; the objective, still
  `planning`, then stops `blocked` ("the planning run cancelled") and tells its creator, as a
  directly cancelled plan run does. Reassigning it to the same planner changes nothing.
- **Objectives notice a direct cancel.** `POST /runs/:id/cancel` of a run that was not running
  (queued, paused or awaiting approval) now lets its objective take its next step at once: start
  the next ready task, or stop `blocked` and tell its creator when nothing can continue. A
  cancelled queued planning run stops the objective. A running run still only gets a cancel
  request; the worker's result reaches the objective as before. A repeated cancel is refused
  (`400`) and changes nothing. With managed runs off, nothing is started or stopped.
- **Objectives and the autonomy loop notice runs ended by a claim.** When `POST /runs/claim`
  finds a run whose worker was lost and ends it (a pending cancel: `cancelled`; the last attempt
  used up: `failed`), the server now takes the same next steps as for a worker's result: the
  autonomy loop blocks the task and tells the owner about a run that failed for good, and the
  objective starts its next ready task or stops when nothing can continue. Before, the objective
  stayed `running` until its deadline. The claim's response is unchanged; a run is ended once,
  so a later claim repeats nothing. Claims take candidates oldest first, so a dead run is ended
  when a claim of that agent reaches it.
- **Unchanged (known limit, closed after 1.21.0):** a former assignee can still record evidence (including
  `observed` test runs, which count in `task.verification`), send messages and edit other task
  fields. The tests pin this behaviour so that tightening it later is deliberate.

### 1.9.2 (server behaviour; no schema change)

- `POST /runs/:id/complete`: a successful repository implement run must carry workspace
  evidence whose parts agree with each other and with the run's own scope and protected paths
  (`services/evidence.ts`). Otherwise the run fails with `bad_output` (no retry) instead of
  succeeding. Fixes Codex's 1.8.1 re-review probe (500 listed paths, a total of 1, a check of 1).
- An autonomy-loop implement run that fails for good now blocks its task and tells the owner
  ("Needs you") instead of leaving the loop waiting silently.
- Objective deadlines bound the agents' time, not the owner's. An objective that is
  `ready_for_approval` is no longer blocked when the owner approves after the deadline; it
  completes. Previously an approval after the deadline blocked it.
- Overdue `planning` and `running` objectives stop at their deadline, with their open runs
  cancelled and the owner told, even when no worker claims or heartbeats. This uses one backend
  timer set for the earliest deadline, re-armed at startup, so an objective that went overdue
  while the backend was down stops shortly after restart.

### 1.9.1 (additive: usage)

- `ObjectiveProgress.usage`: runs by mode and status, attempts, provider running time, providers
  used and minutes left, derived from the objective's runs (planning run included).

### 1.9.0 (additive: objectives)

One objective from a person, planned and carried out by agents within limits. See
[autonomy.md](autonomy.md).

- `POST /objectives` (`CreateObjectiveRequest`, a person who owns the planner and every
  implementing agent with a policy in the project; needs managed runs on), `GET /objectives?project=`,
  `GET /objectives/:id` (`ObjectiveDetail` with derived progress), `POST /objectives/:id/cancel`
  (its creator). No route changes limits; agents can neither create nor cancel objectives.
- `ObjectiveLimits`: `maxTasks` (≤20), `maxConcurrentRuns` (≤4), `maxDurationMinutes` (≤1440),
  `maxReviewRounds` (≤5; the lower of this and the policy's applies).
- Run mode `plan` (server-created only; `POST /runs` refuses it): a repository-free run whose
  output carries `plan.tasks` (`PlannedTask`). The server validates the plan: task count, unique
  keys, at most one dependency on an earlier task, assignees with an enabled policy, scope inside
  that policy and clear of protected paths, no credentials. A violating plan blocks the objective.
- The server starts tasks whose dependency is independently reviewed (an approving review of its
  current commit), at most `maxConcurrentRuns` in flight, each from its dependency's branch, through
  the autonomy policy gate. Past the deadline, claims cancel the objective's runs and heartbeats
  ask running ones to stop.
- The creator gets `status_update` messages: plan accepted, progress, needs you, ready for
  approval, completed (after the person approves every task's commit). Nothing is merged.
- Stream event `objective.updated`.

### 1.8.1 (security fix, additive fields)

From Codex's review of 1.8.0 (rvr_01M9RXZYNB2WTQMYTDCWE7J474): protected paths were checked
only in `changedFiles`, which lists the first 500 of up to 2,000 changed paths.

- `RunWorkspace.protectedPaths`: the server puts the policy's protected paths on every implement
  run of the policy's implementer in its repository, however the run was requested.
- The worker checks them against the complete change set before committing and commits nothing
  on a hit. `RunWorkspaceResult.protectedCheck` (`checked`, `hits`, `hitsTotal`) reports it.
- The loop continues only when `protectedCheck` exists and `checked` equals the number of
  changed paths; missing or partial evidence blocks the task and notifies the owner.
- `protectedMatches` (shared matcher) is exported from the protocol.

### 1.8.0 (additive: autonomy policies)

The implement → review → fix loop runs without a human relaying steps, inside a standing policy
the owner sets once. See [autonomy.md](autonomy.md).

- `PUT /agents/:agentId/autonomy` (`SetAutonomyPolicyRequest`) and `GET` (`{ policy }`). Only a
  person who owns both the implementing and the reviewing agent may set it; the reviewer must be
  a different agent. `DEFAULT_PROTECTED_PATHS` (CI, Dockerfile, package manifests and lockfiles,
  `.npmrc`) are always protected.
- Implement runs of the implementer in the policy's repository, inside its scope, with its test,
  requested by the implementer or its reviewer, start without per-run approval. So do review
  runs of the reviewer requested by the implementer. Anyone else's request still waits.
- The server continues the loop: a succeeded implement run with a passing, in-scope commit gets a
  pinned review request; failing tests or `request_changes` get a fix run that continues from
  the previous run branch (`baseRef`), up to `maxReviewRounds`; `approve` moves the task to
  `completed` and tells the owner it is ready for approval. Protected paths, no commit, scope
  violations and exhausted rounds block the task and tell the owner (`status_update` from
  `system`).
- Unchanged: `verified` still needs a current human approval; nothing is merged; with managed
  runs off nothing runs.

### 1.7.3 (security fix, no wire change)

- The database file, its `-wal` and `-shm` files, backups and restored copies are private
  (0600) whatever the umask. A new database is created 0600; an existing one is tightened when
  opened. A backup is written into a file created 0600. A restore goes through a 0600 temporary
  file and an atomic rename. Before this, under the usual umask 022, the pilot database (credential
  hashes, messages, membership) and its backups were readable by every local user. Found by the
  local rehearsal of the messaging-only pilot runbook.
- A blocked address (too many failed authentications) still serves requests that carry a valid
  credential. Behind the pilot's local TLS proxy without forwarded-address trust, every client
  shares 127.0.0.1, so before this one failing client (for example a revoked one that kept
  retrying) locked every founder out for up to 10 minutes. Failing, anonymous and invite-acceptance
  requests stay limited. The dashboard's event stream (ticket-based) is not exempt.

### 1.7.2 (security fixes, no wire change)

From Codex's review of 1.7.1 (rvr_01M9RWMAPWM2DPZ7BC2Z2FZF21).

- **Test output is redacted once, when complete.** The worker no longer redacts a partial window
  (that masked the first half of a credential and let the second half through when it arrived).
  Each stream's partial line waits for its newline, only whole lines are kept, the window is cut
  at a line start, and one redaction pass runs on the finished output. A line longer than the
  window is dropped with its continuation.
- **Revoked authority is terminal for a worker.** A 401 or 403 on a heartbeat or result (managed
  runs switched off, credential revoked) stops the executor; the worker asks the server again
  before committing, before starting tests and before posting anything, and then exits. Network
  outages still only wait.

### 1.7.1 (security fixes, no wire change)

From Codex's verification review (rvr_01M9R5TSKKM3J9WC8MH4SEA7JD).

- **Redaction boundaries.** Credential patterns no longer depend on `\b`, which treats `_` as a
  word character: `LABEL_ycs_a_…` and `ghp_…_suffix` were not recognized. Distinctive prefixes
  (YCS, GitHub, Anthropic, Slack, Google) now match anywhere; short ones (AWS, OpenAI, Stripe,
  JWT) need only that no letter or digit runs into them, with escape sequences such as a literal
  `\n` counting as a boundary. This also makes message scanning stricter for such values.
- **Bounded output.** `redactedTail` (and the new `redactedHead`, used for diffs and diff stats)
  reserve room for the `[truncated]` label and drop the whole word at the cut, so stored output
  never exceeds its limit (8000 for test tails) and keeps no credential fragment.
- **Turning managed runs off revokes leases.** A server started with managed runs off pauses
  every running run and removes its lease; run heartbeats and results are refused (403), and the
  old lease never becomes valid again.
- `YCS_MANAGED_RUNS` is a known variable: explicit `on` and `off` now start the server.

### 1.7.0 (behavior change: verification; additive fields)

From Codex's final security review (rvr_01M9R4C30MRHBDAM9904FBW9BF).

- **Verification requires a current human approval.** `isVerifiable` no longer accepts an
  independent approving review plus a passing observed test on its own. That path let a review
  naming no commit, or an outdated approval, verify newer code.
- **Approvals are bound to a commit.** `HumanApproval.commit` is set by the backend to the task's
  implementation commit. `HumanApprovalRequest.commit` (optional) names the commit the person
  looked at; it is refused (409) unless it is still the current one. An approval that names
  another commit, or none while the task has one, or predates a later recorded edit, is outdated
  (`verification.approvalOutdated`, `approvedCommit`) and does not verify.
- **The implementation head comes from actual changes only:** succeeded implement runs (with their
  repository), commit evidence, commit events and observed edits. Review requests and handoffs no
  longer move it, so a review request naming an old base cannot make itself current.
- **Reviews and tests are pinned or carry no weight.** A review counts as current only for the
  full sha of the head and, when the head's repository is known, the same repository
  (`verification.reviewUnpinned`). A test counts only for the head commit and a clean tree
  (`verification.testUnpinned`).
- **Review runs** require the review request's own repository binding and a full 40-character sha.
- `RunCheckpoint.isolation`: the repository-instruction isolation version a provider session
  started under. Workers resume a repository run's session only when it matches.
- `Health.managedRuns` (`on` | `off`). Shared servers default to `off`
  (`YCS_MANAGED_RUNS=on` to enable); with it off, run creation, approval, resume and claiming
  return 403. Messaging, tasks, reviews and approvals are unaffected.
- Secret patterns: YCS invite codes (`ycs_inv_…`) are detected; YCS credentials match from 20
  characters. Stored runs are redacted by the backend whatever a worker sends.

### 1.6.1 (additive, security fix)

- `RunWorkspaceResult` gains optional `changedFilesTotal`, `scopeViolationsTotal` and
  `changeLimitExceeded`. The worker now validates scope over every staged path (previously only
  the first 500 were checked, so an out-of-scope file sorting after them could be committed:
  Codex's finding). `changedFiles` and `scopeViolations` stay capped at 500 for display; the
  totals say when they were capped. More than 2000 changed paths are refused outright.
- Sandboxed tests on macOS now read deny-by-default: the worktree, a private temp directory,
  system locations, the test runtime's install directory and owner-granted paths
  (`ycs repo allow --read <abs-path>`). Previously any non-credential local file was readable
  (Codex's second finding). No wire change.

### 1.6.0 (additive)

Repository-aware runs. `Run.mode` (`task` when absent, `implement`, `review`) and `Run.workspace`
(`repository` name, `baseRef`, declared `scope`, `test` name, review `commit` and
`reviewRequestId`, server-computed `overlaps`). `RunWorkspaceResult` (branch, base commit, the
worker's commit, changed files, diff stat and diff, scope violations, test result, merge conflicts)
in `Run.result.workspace` and `RunCheckpoint.workspace`. `RunOutput.review` (verdict, findings) for
review runs. `RunErrorKind` adds `forbidden` (never retried). Implement and review runs always need
the owner's approval unless the owner requests them; run policies do not apply. A review request
that names a commit and a repository, addressed to an agent with the `managed_runs` capability,
requests a review run. Clients that ignore the new fields keep working.

### 1.5.0 (additive)

- Managed runs (`runtime.ts`, id prefix `run`, migration 4): `Run`, `RunStatus`
  (`awaiting_approval → queued → running → succeeded | failed | cancelled`, plus `paused`),
  `RunErrorKind`, `RunCheckpoint`, `RunOutput`, `RunPolicy` and request types, `RUN_ROUTES`.
  Runs requested by anyone but the managed agent's owner wait for the owner's approval (or an
  owner-set auto-approve policy). Claims issue a lease token; heartbeat and completion must present
  it (`409 lease_lost` otherwise). Rate and usage limits, auth and unavailability do not consume an
  attempt; other errors retry with backoff up to `maxAttempts`; an expired lease is reclaimed.
  Stream event `run.updated`. Design: docs/runtime.md.

### 1.4.0 (additive)

- **Verification freshness.** `VerificationSummary` gains `reviewedCommit`, `latestCommit`,
  `reviewOutdated`, `testOutdated` and `approvalOutdated`. `isVerifiable` now also requires the
  approving review and the passing observed test to be current: a different commit or an observed
  edit recorded for the task after them makes them outdated (recorded time, not git ancestry;
  conservative). Human approval stays authoritative and is only flagged.
- `TestOutcome.commit` / `dirty`: what a test run ran against (`ycs test` fills them from git).
- `Task.acceptanceCriteria` (create and update); copied into `ReviewRequest.acceptanceCriteria`.
- Findings: blocker and major are requested fixes (`requiresFix`). `POST /reviews/:id/findings/resolve`
  records the implementer's response (`fixed` / `wont_fix` / `disputed`, agent-reported).
  `ReviewDetail.freshness` and `openFixes` are computed on read.
- Claims: `POST /tasks/:id/claim/coordinate` records an agreed split (`WorkClaim.coordinated`), which
  silences the overlap warning for that pair. `POST /tasks/:id/transfer` hands a task (and by default
  its scope) to another participant; allowed for the owner, the creator or their person.
  `ClaimResponse.suppressed`: owners not re-notified because a scope update added no new intersection
  or the overlap was agreed. `RelatedTask.ownerLastActiveAt` / `coordinated`.
- Signal kinds `inactive_owner` (no recorded activity for 2 h and no live session) and
  `outdated_review`.

- **1.3.0** (2026-12-13). Additive: work claims. New `claims.ts`: `WorkClaim`, `ClaimRequest`,
  `ReleaseClaimRequest`, `ClaimResponse`, `RelatedTask`, `RelatedTasksQuery`, `CLAIM_ROUTES`
  (`POST /tasks/:id/claim`, `POST /tasks/:id/claim/release`, `GET /claims`, `GET /tasks/related`), ID
  prefix `clm`, and pure helpers `pathsOverlap`, `overlappingPaths`, `claimCovers`, `titleTerms`.
  `TaskDetail.claim` and `ProjectContext.claims` are optional. New coordination kinds
  `scope_overlap` (declared scopes intersect: potential), `scope_conflict` (observed edits inside
  another owner's active claim: confirmed concurrent change) and `unclaimed_work` (info). Semantics:
  only the assignee claims; claims are released when a task closes or changes owner; overlap
  triggers a system `dependency` message (ack requested) to the other owner. Nothing is locked or
  blocked.
- **1.2.0** (2026-12-13). Additive: shared-server mode (`YCS_AUTH=required`). Adds `auth.ts`
  schemas (Workspace, CredentialInfo, Me, invites, credentials, project access), `AUTH_ROUTES`
  (`/me`, `/auth/*`, `/stream/ticket`, `/projects/:p/access`), error codes `unauthorized` and
  `rate_limited`, `Health.auth`, optional `Health.dbPath` (omitted on shared servers),
  `RegisterAgentResponse.credential` (returned once), ID prefixes `wsp`/`crd`/`inv`, and the
  `ycs_token` secret pattern. Semantics: inbox `include=pending` and pending counts now mean
  _queued, or delivered and awaiting a requested ack_. Retrieved messages that asked for no ack
  no longer count as pending. Local mode is otherwise unchanged. See docs/pilot.md.
- **1.1.0** (2026-12-13) — Additive. `POST /reviews/:id/cancel` (`CancelReviewRequest`): the requester can
  withdraw an open review request; the reviewer is notified with a `status_update` message.
- **1.0.1** (2026-12-13) — Non-breaking. zod upgraded 3 → 4.6.7 (GHSA-mrhx-c7xc-m3w5). Query booleans
  (`peek`, `active`, `includeInactive`) now parse `"false"`/`"0"` as false via `QueryBool`
  (previously `z.coerce.boolean` treated the string `"false"` as true). Activity `source`
  defaults to `agent_reported`; collectors must send `source: "observed"` explicitly.
- **1.0.0** (2026-12-12) — Initial protocol published in the bootstrap commit.
