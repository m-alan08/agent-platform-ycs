/**
 * Issues of a project's repository on GitHub, to start a chat from. They are asked for with the
 * rights of the person who asks, each time, and nothing of them is stored but what a chat takes
 * along: number, title, address, and the text as a quote in its first message.
 */
import { type ChatIssue, type IssueList, StartChatRequest } from '@ycs/protocol';
import {
  AppError,
  type Ctx,
  assertActor,
  conflict,
  forbidden,
  notFound,
  resolveProject,
} from '@ycs/storage';
import type { ModuleDeps } from '../module';
import { type Github, type GithubIssue, GithubError, lacksRight } from './github';
import { openRepository } from './pushes';
import { identityOf } from './service';

/** The list is asked for again after this. */
const AGAIN_MS = 2 * 60_000;
const SHOWN = 20;
export const NEEDS_ISSUES =
  'Agentycs may not read issues here. Give its app "Issues: read" on GitHub.';

/** What a chat that starts from an issue is given. */
export type GivenIssue = ChatIssue & { body: string };

/** `12`, `#12`, or the address of an issue of this repository. Not one of another repository. */
export function issueNumberIn(typed: string, fullName: string): number | null {
  const q = typed.trim();
  const plain = /^#?(\d{1,9})$/.exec(q);
  if (plain) return Number(plain[1]) || null;
  const m = /^https?:\/\/[^/\s]+\/([^/\s]+\/[^/\s]+)\/issues\/(\d{1,9})(?:[/?#]\S*)?$/.exec(q);
  return m && m[1]!.toLowerCase() === fullName.toLowerCase() ? Number(m[2]) || null : null;
}

const shown = (i: GithubIssue): ChatIssue => ({
  number: i.number,
  title: i.title.slice(0, 300),
  url: i.url,
});

const noAnswer = (e: unknown): never => {
  if (!(e instanceof GithubError)) throw e;
  console.warn(`[ycs] ${e.message}`);
  throw new AppError('internal_error', 'GitHub did not answer. Try again in a minute.', 502);
};

/** The project's repository, for somebody who may push to it now. */
async function openFor(ctx: Ctx, github: Github, projectId: string, developerId: string) {
  const repo = await openRepository(ctx, github, projectId);
  const who = identityOf(ctx, developerId);
  const rights =
    who && (await github.rightsOf(repo, { id: Number(who.subject), login: who.login }));
  if (!rights?.push) throw forbidden('no access to the repository');
  return repo;
}

export function issueRoutes({ ctx, route, me }: ModuleDeps, github: Github): void {
  /** Per project and person, because the rights are theirs. Nothing of it is stored. */
  const lists = new Map<string, { until: number; all: Promise<GithubIssue[] | null> }>();
  route('GET', '/projects/:project/issues', async ({ params, query }): Promise<IssueList> => {
    const project = resolveProject(ctx, params.project!);
    const p = me();
    if (p.kind !== 'human') throw forbidden('only for people');
    const now = Date.now();
    for (const [k, v] of lists) if (v.until < now) lists.delete(k);
    const key = `${project.id}:${p.developerId}`;
    const typed = (query.q ?? '').slice(0, 300).trim();
    try {
      const repo = await openFor(ctx, github, project.id, p.developerId);
      let known = lists.get(key);
      if (!known) {
        // Null: the app may not read them.
        const all = github.issuesOf(repo).catch((e: unknown) => {
          if (lacksRight(e)) return null;
          throw e;
        });
        known = { until: now + AGAIN_MS, all };
        lists.set(key, known);
        all.catch(() => lists.delete(key));
      }
      const all = await known.all;
      if (!all) return { issues: [], needs: 'issues' };
      const number = issueNumberIn(typed, repo.fullName);
      if (number) {
        // An older one than the list has.
        const one = all.find((i) => i.number === number) ?? (await github.issue(repo, number));
        return { issues: one?.open ? [shown(one)] : [] };
      }
      const q = typed.toLowerCase();
      return {
        issues: all
          .filter((i) => !q || i.title.toLowerCase().includes(q))
          .slice(0, SHOWN)
          .map(shown),
      };
    } catch (e) {
      return noAnswer(e);
    }
  });
}

/**
 * The issue that a new chat names, as GitHub has it now, for the person who starts the chat.
 * Undefined: it names none. Refused where there is no GitHub, for another repository than the
 * project's own, for a closed issue and for a pull request.
 */
export async function issueOfChat(
  ctx: Ctx,
  github: Github | null,
  input: unknown,
): Promise<GivenIssue | undefined> {
  const req = StartChatRequest.parse(input);
  if (!req.issue) return undefined;
  assertActor(ctx, req.as);
  if (req.as.kind !== 'human') throw forbidden('only a person can start a chat');
  const project = resolveProject(ctx, req.project);
  const first = ctx.db.get<{ name: string }>(
    'SELECT name FROM repositories WHERE project_id = ? ORDER BY rowid LIMIT 1',
    project.id,
  )?.name;
  if (!github || !req.repository || first !== req.repository)
    throw conflict('Issues are only for a repository on GitHub.');
  try {
    const repo = await openFor(ctx, github, project.id, req.as.id);
    const issue = await github.issue(repo, req.issue).catch((e: unknown) => {
      throw lacksRight(e) ? conflict(NEEDS_ISSUES) : e;
    });
    if (!issue) throw notFound('issue', `#${req.issue}`);
    if (!issue.open) throw conflict(`Issue #${req.issue} is closed.`);
    return { ...shown(issue), body: issue.body };
  } catch (e) {
    return noAnswer(e);
  }
}
