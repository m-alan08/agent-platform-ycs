/**
 * What a chat's pull request says of itself: what was asked, what the worker on the person's
 * computer ran and saw, which files changed, whose work it met, and, apart from all of that, what
 * only the AI says. Where nothing was seen, it says so. Nothing in it is made up here.
 */
import { type Chat, type Run, type RunWorkspaceResult, redactSecrets } from '@ycs/protocol';
import type { Ctx } from '@ycs/storage';
import { entriesOf, nameOf } from './chats';
import { workspaceEvidenceProblem } from './evidence';
import { meetingsOf } from './overlaps';

const FILES = 20;
const REQUEST_CHARS = 240;
const CLAIM_CHARS = 700;

// Other people's words stand in a block of code: nobody is mentioned, nothing is a link or a
// heading, and the block ends where it is ended here.
const block = (s: string) => ['````text', s.replace(/`{3,}/g, "'''"), '````'].join('\n');
const cut = (s: string, most: number) =>
  s.length > most ? `${s.slice(0, most).trimEnd()} […]` : s;
const code = (s: string) => `\`${s.replace(/[`\r\n\v\f\u0085\u2028\u2029]/g, ' ')}\``;
const some = (files: string[], total = files.length) =>
  files.slice(0, FILES).map(code).join(', ') + (total > FILES ? ` and ${total - FILES} more` : '');

/** The workspace of an answer, if what its worker reported of it agrees with itself. */
const seenIn = (r: Run): RunWorkspaceResult | undefined => {
  const ws = r.status === 'succeeded' ? r.result?.workspace : r.checkpoint?.workspace;
  return ws && !workspaceEvidenceProblem(ws, r.workspace ?? {}) ? ws : undefined;
};

function testLine(ws: RunWorkspaceResult): string[] {
  const t = ws.test;
  if (!t) return ['- No test was run by the worker on these changes.'];
  const counts = [
    t.passed === undefined ? null : `${t.passed} passed`,
    t.failed === undefined ? null : `${t.failed} failed`,
  ].filter(Boolean);
  const how = t.timedOut ? 'ran out of time' : t.exitCode === 0 ? 'passed' : 'failed';
  return [
    `- ${code(t.command)} ${how} (exit code ${t.exitCode}${counts.length ? `, ${counts.join(', ')}` : ''})${t.sandboxed ? ', without network' : ''}.`,
    ...(t.modifiedFiles?.length
      ? [
          `- The test command itself changed files, so its result is not of this commit: ${some(t.modifiedFiles)}.`,
        ]
      : []),
    ...(ws.repairs
      ? [
          `- The failing test went back to the AI ${ws.repairs === 1 ? 'once' : `${ws.repairs} times`} before this result${ws.repairStalled ? ', and the last time changed nothing' : ''}.`,
        ]
      : []),
  ];
}

export function pullRequestBody(
  ctx: Ctx,
  c: Chat,
  runs: Run[],
  o: { login: string; branch: string; commit: string; everyoneReads: boolean },
): string {
  const entries = entriesOf(ctx, c);
  const asked = entries.find((e) => e.type === 'message' && e.text.trim());
  const answer = entries.findLast((e) => e.type === 'answer' && e.text.trim());
  const request = asked?.type === 'message' ? asked.text.replace(/\s+/g, ' ').trim() : '';
  const seen = runs.flatMap((r) => seenIn(r) ?? []);
  // The answer whose commit is the one on GitHub. Its test is of that commit.
  const last = seen.findLast((ws) => ws.commit === o.commit) ?? seen.findLast((ws) => ws.commit);
  const files = [...new Set(seen.flatMap((ws) => ws.changedFiles))].toSorted();
  const more = Math.max(
    0,
    ...seen.map((ws) => (ws.changedFilesTotal ?? 0) - ws.changedFiles.length),
  );
  const meetings = meetingsOf(ctx, c).filter((m) => m.files.length);
  const lines = [
    `Asked for by @${o.login} in Agentycs.`,
    // GitHub closes the issue when this is merged. Only the number is said, never its text.
    ...(c.issue ? ['', `Closes #${c.issue.number}.`] : []),
    '',
    '### Asked',
    request ? block(redactSecrets(cut(request, REQUEST_CHARS)).text) : 'Nothing was written.',
    '',
    '### Seen by the worker',
    'Run on the computer that did the work, not reported by the AI.',
    ...(last
      ? [
          `- Commit ${code((last.commit ?? o.commit).slice(0, 12))} on ${code(o.branch)}.`,
          ...(last.commit === o.commit
            ? []
            : [
                `- The branch is at ${code(o.commit.slice(0, 12))} now, with changes that the worker did not test.`,
              ]),
          ...testLine(last),
          ...(last.conflicts
            ? [
                `- It would conflict with newer changes of the base in ${some(last.conflicts.files)}.`,
              ]
            : []),
        ]
      : ['- Nothing: no test result and no record of the commit came from the worker.']),
    '',
    '### Files changed',
    files.length
      ? `${files.length + more}: ${some(files, files.length + more)}`
      : 'None were seen.',
    '',
    '### Overlaps',
    ...(meetings.length
      ? meetings.map((m) => {
          // A teammate's name is the organisation's, not everybody's.
          const who = o.everyoneReads ? 'A teammate' : nameOf(ctx, 'human', m.personId);
          const clash = m.clashes.length ? ` Git cannot merge ${some(m.clashes)}.` : '';
          return `- ${who} also changes ${some(m.files)}.${clash}`;
        })
      : ['None were seen when this was opened.']),
    '',
    '### Only said by the AI',
    'Not checked by anything.',
    answer?.type === 'answer'
      ? block(redactSecrets(cut(answer.text.trim(), CLAIM_CHARS)).text)
      : 'It said nothing.',
  ];
  return lines.join('\n');
}
