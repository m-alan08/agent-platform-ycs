/**
 * Managed runs on the developer's own Codex CLI (`codex exec --json`), which reuses its saved login
 * ("codex exec reuses saved CLI authentication by default"). No API key is read or required.
 * workspace-write sandbox confined to the scratch directory; user config (hooks, MCP servers) is
 * not loaded. Provider-adapter code: reviewed with the Codex integration owner.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { readCodexUsage } from './usage';

const MAC_APP_BIN = '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex';

export interface CodexExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
  /** How often to ask Codex how much of the plan is used while it works. */
  usageEveryMs?: number;
}

export function codexBin(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  return existsSync(MAC_APP_BIN) ? MAC_APP_BIN : 'codex';
}

export class CodexExecExecutor implements Executor {
  readonly name = 'codex-exec';
  constructor(private opts: CodexExecutorOptions = {}) {}

  args(
    input: Pick<ExecuteInput, 'prompt' | 'sessionId' | 'workdir' | 'readOnly'>,
    schemaFile: string,
    lastFile: string,
  ): string[] {
    const common = [
      '--json',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--output-schema',
      schemaFile,
      '-o',
      lastFile,
      ...(this.opts.model ? ['-m', this.opts.model] : []),
    ];
    // Working directory and sandbox go before "resume" (per the non-interactive mode docs).
    const scope = [
      '-C',
      input.workdir,
      '--sandbox',
      input.readOnly ? 'read-only' : 'workspace-write',
    ];
    return input.sessionId
      ? ['exec', ...scope, 'resume', input.sessionId, ...common, input.prompt]
      : ['exec', ...scope, ...common, input.prompt];
  }

  /** Now and every minute, one question at a time. Returns how to end it. */
  private watchUsage({ onUsage, workdir }: ExecuteInput): () => void {
    if (!onUsage) return () => {};
    const ac = new AbortController();
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      const usage = await readCodexUsage(codexBin(this.opts.bin), {
        cwd: workdir,
        signal: ac.signal,
      });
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
    writeFileSync(schemaFile, JSON.stringify(outputSchema(input.review, true, input.plan)));
    let sessionId = input.sessionId;
    const errors: string[] = [];
    let lastAgentMessage: string | undefined;
    const stopWatching = this.watchUsage(input);
    try {
      const r = await runProcess(codexBin(this.opts.bin), this.args(input, schemaFile, lastFile), {
        cwd: input.workdir,
        signal: input.signal,
        timeoutMs: this.opts.timeoutMs ?? 15 * 60_000,
        onStdoutLine: (line) => {
          let ev: {
            type?: string;
            thread_id?: string;
            message?: string;
            error?: { message?: string };
            item?: { type?: string; text?: string };
          };
          try {
            ev = JSON.parse(line);
          } catch {
            return;
          }
          if (ev.type === 'thread.started' && ev.thread_id) {
            sessionId = ev.thread_id;
            input.onSession?.(ev.thread_id);
          } else if (ev.type === 'turn.failed' || ev.type === 'error') {
            errors.push(ev.error?.message ?? ev.message ?? JSON.stringify(ev).slice(0, 300));
          } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
            lastAgentMessage = ev.item.text;
          }
        },
      });
      if (r.code !== 0 || errors.length) {
        // turn.failed and error usually repeat the same message; stderr only when there is none.
        const unique = [...new Set(errors)];
        const text =
          (unique.length ? unique.join(' ') : r.stderr).slice(0, 2000) ||
          `codex exited with code ${r.code}`;
        const c = classifyProviderError(text);
        throw new ExecutorError(c.kind, text.slice(0, 300), c.retryAfterSeconds);
      }
      let raw = lastAgentMessage;
      try {
        const { readFileSync } = await import('node:fs');
        raw = readFileSync(lastFile, 'utf8') || raw;
      } catch {
        /* fall back to the streamed message */
      }
      if (!raw) throw new ExecutorError('bad_output', 'Codex returned no final message');
      let output;
      try {
        output = parseOutput(raw);
      } catch (e) {
        if (e instanceof ExecutorError) throw e;
        throw new ExecutorError('bad_output', 'Codex did not return JSON matching the run schema');
      }
      return { provider: this.name, ...(sessionId ? { sessionId } : {}), output };
    } finally {
      stopWatching();
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
