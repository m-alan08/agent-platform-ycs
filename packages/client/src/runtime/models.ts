/**
 * (1.14.0) The models of a plan, as the provider's own app lists them. Neither question asks a model
 * anything, so nothing of the plan is used. Untrusted input: whatever does not fit is left out.
 */
import { tmpdir } from 'node:os';
import { type AiModel, EffortLevel, ModelId } from '@ycs/protocol';
import { type AskOptions, askCli, askCodex } from './ask';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const level = (v: unknown) => EffortLevel.safeParse(v).data;
const levels = (v: unknown) =>
  (Array.isArray(v) ? v : []).flatMap((x) => level(x) ?? []).slice(0, 10);

function tidy(list: unknown, read: (m: Record<string, unknown>) => AiModel | null): AiModel[] {
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : [])
    .flatMap((m) => (m && typeof m === 'object' ? (read(m as Record<string, unknown>) ?? []) : []))
    .filter((m) => ModelId.safeParse(m.id).success && !seen.has(m.id) && seen.add(m.id))
    .slice(0, 50);
}

export function modelsFromClaude(response: unknown): AiModel[] {
  return tidy((response as { models?: unknown } | null)?.models, (m) => {
    const id = str(m.value);
    const description = cut(str(m.description), 280);
    const resolved = ModelId.safeParse(m.resolvedModel).data;
    return {
      id,
      ...(resolved ? { resolved } : {}),
      name: cut(str(m.displayName) || id, 80) || '?',
      description,
      efforts: m.supportsEffort === false ? [] : levels(m.supportedEffortLevels),
      isDefault: id === 'default',
      // Its app says so in the description, and only there.
      extraCost: /usage credits/i.test(description),
    };
  });
}

export function modelsFromCodex(list: unknown): AiModel[] {
  return tidy(list, (m) => {
    if (m.hidden === true) return null;
    const id = str(m.model) || str(m.id);
    const description = cut(str(m.description), 280);
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts.map(
          (e) => (e as { reasoningEffort?: unknown })?.reasoningEffort,
        )
      : [];
    const defaultEffort = level(m.defaultReasoningEffort);
    return {
      id,
      name: cut(str(m.displayName) || id, 80) || '?',
      description,
      efforts: levels(efforts),
      ...(defaultEffort ? { defaultEffort } : {}),
      isDefault: m.isDefault === true,
      extraCost: /usage credits/i.test(description),
    };
  });
}

/** A worker started with its own `--model` uses that one when nothing is chosen. */
export function withDefault(models: AiModel[], own: string | undefined): AiModel[] {
  const mine = own && models.find((m) => m.id === own || m.resolved === own);
  if (!mine) return models;
  return models
    .filter((m) => m.id !== 'default' || m === mine)
    .map((m) => ({ ...m, isDefault: m === mine }));
}

/** Claude Code answers its SDK's `initialize`. The reply also names the account: not read. */
export const readClaudeModels = (bin: string, o: AskOptions): Promise<AiModel[] | null> =>
  askCli(
    bin,
    [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--restricted',
      '--strict-mcp-config',
    ],
    { cwd: tmpdir(), ...o },
    (send) =>
      send({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }),
    (m) =>
      m.type === 'control_response'
        ? modelsFromClaude((m.response as { response?: unknown } | undefined)?.response)
        : undefined,
  ).then((models) => (models?.length ? models : null));

/** Codex's app server lists them, page by page. */
export async function readCodexModels(bin: string, o: AskOptions): Promise<AiModel[] | null> {
  const all: unknown[] = [];
  const models = await askCodex(
    bin,
    { cwd: tmpdir(), ...o },
    { method: 'model/list', params: {} },
    (result, ask) => {
      const page = result as { data?: unknown; nextCursor?: unknown } | null | undefined;
      if (Array.isArray(page?.data)) all.push(...page.data);
      if (typeof page?.nextCursor === 'string' && page.nextCursor && all.length < 200) {
        ask({ method: 'model/list', params: { cursor: page.nextCursor } });
        return undefined;
      }
      return modelsFromCodex(all);
    },
  );
  return models?.length ? models : null;
}
