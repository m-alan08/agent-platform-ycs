/**
 * Managed runs on the developer's own Codex CLI (`codex exec --json`), which reuses its saved login
 * ("codex exec reuses saved CLI authentication by default"). No API key is read or required.
 * workspace-write sandbox confined to the scratch directory; user config (hooks, MCP servers) is
 * not loaded. (1.15.0) Answers in chats come from Codex's app server where that can be as closed:
 * see codex-app.ts. Provider-adapter code: reviewed with the Codex integration owner.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnswerStep, RunUsage } from '@ycs/protocol';
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
  outputSchema,
  classifyProviderError,
  isUnknownModel,
  isUnknownOption,
  parseOutput,
  spentByCodex,
  spentTogether,
  runProcess,
  shortPath,
} from './executor';
import { answerFromCodexApp, codexDraws } from './codex-app';
import { AnswerSoFar } from './live';
import { CodexChats } from './follow/codex';
import { OwnCodex } from './own/codex';
import { type CodeLock, codeEnv, codexLock, heldCodexLock } from './sandbox';
import { readCodexModels, withDefault } from './models';
import { isModelLimitText, readCodexUsage } from './usage';
import { type LineProgram, WarmPrograms } from './warm';

const MAC_APP_BINS = ['Codex', 'ChatGPT'].map(
  (app) => `/Applications/${app}.app/Contents/Resources/codex-cli/bin/codex`,
);

interface CodexItem {
  type?: string;
  text?: string;
  query?: string;
  command?: string;
  changes?: Array<{ path?: string }>;
  action?: { url?: string | null } | null;
}

/** The app server's names for the same things. */
const EXEC_NAMES: Record<string, string> = {
  webSearch: 'web_search',
  commandExecution: 'command_execution',
  fileChange: 'file_change',
};

