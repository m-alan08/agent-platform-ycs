// Shared commit-message policy. Used by the local commit-msg hook and by CI.
// Rejects AI attribution trailers and AI-agent author identities.
// See docs/development.md#commit-attribution-policy.

const AI_NAMES =
  /(claude|anthropic|codex|openai|chatgpt|gpt-?\d|copilot|gemini|cursor\s*agent|devin|\bai\b|ai[- ]agent|llm)/i;

// Trailer keys that are never allowed, regardless of value.
const FORBIDDEN_TRAILER_KEYS = [
  /^generated[- ]by$/i,
  /^ai[- ]assisted[- ]by$/i,
  /^assisted[- ]by$/i,
  /^ai[- ]generated$/i,
  /^made[- ]with$/i,
  /^written[- ]by$/i,
];

// Trailer keys allowed in general, but not when the value names an AI system.
const IDENTITY_TRAILER_KEYS = [
  /^co-authored-by$/i,
  /^signed-off-by$/i,
  /^reviewed-by$/i,
  /^helped-by$/i,
];

// Free-text attribution banners some tools append to messages.
const FORBIDDEN_LINES = [
  /generated with \[?claude code\]?/i,
  /generated (with|by) (an? )?(ai|claude|codex|chatgpt|openai)/i,
  /🤖\s*generated/i,
  /noreply@anthropic\.com/i,
  /noreply@openai\.com/i,
];

/**
 * @param {string} message full commit message
 * @returns {string[]} list of violations (empty when compliant)
 */
export function checkCommitMessage(message) {
  const violations = [];
  const lines = message.split(/\r?\n/).filter((l) => !l.startsWith('#'));
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    for (const re of FORBIDDEN_LINES) {
      if (re.test(line)) violations.push(`AI attribution text is not allowed: "${line}"`);
    }
    const trailer = /^([A-Za-z][A-Za-z -]*[A-Za-z]):\s*(.+)$/.exec(line);
    if (!trailer) continue;
    const key = trailer[1].trim();
    const value = trailer[2].trim();
    if (FORBIDDEN_TRAILER_KEYS.some((re) => re.test(key))) {
      violations.push(`Trailer "${key}" is not allowed: "${line}"`);
      continue;
    }
    if (IDENTITY_TRAILER_KEYS.some((re) => re.test(key)) && AI_NAMES.test(value)) {
      violations.push(`Trailer "${key}" must not identify an AI agent: "${line}"`);
    }
  }
  return [...new Set(violations)];
}

/**
 * @param {string} name author/committer name
 * @param {string} email author/committer email
 */
export function checkIdentity(name, email) {
  const violations = [];
  if (AI_NAMES.test(name)) violations.push(`Git identity name looks like an AI agent: "${name}"`);
  if (/@(anthropic|openai)\.com$/i.test(email) || /noreply@(anthropic|openai)/i.test(email)) {
    violations.push(`Git identity email belongs to an AI provider: "${email}"`);
  }
  return violations;
}
