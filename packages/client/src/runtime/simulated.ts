/**
 * Deterministic simulated provider for tests and demos. It is labelled "simulated" in every run
 * result and evidence record, and is never presented as a real agent.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AiModel, RunErrorKind, RunOutput } from '@ycs/protocol';
import type { UsageReading } from './usage';
import { type ExecuteInput, type ExecuteResult, type Executor, ExecutorError } from './executor';

interface SimFile {
  path: string;
  content: string;
}

/** What it shows on the way, like the real ones. */
interface SimLive {
  model?: string;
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
    }
  | {
      error: RunErrorKind;
      message?: string;
      retryAfterSeconds?: number;
      /** Of the model alone: see `ExecutorError.model`. */
      only?: 'limit' | 'unknown';
      writeFiles?: SimFile[];
    }
  | { hangMs: number; writeFiles?: SimFile[]; usage?: UsageReading };

/** Steps are consumed per attempt, in order; the last step repeats. */
export class SimulatedExecutor implements Executor {
  readonly name = 'simulated';
  calls: Array<{
    runId: string;
    sessionId?: string;
    prompt: string;
    model?: string;
    effort?: string;
    readDirs?: string[];
    images?: string[];
  }> = [];
  private i = 0;
  readonly models?: Executor['models'];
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
    });
    const sessionId = input.sessionId ?? `sim-${input.run.id}`;
    input.onSession?.(sessionId);
    const model = step.model ?? input.model;
    if (model) input.onModel?.(model);
    const { text = '', thinking = '' } = step;
    if (text || thinking) input.onLive?.(() => ({ text, thinking, thinkingSeconds: 3 }));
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
