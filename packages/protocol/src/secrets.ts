/**
 * Defense-in-depth credential detection. The primary privacy control is the allowlisted,
 * strictly-typed schema (we never accept raw transcripts or file contents). This scanner
 * catches credentials pasted into free-text fields (message bodies, notes, commands).
 *
 * Shared so adapters can pre-scan before sending; the server always re-checks.
 */
// Boundaries (1.7.1). `\b` treats "_" as part of a word, so `\b` before a prefix let
// "LABEL_ycs_a_…" through, and `\b` after a class without "_" let "ghp_…_suffix" through (Codex's
// finding). Now: distinctive prefixes (ycs_, ghp_, github_pat_, sk-ant-, xox?-, AIza) match
// anywhere. Short or common prefixes (AKIA, sk-, sk_live_, eyJ) only need no letter or digit to run
// into them, where an escape sequence such as a literal "\n" counts as a boundary (S); and no
// letter or digit may run on past a fixed-length token's end (E).
const S = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))`;
const E = '(?![A-Za-z0-9])';
// A private key, not only its first line: up to the matching end line (not across another key), or,
// when the end is missing (cut output), over the key lines that follow. Lines may carry a diff
// prefix, and line ends may be written as a literal "\n".
const KEY = String.raw`(?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----`;
const PEM =
  `-----BEGIN ${KEY}` +
  `(?:(?:(?!-----BEGIN )[\\s\\S]){0,16000}?-----END ${KEY}` +
  String.raw`|(?:(?:\s|\\[nr]|[-+>|])*[A-Za-z0-9+/=]{40,})*)`;
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'private_key', re: new RegExp(PEM) },
  { name: 'aws_access_key', re: new RegExp(`${S}(?:AKIA|ASIA)[0-9A-Z]{16}${E}`) },
  {
    name: 'github_token',
    re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/,
  },
  // YCS credentials (human, agent) and invite codes: distinctive prefixes, matched anywhere.
  { name: 'ycs_token', re: /ycs_[ha]_[A-Za-z0-9_-]{20,}/ },
  { name: 'ycs_invite', re: /ycs_inv_[A-Za-z0-9_-]{16,}/ },
  { name: 'anthropic_key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'openai_key', re: new RegExp(`${S}sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}`) },
  { name: 'slack_token', re: /xox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: 'stripe_key', re: new RegExp(`${S}[sr]k_(?:live|test)_[A-Za-z0-9]{20,}`) },
  { name: 'google_api_key', re: /AIza[0-9A-Za-z_-]{35}/ },
  {
    name: 'jwt',
    re: new RegExp(`${S}eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}`),
  },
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

const CUT = '[truncated]';

/**
 * At most `max` characters from the end of `text`, safe to store (1.7.1). Redaction runs on the
 * whole text first. The window is then cut, and the possibly partial word at the cut is dropped
 * entirely and replaced by a label, so no fragment of a credential survives; the label's length
 * is reserved, so the result never exceeds `max`.
 */
export function redactedTail(text: string, max: number): string {
  const red = redactSecrets(text).text;
  if (red.length <= max) return red;
  const window = red.slice(-(max - CUT.length));
  const ws = window.search(/\s/);
  return ws < 0 ? CUT : CUT + window.slice(ws);
}

/** At most `max` characters from the start of `text`, with the same guarantees (diffs). */
export function redactedHead(text: string, max: number): string {
  const red = redactSecrets(text).text;
  if (red.length <= max) return red;
  const window = red.slice(0, max - CUT.length);
  const m = /\s(?=\S*$)/.exec(window);
  return m ? window.slice(0, m.index + 1) + CUT : CUT;
}
