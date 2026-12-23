/**
 * The JSON Schemas handed to provider CLIs for structured output, generated from the contracts the
 * answer is then parsed with (`RunOutput`), so that an answer the provider's schema admits is one
 * the protocol accepts. Nothing here relaxes a contract: the answer is still parsed.
 *
 * Two things cannot be generated and are adapted here:
 * - Zod drops `refine` checks and `trim` from a JSON Schema, so paths and titles get a pattern. The
 *   path patterns are slightly narrower than the protocol (no "\" and no ":"), and use no
 *   lookaround, which providers refuse.
 * - Codex's strict mode wants every property listed in `required`, so an optional one also admits
 *   an "absent" value ("", 0 or []), which the executor removes before parsing.
 *
 * JSON Schema counts characters and Zod counts UTF-16 units, so a text at its length limit that
 * contains emoji can still be refused by the parse.
 */
import { z } from 'zod';
import { ClaimPath } from './claims';
import { RepoPath, Title } from './common';
import { ObjectivePlan } from './objectives';
import { RunOutput } from './runtime';

export interface ProviderSchema {
  type?: string;
  properties?: Record<string, ProviderSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: ProviderSchema;
  enum?: string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
}

/** Repository-relative: no leading "/" or "~", no drive, no ".." segment. `not` adds characters. */
const pathPattern = (not: string) => {
  const c = `[^/\\\\:${not}]`; // any character of a segment
  const d = `[^/\\\\:.${not}]`; // the same, but not "."
  const rest = `\\.(?:${d}${c}*)?|\\.\\.${c}+`; // segments that start with "."
  return `^(?:[^/\\\\:.~${not}]${c}*|${rest})(?:/+(?:${d}${c}*|${rest}))*/*$`;
};
const REPO_PATH = pathPattern('');
const CLAIM_PATH = pathPattern('*?[\\]{}');
/** One line that is not blank: the protocol trims a title and refuses an empty one. */
const TITLE = '^\\S.*$';

function generate(schema: z.ZodType): ProviderSchema {
  const { $schema: _, ...out } = z.toJSONSchema(schema, {
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema === RepoPath) jsonSchema.pattern = REPO_PATH;
      if (zodSchema === ClaimPath) jsonSchema.pattern = CLAIM_PATH;
      if (zodSchema === Title) jsonSchema.pattern = TITLE;
    },
  });
  return out as ProviderSchema;
}

/** The value that stands for "absent" where strict mode demands the property. */
function orAbsent(s: ProviderSchema): ProviderSchema {
  const { minLength: _l, minItems: _i, ...rest } = s;
  if (s.type === 'integer') return { ...rest, minimum: 0 };
  return s.pattern ? { ...rest, pattern: `^(?:|${s.pattern.slice(1, -1)})$` } : rest;
}

/** Every property required, as Codex's strict mode wants it. */
function strict(s: ProviderSchema): ProviderSchema {
  if (s.items) return { ...s, items: strict(s.items) };
  if (!s.properties) return s;
  const properties = Object.fromEntries(
    Object.entries(s.properties).map(([k, v]) => [
      k,
      s.required?.includes(k) ? strict(v) : orAbsent(strict(v)),
    ]),
  );
  return { ...s, properties, required: Object.keys(properties), additionalProperties: false };
}

const base = RunOutput.pick({ acknowledged: true, outcome: true, summary: true });
const work = RunOutput.omit({ review: true, plan: true });

/** Task and implement runs. */
export const OUTPUT_JSON_SCHEMA = generate(work);
export const STRICT_OUTPUT_JSON_SCHEMA = strict(OUTPUT_JSON_SCHEMA);
/** Review runs: verdict and findings, every key required for every provider. */
export const REVIEW_OUTPUT_JSON_SCHEMA = strict(
  generate(base.extend({ review: RunOutput.shape.review.unwrap() })),
);
/** Plan runs (1.9.0): the decomposition, every key required for every provider. */
export const PLAN_OUTPUT_JSON_SCHEMA = strict(generate(base.extend({ plan: ObjectivePlan })));
