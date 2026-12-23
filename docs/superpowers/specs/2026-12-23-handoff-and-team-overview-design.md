# Automatic handoff and team overview: plan

Status: approved and built 2026-12-23 (protocol 1.10.0). Built on `fix/post-stabilize-hardening` (PR 5),
because `main` has no login and role checks need one, so merging this also brings in PRs 4 and 5.

## Why

A person runs several agents. When one runs out of plan usage, its work should continue with another
of the same person's agents instead of stopping. Managers and founders need to see what everyone's
agents are doing, and nobody else should.

## Feature 1: automatic handoff

1. **Track limits.** Each agent has a usage record: percent used, reset time and state (`ok`, `near`,
   `limited`), with history. Reported by the agent, its collector, or a managed worker.
2. **At 80%** (`near`): the platform asks the agent to write its own handoff while it still can.
3. **At 95%, or on a limit error** (`limited`): the platform hands every open task of that agent over.
   A handoff the agent wrote since the warning is used as it is. Otherwise the server assembles one
   from recorded tasks, files, tests and notes, marked `system_derived`. The server never calls a model.
4. **Receiver:** an agent of the same person, with access to the project, not near its own limit;
   connected agents first, then the most recently active. If there is none, the handoff is saved
   without a receiver and the person is told.
5. **Passing the work** reuses the existing handoff record (plus `openDecisions`): the task is
   reassigned, the receiver gets a message, and the first agent's unfinished runs end.

Settled while building: tasks of a running objective stay with it, since it resumes them itself. A
managed run that continues within 15 minutes keeps its task. Tasks waiting for a reviewer stay.

One limit window hands a task off once. An agent with no open task has nothing to hand off.

## Feature 2: team overview

- **Roles:** `owner` (founder) sees everyone in the workspace. `manager` sees themselves and the people
  assigned to them, directly or through another manager. `member` sees themselves.
- **`GET /v1/team`:** people in view, their agents, current task, status (`working`, `idle`, `blocked`,
  `near_limit`, `limited`) and recent handoffs. The dashboard gets a Team page.
- **Existing endpoints** (`/agents`, `/sessions`, `/overview`, project context) apply the same rule.
  Teammates outside the caller's view keep only name and connection, because messaging needs them.
- **Agent credentials** never get a manager's view: they see their own person's agents only.
- **Private projects:** project sharing still applies. Work in a project not shared with the viewer
  shows as private, without titles.
- **Local mode** has no login, so the team endpoint refuses and says why.

## Approaches considered

| Choice          | Picked                                   | Not picked                                                 |
| --------------- | ---------------------------------------- | ---------------------------------------------------------- |
| Base            | PR 5's branch: login and roles exist     | `main`: would need a second login system                   |
| Handoff author  | The agent first, the server from records | Server-side model call: breaks the no-inference rule       |
| Member view     | Teammates reduced to name and connection | Hidden entirely: agents could no longer address each other |
| Reporting lines | One manager per person in the workspace  | Separate teams table: more than two features need          |

## Limits

- Agents are not woken. The receiver picks the work up at its next inbox check, and managed runs still
  need their owner's approval.
- Claude Code reports usage percentages to its status line on Pro, Max and Ultra plans only. Whether
  Codex reports usage before the limit is unconfirmed; without it, its handoff starts at the limit.
- Tasks, claims, messages and activity stay visible to everyone a project is shared with.

## Tests

- Handoff: both thresholds, limit errors, no duplicates, receiver choice, no receiver, other people's
  agents never chosen.
- Permissions: each role and an agent credential against each affected endpoint; who may change roles.
