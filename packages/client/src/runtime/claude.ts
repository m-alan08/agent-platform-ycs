/**
 * Managed runs on the developer's own Claude Code, headless (`claude -p`), with the developer's own
 * saved login on the developer's own machine. No API key is read or required. Restricted mode: no
 * command execution or web tools, file tools confined to the scratch directory, user settings,
 * hooks and MCP servers not loaded. See docs/runtime.md ("Provider policy").
 */
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
  outputSchema,
  classifyProviderError,
  parseOutput,
  runProcess,
} from './executor';
import { usageFromClaudeEvent } from './usage';

export interface ClaudeExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
}

export class ClaudeHeadlessExecutor implements Executor {
  readonly name = 'claude-headless';
  constructor(private opts: ClaudeExecutorOptions = {}) {}

  args(
    input: Pick<ExecuteInput, 'prompt' | 'sessionId' | 'readOnly' | 'review' | 'plan'>,
  ): string[] {
    return [
      '-p',
      input.prompt,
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
      // No command execution in any mode; reviews get no write tools at all.
      input.readOnly ? 'Read,Glob,Grep' : 'Read,Write,Edit,Glob,Grep',
      '--permission-mode',
      input.readOnly ? 'default' : 'acceptEdits',
      ...(this.opts.model ? ['--model', this.opts.model] : []),
      ...(input.sessionId ? ['--resume', input.sessionId] : []),
    ];
  }

  async execute(input: ExecuteInput): Promise<ExecuteResult> {
    type ResultEvent = {
      type?: string;
      subtype?: string;
      is_error?: boolean;
      result?: string;
      session_id?: string;
      structured_output?: unknown;
    };
    let res: ResultEvent | null = null;
    let announced = false;
    const r = await runProcess(this.opts.bin ?? 'claude', this.args(input), {
      cwd: input.workdir,
      signal: input.signal,
      timeoutMs: this.opts.timeoutMs ?? 15 * 60_000,
      onStdoutLine: (line) => {
        let ev: ResultEvent;
        try {
          ev = JSON.parse(line);
        } catch {
          return;
        }
        if (ev.session_id && !announced) {
          announced = true;
          input.onSession?.(ev.session_id);
        }
        if (ev.type === 'result') res = ev;
        const usage = input.onUsage && usageFromClaudeEvent(ev);
        if (usage) input.onUsage!(usage);
      },
    });
    res = res as ResultEvent | null;
    if (!res || r.code !== 0 || res.is_error) {
      const text = [res?.result, res?.subtype, r.stderr, res ? '' : r.stdout]
        .filter(Boolean)
        .join(' ')
        .slice(0, 2000);
      const c = classifyProviderError(text || `claude exited with code ${r.code}`);
      throw new ExecutorError(
        c.kind,
        text.slice(0, 300) || `claude exited with code ${r.code}`,
        c.retryAfterSeconds,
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