/** What it did, from the items it reports. */
export function codexSteps(
  item: CodexItem,
  { workdir, chat }: Pick<ExecuteInput, 'workdir' | 'chat'>,
): AnswerStep[] {
  const looked = item.query || item.action?.url;
  if (item.type === 'web_search' && looked)
    return [{ kind: /^https?:\/\//.test(looked) ? 'page' : 'search', text: looked }];
  if (item.type === 'command_execution' && item.command)
    // Without the shell around it.
    return [{ kind: 'code', text: item.command.replace(/^\S*sh -l?c (['"])([\s\S]*)\1$/, '$2') }];
  if (item.type === 'file_change' && Array.isArray(item.changes))
    return item.changes.flatMap(({ path }) =>
      path ? [{ kind: 'file' as const, text: shortPath(path, workdir, chat) }] : [],
    );
  return [];
}

export interface CodexExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
  /** How often to ask Codex how much of the plan is used while it works. */
  usageEveryMs?: number;
  /** More of Codex's own settings, as `-c key=value` pairs: tests name a stand-in provider. */
  settings?: string[];
}

export function codexBin(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  return MAC_APP_BINS.find((path) => existsSync(path)) ?? 'codex';
}

const webFlag = (chat: NonNullable<ExecuteInput['chat']>, lock?: string[] | null) =>
  `web_search="${lock && chat.pages === 'all' ? 'live' : 'cached'}"`;

/** For an answer to somebody else: it reads the work and writes nothing but notes for itself. */
function readingLock(workdir: string, readDirs: string[], tmp: string): CodeLock {
  const notes = join(tmp, 'notes');
  mkdirSync(notes, { recursive: true });
  return { read: [workdir, ...readDirs], write: [notes], keep: [], reading: true };
}

/** An app server that waits, with the chat it knows. */
class KeptCodex {
  constructor(
    readonly program: LineProgram,
    readonly sessionId: string,
    readonly model: string | undefined,
    readonly locked: boolean,
  ) {}
  get gone() {
    return this.program.gone;
  }
  stop = () => this.program.stop();
  busy = () => this.program.busy();
}

export class CodexExecExecutor implements Executor {
  readonly name = 'codex-exec';
  /** This installed version does not know the settings for thinking and effort. */
  private plain = false;
  private waiting = new WarmPrograms<KeptCodex>();
  readonly own: OwnCodex;
  chats = () => new CodexChats(() => codexBin(this.opts.bin), this.opts.settings);
  constructor(private opts: CodexExecutorOptions = {}) {
    this.own = new OwnCodex(() => codexBin(opts.bin), opts.settings);
  }

  close = async () => {
    await Promise.all([this.waiting.close(), this.own.close()]);
  };

  /** Its own lock is tried before every answer, and its commands never run without one. */
  locksCode = () => Promise.resolve(true);

  /** Its commands read, so only where the lock holds are they kept to what they may read. */
  closes = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-codex-'));
    try {
      const lock = readingLock(dir, [], dir);
      return !!(await heldCodexLock(codexBin(this.opts.bin), lock, dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  draws = (signal: AbortSignal) => codexDraws(codexBin(this.opts.bin), signal);

  models = async (signal: AbortSignal) => {
    const models = await readCodexModels(codexBin(this.opts.bin), { signal });
    return models && withDefault(models, this.opts.model);
  };

  args(
    input: Pick<
      ExecuteInput,
      | 'prompt'
      | 'sessionId'
      | 'workdir'
      | 'readOnly'
      | 'model'
      | 'effort'
      | 'onLive'
      | 'images'
      | 'chat'
      | 'closed'
    >,
    schemaFile: string,
    lastFile: string,
    /** The lock for a chat's code, when it was tried and holds. */
    lock?: string[] | null,
  ): string[] {
    const model = input.model ?? this.opts.model;
    const common = [
      // Takes several values, so another option has to follow, never the prompt.
      ...(input.images ?? []).flatMap((f) => ['--image', f]),
      '--json',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--output-schema',
      schemaFile,
      '-o',
      lastFile,
      ...(model ? ['-m', model] : []),
      ...(input.effort && !this.plain ? ['-c', `model_reasoning_effort="${input.effort}"`] : []),
      ...(input.onLive && !this.plain ? ['-c', 'model_reasoning_summary="auto"'] : []),
      // Pages themselves only where its commands cannot read what is private; else the provider's
      // own copies of them.
      ...(input.chat && !this.plain
        ? [
            ...['-c', webFlag(input.chat, lock)],
            // It could not say where the picture is.
            ...['-c', 'features.image_generation=false'],
          ]
        : []),
      ...(input.closed
        ? ['-c', 'web_search="disabled"', '-c', 'features.image_generation=false']
        : []),
    ];
    // Working directory and sandbox go before "resume" (per the non-interactive mode docs).
    const scope = [
      '-C',
      input.workdir,
      ...(this.opts.settings ?? []),
      ...(lock
        ? [...lock, '-c', 'approval_policy="never"']
        : [
            '--sandbox',
            input.readOnly ? 'read-only' : 'workspace-write',
            ...(input.chat ? ['--add-dir', input.chat.out] : []),
          ]),
    ];
    return input.sessionId
      ? ['exec', ...scope, 'resume', input.sessionId, ...common, input.prompt]
      : ['exec', ...scope, ...common, input.prompt];
  }

  usage = (signal: AbortSignal) =>
    readCodexUsage(codexBin(this.opts.bin), { cwd: tmpdir(), signal });

  /** Now and every minute, one question at a time. Returns how to end it. */
  private watchUsage({ onUsage }: ExecuteInput): () => void {
    if (!onUsage) return () => {};
    const ac = new AbortController();
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      // Not in the folder of the answer: Codex reads settings where it starts, and those there may
      // have been written by the answer itself. This program is not held to what that one may do.
      const usage = await this.usage(ac.signal);
      asking = false;
      if (usage && !ac.signal.aborted) onUsage(usage);
    };
    void ask();
    const timer = setInterval(() => void ask(), this.opts.usageEveryMs ?? 60_000);
    timer.unref();
    return () => {
      clearInterval(timer);
      ac.abort();
    };
  }

  async execute(input: ExecuteInput): Promise<ExecuteResult> {
    const tmp = mkdtempSync(join(tmpdir(), 'ycs-codex-'));
    const schemaFile = join(tmp, 'schema.json');
    const lastFile = join(tmp, 'last.json');
    const schema = outputSchema(input.review, true, input.plan);
    writeFileSync(schemaFile, JSON.stringify(schema));
    let sessionId = input.sessionId;
    let spent: RunUsage | undefined;
    const errors: string[] = [];
    let lastAgentMessage: string | undefined;
    const soFar = new AnswerSoFar();
    const model = input.model ?? this.opts.model;
    // Its events do not name the model, so this is the one it was told to use.
    if (model) input.onModel?.(model);
    const bin = codexBin(this.opts.bin);
    const code = input.closed
      ? readingLock(input.workdir, input.readDirs ?? [], tmp)
      : input.chat?.code;
    const root = (input.closed ?? input.chat)?.root;
    const flags = code ? codexLock(code, root!, bin) : null;
    const { warm } = input;
    // Pictures and files of the message go with it either way.
    const keyOf = (lock: string[] | null) =>
      JSON.stringify([lock, input.workdir, model, input.chat, this.opts.settings, warm?.context]);
    const kept = warm ? await this.waiting.take(warm, keyOf(flags)) : null;
    // The one that waits was started under this lock, which was tried then.
    const lock = !flags
      ? null
      : kept
        ? kept.locked
          ? flags
          : null
        : await heldCodexLock(bin, code!, root!, flags);
    if (input.closed && !lock) {
      rmSync(tmp, { recursive: true, force: true });
      throw new ExecutorError('unavailable', 'this computer cannot keep Codex to what it may read');
    }
    const stopWatching = this.watchUsage(input);
    const timeoutMs = this.opts.timeoutMs ?? 15 * 60_000;
    const did = (item: CodexItem) => {
      const steps = codexSteps(item, input);
      for (const s of steps) soFar.step(s.kind, s.text);
      if (steps.length) input.onLive?.(soFar.now);
    };
    const failure = (text: string, known?: string) => {
      const c = classifyProviderError(text);
      const kind = known === 'usageLimitExceeded' ? 'usage_limit' : c.kind;
      return new ExecutorError(
        kind,
        text.slice(0, 300),
        c.retryAfterSeconds,
        kind === 'usage_limit' && isModelLimitText(text, model)
          ? 'limit'
          : input.model && kind === 'error' && (known === 'modelNotFound' || isUnknownModel(text))
            ? 'unknown'
            : undefined,
      );
    };
    const answer = (raw: string | undefined): ExecuteResult => {
      if (!raw) throw new ExecutorError('bad_output', 'Codex returned no final message');
      let output;
      try {
        output = parseOutput(raw);
      } catch (e) {
        if (e instanceof ExecutorError) throw e;
        throw new ExecutorError('bad_output', 'Codex did not return JSON matching the run schema');
      }
      return {
        provider: this.name,
        ...(sessionId ? { sessionId } : {}),
        output,
      };
    };
    try {
      const app = input.chat && !this.plain;
      if (kept && !app) await kept.stop();
      const a =
        app &&
        (await answerFromCodexApp(bin, input, soFar, {
          lock,
          flags: [
            ...(this.opts.settings ?? []),
            ...['-c', webFlag(input.chat!, lock)],
            ...(input.chat!.draws ? [] : ['-c', 'features.image_generation=false']),
          ],
          schema,
          model,
          timeoutMs,
          env: code ? codeEnv() : {},
          ...(kept
            ? {
                program: {
                  program: kept.program,
                  sessionId: kept.sessionId,
                  model: kept.model,
                  prompt: warm!.prompt,
                },
              }
            : {}),
          ...(warm
            ? {
                keep: async (program: LineProgram, id: string, used: string | undefined) => {
                  const p = new KeptCodex(program, id, used, !!lock);
                  // Nothing that it started may still run when its files are read.
                  await this.waiting.keep(warm.chatId, keyOf(lock ?? flags), input.run.id, p);
                  return true;
                },
              }
            : {}),
          onItem: (item) => did({ ...item, type: EXEC_NAMES[item.type as string] ?? 'other' }),
        }));
      if (a) {
        sessionId = a.sessionId;
        if (a.error) throw failure(a.error.text, a.error.kind);
        return answer(a.text);
      }
      const r = await runProcess(bin, this.args(input, schemaFile, lastFile, lock), {
        ...(code ? { env: codeEnv() } : {}),
        cwd: input.workdir,
        signal: input.signal,
        timeoutMs,
        onStdoutLine: (line) => {
          let ev: {
            type?: string;
            thread_id?: string;
            message?: string;
            error?: { message?: string };
            item?: CodexItem;
          };
          try {
            ev = JSON.parse(line);
          } catch {
            return;
          }
          if (ev.type === 'thread.started' && ev.thread_id) {
            sessionId = ev.thread_id;
            input.onSession?.(ev.thread_id);
          } else if (ev.type === 'turn.completed') {
            // What went wrong on the way was made good: it reconnected.
            errors.length = 0;
            spent = spentTogether(spent, spentByCodex((ev as { usage?: unknown }).usage));
            if (spent) input.onSpent?.(spent);
          } else if (ev.type === 'turn.failed' || ev.type === 'error') {
            errors.push(ev.error?.message ?? ev.message ?? JSON.stringify(ev).slice(0, 300));
          } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
            lastAgentMessage = ev.item.text;
          } else if (ev.type === 'item.completed' && ev.item?.type === 'reasoning') {
            // A step at a time. The answer itself only comes whole.
            if (typeof ev.item.text === 'string') soFar.think(ev.item.text);
            input.onLive?.(soFar.now);
          } else if (ev.type === 'item.completed' && ev.item) {
            did(ev.item);
          }
        },
      });
      if (r.code !== 0 || errors.length) {
        // turn.failed and error usually repeat the same message; stderr only when there is none.
        const unique = [...new Set(errors)];
        const text =
          (unique.length ? unique.join(' ') : r.stderr).slice(0, 2000) ||
          `codex exited with code ${r.code}`;
        if (!this.plain && !unique.length && !sessionId && isUnknownOption(text)) {
          this.plain = true;
          return await this.execute(input);
        }
        throw failure(text);
      }
      let raw = lastAgentMessage;
      try {
        const { readFileSync } = await import('node:fs');
        raw = readFileSync(lastFile, 'utf8') || raw;
      } catch {
        /* fall back to the streamed message */
      }
      return answer(raw);
    } finally {
      stopWatching();
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
