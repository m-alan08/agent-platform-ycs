/**
 * Managed runs on the developer's own Claude Code, headless (`claude -p`), with the developer's own
 * saved login on the developer's own machine. No API key is read or required. Restricted mode: no
 * command execution or web tools, file tools confined to the scratch directory, user settings,
 * hooks and MCP servers not loaded. See docs/runtime.md ("Provider policy").
 */
import { type AnswerStep, ModelId } from '@ycs/protocol';
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  type ProcResult,
  ExecutorError,
  outputSchema,
  classifyProviderError,
  isUnknownModel,
  isUnknownOption,
  parseOutput,
  spentByClaude,
  runProcess,
  shortPath,
} from './executor';
import { AnswerSoFar } from './live';
import { ClaudeChats } from './follow/claude';
import { OwnClaude } from './own/claude';
import { canLockIn, claudeLock, codeEnv } from './sandbox';
import { readClaudeModels, withDefault } from './models';
import { LineProgram, type Warm, WarmPrograms } from './warm';
import { isModelLimitText, isModelWindow, readClaudeUsage, usageFromClaudeEvent } from './usage';

interface StreamPart {
  type?: string;
  content_block?: { type?: string; name?: string };
  delta?: { type?: string; thinking?: unknown; partial_json?: unknown };
}

/** Thinking, and the answer, which is written as the input of a tool. True when there is more. */
function readPart(soFar: AnswerSoFar, p: StreamPart | undefined): boolean {
  if (p?.type === 'content_block_start') {
    if (p.content_block?.type === 'thinking') soFar.think('');
    if (p.content_block?.type === 'tool_use') {
      soFar.writing = p.content_block.name === 'StructuredOutput';
      if (soFar.writing) soFar.startAnswer();
    }
    return p.content_block?.type === 'thinking';
  }
  if (p?.type !== 'content_block_delta') return false;
  if (p.delta?.type === 'thinking_delta' && typeof p.delta.thinking === 'string') {
    soFar.think(p.delta.thinking, true);
    return true;
  }
  if (soFar.writing && p.delta?.type === 'input_json_delta') {
    if (typeof p.delta.partial_json !== 'string') return false;
    soFar.answer(p.delta.partial_json);
    return true;
  }
  return false;
}

/** What it did, from the tools it used. Reading is not worth a line. */
export function stepsOf(
  content: unknown,
  { workdir, chat }: Pick<ExecuteInput, 'workdir' | 'chat'>,
): AnswerStep[] {
  if (!Array.isArray(content)) return [];
  type Use = { type?: string; name?: string; input?: Record<string, unknown> };
  return (content as Use[]).flatMap(({ type, name, input = {} }): AnswerStep[] => {
    if (type !== 'tool_use') return [];
    const get = (k: string) => (typeof input[k] === 'string' ? input[k] : '');
    if (name === 'WebSearch') return [{ kind: 'search', text: get('query') }];
    if (name === 'WebFetch') return [{ kind: 'page', text: get('url') }];
    if (name === 'Bash') return [{ kind: 'code', text: get('description') || get('command') }];
    if (name === 'Write' || name === 'Edit') {
      return [{ kind: 'file', text: shortPath(get('file_path'), workdir, chat) }];
    }
    return [];
  });
}

export interface ClaudeExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
}

/**
 * The names this computer answers to. A list of names is no lock: another address in 127.0.0.0/8 or
 * a name that somebody points here is not on it. It keeps the plain ways shut.
 */
