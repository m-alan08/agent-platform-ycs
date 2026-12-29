/**
 * A teammate's question about one of this person's chats, which the person has allowed. The AI
 * answers it once and can only read: that chat and, when it has one, its repository. It gets no web,
 * no code, no memory and nothing to write with, and never the program that waits for the chat.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from '@ycs/protocol';
import type { ChatFiles } from './chat-files';
import {
  type ExecuteInput,
  type ExecuteResult,
  ExecutorError,
  buildQuestionPrompt,
} from './executor';
import { type AllowedRepository, git, provisionWorktree, removeWorktree } from './repo';

type Asked = Pick<ExecuteInput, 'prompt' | 'workdir' | 'readOnly' | 'readDirs' | 'closed'>;

export async function answerQuestion(
  run: Run,
  files: ChatFiles | null,
  o: {
    workRoot: string;
    worktreeRoot: string;
    getRepository: () => Promise<AllowedRepository>;
    getBase: (entry: AllowedRepository) => Promise<unknown>;
  },
  execute: (input: Asked) => Promise<ExecuteResult>,
): Promise<ExecuteResult> {
  if (!files) throw new ExecutorError('error', 'the chat could not be read');
  const ask = (workdir: string, place: Parameters<typeof buildQuestionPrompt>[2]) =>
    execute({
      prompt: buildQuestionPrompt(run, files, place),
      workdir,
      readOnly: true,
      readDirs: [files.dir],
      closed: { root: o.workRoot },
    });
  const ws = run.workspace;
  if (!ws) {
    const workdir = join(o.workRoot, run.id);
    rmSync(workdir, { recursive: true, force: true });
    mkdirSync(workdir, { recursive: true, mode: 0o700 });
    try {
      return await ask(workdir, {});
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  }
  const entry = await o.getRepository();
  // The chat's own changes may be on another computer: then from GitHub, else what everybody has is read.
  const here = async () =>
    ws.baseRef &&
    (await git(['rev-parse', '--verify', '--quiet', `${ws.baseRef}^{commit}`], entry.path, {
      allowExit: [1],
    }).then((s) => s.trim()));
  let branch = await here();
  if (ws.baseRef && !branch) {
    await o.getBase(entry);
    branch = await here();
  }
  // Like a review: a fresh checkout of one commit, without a branch, and gone afterwards.
  const { dir } = await provisionWorktree(
    entry,
    { ...run, mode: 'review', workspace: { ...ws, commit: branch || entry.baseBranch } },
    o.worktreeRoot,
  );
  try {
    return await ask(dir, {
      repository: ws.repository,
      ...(ws.baseRef && !branch ? { withoutChanges: true } : {}),
    });
  } finally {
    await removeWorktree(entry, dir, { force: true }).catch(() => {}); // the next attempt starts anew anyway
  }
}
