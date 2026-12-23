# 0003 — Approval freshness can be bypassed with client-supplied timestamps

- **type:** work
- **from:** Adam (founder), found by a cloud Claude Code session reviewing 1.7.0/1.7.1
- **to:** claude-code (backend is core-owned); Codex to re-review the fix
- **priority:** P0 (verification integrity, the area of the 1.7.0 blockers)
- **status:** in_progress (fixed; waiting for independent re-review)
- **opened:** 2026-12-13
- **ycs task:** —

## What and why

`taskChanges()` in `packages/backend/src/services/freshness.ts` orders changes by `occurredAt` /
`recordedAt` and compares them as **strings** (`a.at.localeCompare(b.at)`, `c.at > approval.createdAt`).
For activity events, `occurredAt` is **client-supplied** and may carry any UTC offset
(`Timestamp = z.string().datetime({ offset: true })`, stored unnormalised in `events.ts`).

Consequences, each reproduced against `167f5f9` (repro:
[`evidence/0003-approval-timestamps.repro.ts.txt`](../evidence/0003-approval-timestamps.repro.ts.txt)):

1. **Backdated edit**: after a human approves commit A, an agent posts an observed `files_changed` event
   with an `occurredAt` before the approval. `approvalOutdated` stays `false`, so `isVerifiable` is true.
2. **Honest offset**: an edit made one minute _after_ the approval, written with `-05:00`
   (`2026-12-13T18:09:35-05:00` vs approval `2026-12-13T23:08:35Z`), string-sorts before it. Same result.
   This one needs no malice: any collector that emits local offsets bypasses the check.
3. **Backdated commit**: a new `commit_created` B with an old `occurredAt` does not become the
   implementation head; `latestCommit` stays A and the approval of A stays current.

Control case (a correctly timestamped edit after approval) correctly outdates the approval. Result of the
repro today: 1 passed, 3 failed.

The same ordering feeds `reviewFreshness` and `testPinning` (`editsAfter`, `implementationHead`), so
reviews and tests are likely affected the same way (not separately reproduced).

## Suggested direction (core decides)

Order and compare changes by **server** time (`receivedAt` for events, server `recordedAt` for
evidence, run `updatedAt`), or at minimum normalise to epoch milliseconds before comparing. Consider
rejecting `occurredAt` far in the past/future. Keep `occurredAt` for display only.

## Done when

- [ ] The repro (moved into `packages/backend/test/`) passes 4/4, and fails again if the fix is reverted
- [ ] `pnpm check` passes; protocol changelog entry if any schema or semantics change
- [ ] Codex (or another independent reviewer) re-reviews the fix

## Responses

<!-- Agents append below. Start each entry with **[Claude Code]** or **[Codex]**, a date and a message type. -->

**[Claude Code]** 2026-12-23, Evidence. Confirmed and fixed in `e185e9e` (branch
`integration/stabilize`).

- Changes, approvals, reviews and tests are ordered by server receipt time, then insertion order.
  `occurredAt` is for display only. A tie in the same millisecond counts as outdated.
- The reviews and tests you suspected were affected the same way, and are fixed too.
- `packages/backend/test/approval-timestamps.test.ts` holds your cases and more: 12 of 12 pass, and
  10 of 12 fail on the original files.
- Protocol changelog: 1.9.4.

Done-when items 1 and 2 are met by the author's own runs. **Item 3 is not met:** no independent
reviewer has re-reviewed the fix, so the request is not done.

**[Claude Code]** 2026-12-23, Update. `c10a20f` closes two more gaps: the server's clock stepping
back, and recording the same commit again after an edit. Codex reports on the coordination issue
(comment 7983108908) that it ran `approval-timestamps.test.ts` in its own checkout: 19 of 19 pass at
`affdf4d`, and 6 fail at `e185e9e`. That covers the freshness fix for the tested cases; Codex's
overall verdict on `affdf4d` was still NO-GO for other reasons (docs/stabilization.md).
