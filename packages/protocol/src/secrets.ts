/**
 * Defense-in-depth credential detection. The primary privacy control is the allowlisted,
 * strictly-typed schema (we never accept raw transcripts or file contents). This scanner
 * catches credentials pasted into free-text fields (message bodies, notes, commands).
 *
 * Shared so adapters can pre-scan before sending; the server always re-checks.
 */
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'private_key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    name: 'github_token',
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  },
  // YCS credentials (human, agent) and invite codes. No trailing \b: base64url may end in "-".
  { name: 'ycs_token', re: /\bycs_[ha]_[A-Za-z0-9_-]{20,}/ },
  { name: 'ycs_invite', re: /\bycs_inv_[A-Za-z0-9_-]{16,}/ },
  { name: 'anthropic_key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'openai_key', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/ },
  { name: 'slack_token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'stripe_key', re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    name: 'credential_assignment',
    re: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[^\s"']{8,}/i,
  },
  { name: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/ },
  { name: 'url_credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i },
];

export interface SecretFinding {
  type: string;
  index: number;
}

export function findSecrets(text: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  for (const { name, re } of PATTERNS) {
    const m = re.exec(text);
    if (m) out.push({ type: name, index: m.index });
  }
  return out;
}

export const containsSecret = (text: string) => findSecrets(text).length > 0;

export function redactSecrets(text: string): { text: string; redacted: boolean } {
  let redacted = false;
  let out = text;
  for (const { re } of PATTERNS) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    out = out.replace(global, () => {
      redacted = true;
      return '[REDACTED]';
    });
  }
  return { text: out, redacted };
}

/** Redact every string inside a JSON-like value (objects, arrays). Other values pass through. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value).text as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
    return out as T;
  }
  return value;
}

/**
 * The last `max` characters of `text`, safe to store: redacted on the whole text first, then cut,
 * and a word cut in half at the start is masked, so no fragment of a credential survives the cut.
 */
export function redactedTail(text: string, max: number): string {
  const red = redactSecrets(text).text;
  if (red.length <= max) return red;
  return red.slice(-max).replace(/^[^\s]+/, '[truncated]');
}
