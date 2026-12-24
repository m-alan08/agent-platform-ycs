/**
 * (1.14.0) Which model of an AI answers. The list is the provider's own, reported by the person's
 * worker. When one model runs out and the plan has not, the next in the provider's order goes on;
 * one that costs extra is only ever used because a person said so.
 */
import {
  type AiModel,
  type ModelPick,
  ReportModelsRequest,
  USAGE_ASSUMED_WINDOW_MS,
} from '@ycs/protocol';
import { type Ctx, currentPrincipal, doc, forbidden, iso } from '@ycs/storage';
import { getAgent } from './agents';
import { itWorks } from './working';

export function reportModels(ctx: Ctx, agentId: string, input: unknown): { ok: true } {
  const req = ReportModelsRequest.parse(input);
  const agent = getAgent(ctx, agentId);
  const p = currentPrincipal();
  if (p && (p.kind === 'agent' ? p.agentId !== agentId : p.developerId !== agent.developerId))
    throw forbidden('only the agent itself or its developer can report its models');
  const seen = new Set<string>();
  const models = req.models.filter((m) => !seen.has(m.id) && seen.add(m.id));
  ctx.db.run(
    'INSERT INTO agent_models (agent_id, doc) VALUES (?, ?) ON CONFLICT(agent_id) DO UPDATE SET doc = excluded.doc',
    agentId,
    JSON.stringify(models),
  );
  itWorks(ctx, agentId);
  return { ok: true };
}

/** Undefined when its worker never said. */
export function modelsOf(ctx: Ctx, agentId: string): AiModel[] | undefined {
  const models = doc<AiModel[]>(
    ctx.db.get('SELECT doc FROM agent_models WHERE agent_id = ?', agentId),
  );
  return models?.length ? models : undefined;
}

/** Two names for the same model share its limit. */
const real = (m: AiModel) => m.resolved ?? m.id;

function limitsOf(ctx: Ctx, agentId: string): Map<string, string> {
  return new Map(
    ctx.db
      .all<{ model: string; until: string }>(
        'SELECT model, until FROM agent_model_limits WHERE agent_id = ? AND until > ?',
        agentId,
        iso(ctx),
      )
      .map((l) => [l.model, l.until]),
  );
}

export function modelsWithLimits(ctx: Ctx, agentId: string) {
  const limits = limitsOf(ctx, agentId);
  return modelsOf(ctx, agentId)?.map((m) => {
    const limitedUntil = limits.get(real(m));
    return { ...m, ...(limitedUntil ? { limitedUntil } : {}) };
  });
}

const chosenIn = (models: AiModel[], id: string | undefined) =>
  models.find((m) => m.id === id) ?? models.find((m) => m.isDefault);

/** One model ran out, the plan did not. `used` is the run's model; absent means the default. */
export function limitModel(
  ctx: Ctx,
  agentId: string,
  used: string | undefined,
  until: string | undefined,
): void {
  const m = chosenIn(modelsOf(ctx, agentId) ?? [], used);
  if (!m) return;
  ctx.db.run(
    `INSERT INTO agent_model_limits (agent_id, model, until) VALUES (?, ?, ?)
     ON CONFLICT(agent_id, model) DO UPDATE SET until = excluded.until`,
    agentId,
    real(m),
    until ?? new Date(ctx.now().getTime() + USAGE_ASSUMED_WINDOW_MS).toISOString(),
  );
}

/**
 * The person's pick while it has room, or else the next one after it. Null when none is left.
 * Without a list, or a pick that is still on it, the app decides (`{}`).
 */
export function chooseModel(
  ctx: Ctx,
  agentId: string,
  pick: ModelPick | undefined,
): { model?: string; effort?: string } | null {
  const models = modelsOf(ctx, agentId);
  if (!models) return {};
  const limits = limitsOf(ctx, agentId);
  const picked = models.find((m) => m.id === pick?.model && (!m.extraCost || !!pick.extraCostOk));
  const wanted = picked ?? models.find((m) => m.isDefault);
  if (!wanted || !limits.has(real(wanted)))
    return picked ? { model: picked.id, ...effortFor(picked, pick) } : {};
  const at = models.indexOf(wanted);
  const next = [...models.slice(at + 1), ...models.slice(0, at)].find(
    (m) => !m.extraCost && !limits.has(real(m)),
  );
  return next ? { model: next.id, ...effortFor(next, pick) } : null;
}

const effortFor = (m: AiModel, pick: ModelPick | undefined) =>
  pick?.effort && m.efforts.includes(pick.effort) ? { effort: pick.effort } : {};

/** What people call it: the list's name, or the id of one that is not on it (any more). */
export function modelName(ctx: Ctx, agentId: string, id: string | undefined): string | undefined {
  const models = modelsOf(ctx, agentId) ?? [];
  const m = models.find((x) => x.id === id) ?? models.find((x) => id && x.resolved === id);
  if (!m) return id;
  // "Default" says nothing: the same model usually has a name of its own.
  return (models.find((x) => !x.isDefault && real(x) === real(m)) ?? m).name;
}

/** The same for a run that was given none: the app's default. */
export const modelNameOfRun = (ctx: Ctx, agentId: string, id: string | undefined) =>
  modelName(ctx, agentId, id ?? modelsOf(ctx, agentId)?.find((m) => m.isDefault)?.id);
