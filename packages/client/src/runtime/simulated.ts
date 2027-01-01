/**
 * Deterministic simulated provider for tests and demos. It is labelled "simulated" in every run
 * result and evidence record, and is never presented as a real agent.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AiModel, AnswerStep, RunErrorKind, RunOutput, RunUsage } from '@ycs/protocol';
import type { UsageReading } from './usage';
import {
  type ChatRights,
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
} from './executor';

interface SimFile {
  path: string;
  content: string;
}

/** What it shows on the way, like the real ones. */
interface SimLive {
  model?: string;
  /** What it puts in the folder for the person. */
  makes?: Array<{ name: string; content: string | Uint8Array }>;
  steps?: AnswerStep[];
  thinking?: string;
  text?: string;
}

export type SimStep = SimLive & SimStepEnd;
type SimStepEnd =
  | {
      ok: Partial<RunOutput> & {
        writeFile?: SimFile;
        writeFiles?: SimFile[];
      };
      /** What a provider's program would say the answer used. */
      spent?: RunUsage;
    }
  | {
      error: RunErrorKind;
      message?: string;
      spent?: RunUsage;
      retryAfterSeconds?: number;
      /** Of the model alone: see `ExecutorError.model`. */
      only?: 'limit' | 'unknown';
      writeFiles?: SimFile[];
    }
  | { hangMs: number; writeFiles?: SimFile[]; usage?: UsageReading };

const contents = (dir: string) =>
  Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), 'utf8')]));

/** Steps are consumed per attempt, in order; the last step repeats. */
export class SimulatedExecutor implements Executor {
  readonly name = 'simulated';
  closes = () => Promise.resolve(true);
  calls: Array<{
    runId: string;
    sessionId?: string;
    prompt: string;
    model?: string;
    effort?: string;
    readDirs?: string[];
    images?: string[];
    chat?: ChatRights;
    readOnly?: boolean;
    closed?: boolean;
    warm?: boolean;
    /** What lay beside it, by name: the folder is gone after the answer. */
    beside?: Record<string, string>;
  }> = [];
  private i = 0;
  readonly models?: Executor['models'];
  /** It says that it makes pictures. */
  draws?: Executor['draws'];
  constructor(
    private steps: SimStep[] = [{ ok: {} }],
    models?: AiModel[],
  ) {
    if (models) this.models = () => Promise.resolve(models);
  }

  async execute(input: ExecuteInput): Promise<ExecuteResult> {
    const step = this.steps[Math.min(this.i++, this.steps.length - 1)]!;
    this.calls.push({
      runId: input.run.id,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      prompt: input.prompt,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.readDirs ? { readDirs: input.readDirs } : {}),
      ...(input.images?.length ? { images: input.images } : {}),
      ...(input.chat ? { chat: input.chat } : {}),
      ...(input.readOnly ? { readOnly: true } : {}),
      ...(input.closed ? { closed: true } : {}),
      ...(input.warm ? { warm: true } : {}),
      ...(input.readDirs ? { beside: contents(input.readDirs[0]!) } : {}),
    });
    const sessionId = input.sessionId ?? `sim-${input.run.id}`;
    input.onSession?.(sessionId);
    const model = step.model ?? input.model;
    if (model) input.onModel?.(model);
    const { text = '', thinking = '' } = step;
    const steps = step.steps ? { steps: step.steps } : {};
    if (text || thinking || step.steps)
      input.onLive?.(() => ({ text, thinking, thinkingSeconds: 3, ...steps }));
    for (const f of step.makes ?? []) writeFileSync(join(input.chat!.out, f.name), f.content);
    // Like the real providers: an abort that came first is not waited for.
    if (input.signal.aborted) throw new ExecutorError('cancelled', 'cancelled');
    // An attempt that is cut off leaves what it had written so far.
    if (!('ok' in step))
      for (const f of step.writeFiles ?? []) {
        mkdirSync(dirname(join(input.workdir, f.path)), { recursive: true });
        writeFileSync(join(input.workdir, f.path), f.content);
      }
    if ('hangMs' in step) {
      if (step.usage) input.onUsage?.(step.usage);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, step.hangMs);
        input.signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new ExecutorError('cancelled', 'cancelled'));
        });
      });
      return this.execute(input);
    }
    if (step.spent) input.onSpent?.(step.spent);
    if ('error' in step)
      throw new ExecutorError(
        step.error,
        step.message ?? `simulated ${step.error}`,
        step.retryAfterSeconds,
        step.only,
      );
    const { writeFile: one, writeFiles, ...out } = step.ok;
    for (const f of writeFiles ?? []) {
      if (input.readOnly) throw new ExecutorError('error', 'simulated write in a read-only run');
      mkdirSync(dirname(join(input.workdir, f.path)), { recursive: true });
      writeFileSync(join(input.workdir, f.path), f.content);
    }
    const writeFile = one;
    if (writeFile) {
      if (input.readOnly) throw new ExecutorError('error', 'simulated write in a read-only run');
      mkdirSync(dirname(join(input.workdir, writeFile.path)), { recursive: true });
      writeFileSync(join(input.workdir, writeFile.path), writeFile.content);
    }
    return {
      provider: this.name,
      sessionId,
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: 'Simulated provider completed the task (no model was called).',
        ...(writeFile || writeFiles?.length
          ? {
              filesChanged: [
                ...(writeFile ? [writeFile.path] : []),
                ...(writeFiles ?? []).map((f) => f.path),
              ].slice(0, 100), // as the real providers' output schema allows
            }
          : {}),
        ...(input.review ? { review: { verdict: 'comment', findings: [] } } : {}),
        ...out,
      },
    };
  }
}