const LOOPBACK = [
  ...['localhost', 'localhost.', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback'],
  ...['127.0.0.1', '127.1', '127.0.1', '0.0.0.0', '0', '[::1]', '::1', '[::]', '::'],
  ...['[::ffff:127.0.0.1]', '::ffff:127.0.0.1'],
];

export class ClaudeHeadlessExecutor implements Executor {
  readonly name = 'claude-headless';
  /** This installed version does not know the options for thinking, effort and live text. */
  private plain = false;
  private waiting = new WarmPrograms();
  readonly own: OwnClaude;
  chats = () => new ClaudeChats(() => this.opts.bin ?? 'claude');
  constructor(private opts: ClaudeExecutorOptions = {}) {
    this.own = new OwnClaude(() => opts.bin ?? 'claude');
  }

  locksCode = () => canLockIn();
  /** Its restricted mode reads only the folders it is given. */
  closes = () => Promise.resolve(true);

  models = async (signal: AbortSignal) => {
    const models = await readClaudeModels(this.opts.bin ?? 'claude', { signal });
    return models && withDefault(models, this.opts.model);
  };

  usage = (signal: AbortSignal) => readClaudeUsage(this.opts.bin ?? 'claude', { signal });

  args(
    input: Pick<
      ExecuteInput,
      | 'prompt'
      | 'sessionId'
      | 'readOnly'
      | 'review'
      | 'plan'
      | 'model'
      | 'effort'
      | 'onLive'
      | 'readDirs'
      | 'chat'
      | 'warm'
    >,
  ): string[] {
    const model = input.model ?? this.opts.model;
    const { chat } = input;
    return [
      '-p',
      // A chat's comes over stdin, and so can the next one.
      ...(input.warm ? ['--input-format', 'stream-json'] : [input.prompt]),
      // stream-json reports the session id in its first (init) event, so a worker that dies
      // mid-run has already checkpointed a session to resume.
      '--output-format',
      'stream-json',
      '--verbose',
      '--json-schema',
      JSON.stringify(outputSchema(input.review, false, input.plan)),
      '--restricted',
      '--strict-mcp-config',
      '--tools',
      // No command execution and no web outside a chat; reviews get no write tools at all.
      [
        ...(input.readOnly ? ['Read,Glob,Grep'] : ['Read,Write,Edit,Glob,Grep']),
        ...(chat ? ['WebSearch,WebFetch'] : []),
        ...(chat?.code ? ['Bash'] : []),
      ].join(','),
      ...(chat
        ? [
            '--allowedTools',
            [
              'WebSearch',
              ...(chat.pages === 'all'
                ? ['WebFetch']
                : chat.pages.map((h) => `WebFetch(domain:${h})`)),
            ].join(','),
            // Programs on this computer answer there, our own server too.
            '--disallowedTools',
            LOOPBACK.map((h) => `WebFetch(domain:${h})`).join(','),
          ]
        : []),
      // Commands are allowed only by the lock itself: an app that does not know it runs none.
      ...(chat?.code ? ['--settings', JSON.stringify(claudeLock(chat.code, chat.root))] : []),
      '--permission-mode',
      input.readOnly ? 'default' : 'acceptEdits',
      ...(input.readDirs ?? []).flatMap((d) => ['--add-dir', d]),
      ...(model ? ['--model', model] : []),
      ...(input.effort && !this.plain ? ['--effort', input.effort] : []),
      // Left out by default in this mode. What comes is the provider's summary of the thinking.
      ...(input.onLive && !this.plain
        ? ['--thinking-display', 'summarized', '--include-partial-messages']
        : []),
      ...(input.sessionId ? ['--resume', input.sessionId] : []),
    ];
  }

  close = async () => {
    await Promise.all([this.waiting.close(), this.own.close()]);
  };

  /** A chat: its waiting program gets only the new message, a new one the whole chat. */
  private async converse(
    bin: string,
    input: ExecuteInput,
    warm: Warm,
    timeoutMs: number,
    { env }: { env?: Record<string, string> },
    /** True: that was the answer. */
    onEvent: (ev: Record<string, unknown>) => boolean,
  ): Promise<ProcResult> {
    const rest = { ...input };
    delete rest.sessionId;
    const key = JSON.stringify([this.args(rest), input.workdir, env, warm.context]);
    const known = await this.waiting.take(warm, key);
    if (input.signal.aborted) {
      await known?.stop();
      throw new ExecutorError('cancelled', 'cancelled before start');
    }
    const program =
      known ??
      new LineProgram(bin, this.args(input), { cwd: input.workdir, ...(env ? { env } : {}) }, 5000);
    let heard = false;
    const text = known ? warm.prompt : input.prompt;
    const r = await program.talk<{ ok: boolean }>(
      { signal: input.signal, timeoutMs },
      (send) =>
        send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }),
      (ev) => {
        heard ||= ev.type === 'stream_event' || ev.type === 'assistant';
        const ok = onEvent(ev);
        return ev.type === 'result' ? { ok } : undefined;
      },
    );
    if ('value' in r && r.value.ok) {
      // Nothing that it started may still run when its files are read.
      await this.waiting.keep(warm.chatId, key, input.run.id, program);
      return { code: 0, stdout: '', stderr: '' };
    }
    await program.stop();
    if ('value' in r) return { code: 1, stdout: '', stderr: program.stderr };
    if (r.why === 'cancelled') throw new ExecutorError('cancelled', 'cancelled');
    if (r.why === 'timeout')
      throw new ExecutorError('error', `timed out after ${Math.round(timeoutMs / 1000)}s`);
    // It died while it waited, or before it said anything: nobody needs to notice.
    if (known && !heard)
      return this.converse(bin, input, warm, timeoutMs, env ? { env } : {}, onEvent);
    if (program.error)
      throw new ExecutorError(
        program.error.code === 'ENOENT' ? 'unavailable' : 'error',
        `${bin}: ${program.error.message}`,
      );
    return { code: program.code ?? 1, stdout: '', stderr: program.stderr };
  }

  async execute(input: ExecuteInput): Promise<ExecuteResult> {
    type ResultEvent = {
      type?: string;
      subtype?: string;
      is_error?: boolean;
      result?: string;
      session_id?: string;
      structured_output?: unknown;
      parent_tool_use_id?: string | null;
      message?: { model?: unknown; content?: unknown };
      event?: StreamPart;
      rate_limit_info?: { status?: unknown; rateLimitType?: unknown };
    };
    const soFar = new AnswerSoFar();
    let parts = false;
    let model = input.model ?? this.opts.model;
    let modelRanOut = false;
    const onAnswer = (ev: ResultEvent) => {
      if (ev.parent_tool_use_id) return; // a helper's, not the answer
      if (ev.type === 'stream_event') {
        parts = true;
        if (readPart(soFar, ev.event)) input.onLive?.(soFar.now);
      } else if (ev.type === 'assistant') {
        const steps = stepsOf(ev.message?.content, input);
        for (const s of steps) soFar.step(s.kind, s.text);
        if (steps.length) input.onLive?.(soFar.now);
        const m = ModelId.safeParse(ev.message?.model).data; // "<synthetic>" is no model
        if (m) input.onModel?.((model = m));
        if (parts || !Array.isArray(ev.message?.content)) return;
        for (const b of ev.message.content as Array<{ type?: string; thinking?: unknown }>)
          if (b?.type === 'thinking' && typeof b.thinking === 'string') soFar.think(b.thinking);
        input.onLive?.(soFar.now);
      }
    };
    let res: ResultEvent | null = null;
    let announced = false;
    const bin = this.opts.bin ?? 'claude';
    const timeoutMs = this.opts.timeoutMs ?? 15 * 60_000;
    const env = input.chat?.code ? { env: codeEnv() } : {};
    const onEvent = (ev: ResultEvent) => {
      if (ev.session_id && !announced) {
        announced = true;
        input.onSession?.(ev.session_id);
      }
      if (ev.type === 'result') {
        res = ev;
        const spent = spentByClaude(ev, !input.warm);
        if (spent) input.onSpent?.(spent);
      }
      onAnswer(ev);
      if (ev.type === 'rate_limit_event')
        modelRanOut =
          ev.rate_limit_info?.status === 'rejected' &&
          isModelWindow(ev.rate_limit_info.rateLimitType, model);
      const usage = input.onUsage && usageFromClaudeEvent(ev, model);
      if (usage) input.onUsage!(usage);
    };
    const r = input.warm
      ? await this.converse(bin, input, input.warm, timeoutMs, env, (ev) => {
          onEvent(ev as ResultEvent);
          return ev.type === 'result' && !(ev as ResultEvent).is_error;
        })
      : await runProcess(bin, this.args(input), {
          cwd: input.workdir,
          signal: input.signal,
          timeoutMs,
          ...env,
          onStdoutLine: (line) => {
            try {
              onEvent(JSON.parse(line) as ResultEvent);
            } catch (e) {
              if (!(e instanceof SyntaxError)) throw e;
            }
          },
        });
    res = res as ResultEvent | null;
    if (!res || r.code !== 0 || res.is_error) {
      const text = [res?.result, res?.subtype, r.stderr, res ? '' : r.stdout]
        .filter(Boolean)
        .join(' ')
        .slice(0, 2000);
      if (!res && !this.plain && isUnknownOption(r.stderr)) {
        this.plain = true;
        return this.execute(input);
      }
      const c = classifyProviderError(text || `claude exited with code ${r.code}`);
      throw new ExecutorError(
        c.kind,
        text.slice(0, 300) || `claude exited with code ${r.code}`,
        c.retryAfterSeconds,
        c.kind === 'usage_limit' && (modelRanOut || isModelLimitText(text, model))
          ? 'limit'
          : input.model && c.kind === 'error' && isUnknownModel(text)
            ? 'unknown'
            : undefined,
      );
    }
    const raw = res.structured_output ?? res.result;
    let output;
    try {
      output = parseOutput(raw);
    } catch (e) {
      if (e instanceof ExecutorError) throw e;
      throw new ExecutorError('bad_output', 'Claude did not return JSON matching the run schema');
    }
    return {
      provider: this.name,
      ...(res.session_id ? { sessionId: res.session_id } : {}),
      output,
    };
  }
}
