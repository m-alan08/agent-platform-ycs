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
const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'aws_access_key', re: new RegExp(`${S}(?:AKIA|ASIA)[0-9A-Z]{16}${E}`) },
  {
    name: 'github_token',
    re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/,
  },
  // YCS credentials (human, agent, setup) and invite codes: distinctive prefixes, matched anywhere.
  { name: 'ycs_token', re: /ycs_[has]_[A-Za-z0-9_-]{20,}/ },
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
  { name: 'npm_token', re: /npm_[A-Za-z0-9]{36,}/ },
  { name: 'gitlab_token', re: new RegExp(`${S}gl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}`) },
  { name: 'huggingface_token', re: new RegExp(`${S}hf_[A-Za-z0-9]{30,}`) },
  { name: 'sendgrid_key', re: new RegExp(`${S}SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}`) },
  // A name that says credential, then a value (1.26.0). The name may be the end of a longer one
  // (DB_PASSWORD, dbPassword) or its start (SECRET_ACCESS_KEY), and may be quoted (JSON), so no
  // word boundary is asked for: `\b` is not one next to "_". Each part is bounded, so the time
  // stays linear in the text.
  {
    name: 'credential_assignment',
    re: /(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token)(?:[_-][A-Za-z0-9]{1,24}){0,3}["']?\s*[:=]\s*["']?[^\s"',}]{8,}/i,
  },
  // "token" alone is an ordinary word, so its value has to look generated: long, with a digit.
  {
    name: 'token_assignment',
    re: /token["']?\s*[:=]\s*["']?(?=[A-Za-z_.+/=-]{0,64}\d)[A-Za-z0-9_.+/=-]{16,}/i,
  },
  { name: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/ },
  { name: 'url_credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i },
];

const KEY_MARKER = /-----(BEGIN|END) (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----/g;
// A line end, possibly written out as "\n" and escaped any number of times (JSON inside JSON).
const LINE_END = /\r?\n|\r|(?<!\\)\\+[nr]/g;
const KEY_HEADER = /[A-Z][A-Za-z-]{2,20}: /;
/** Terminal colors, as such or written out in JSON or source text. */
// eslint-disable-next-line no-control-regex
const COLOR = /(?:\u001b|\\+(?:u001b|x1b|e|033))\[[0-9;]*m/gi;
/** Key text, wherever it is in a line: numbered, quoted, in color or followed by other text. */
const LONG_KEY_TEXT = /[A-Za-z0-9+/=]{40,}/g;
/** A short last line of key text, with at most a label before it and punctuation after it. */
const SHORT_KEY_TEXT = /^(?:.{0,80}[\s|:>+"'`-])?([A-Za-z0-9+/=]{1,39})(?![\w+/=]|[ \t]+\w)/;
const MAX_KEY = 16_000;
/** Lines without key text to look past: blank ones, headers, leftovers of quoting. */
const MAX_SKIPPED = 16;

interface Line {
  start: number;
  end: number;
}

function linesOf(text: string, start: number, end: number): Line[] {
  const out: Line[] = [];
  let at = start;
  for (const m of text.slice(start, end).matchAll(LINE_END)) {
    out.push({ start: at, end: start + m.index });
    at = start + m.index + m[0].length;
  }
  out.push({ start: at, end });
  return out;
}

/**
 * The key text in a line that starts (or, read backwards, ends) with it, give or take a label. Runs
 * of key characters with only punctuation between them ("line ends" turned into spaces, or a list
 * of quoted lines) belong together. Further text in a long line, such as one-line JSON, does not.
 */
function keyText(text: string, l: Line, backwards = false): Line | null {
  const groups: Line[] = [];
  for (const m of text.slice(l.start, l.end).matchAll(LONG_KEY_TEXT)) {
    const start = l.start + m.index;
    const last = groups.at(-1);
    if (last && start - last.end <= 8 && !/[A-Za-z0-9]/.test(text.slice(last.end, start)))
      last.end = start + m[0].length;
    else groups.push({ start, end: start + m[0].length });
  }
  const key = groups.at(backwards ? -1 : 0);
  if (!key) return null;
  return (backwards ? l.end - key.end : key.start - l.start) <= 200 ? key : null;
}

const plain = (text: string, l: Line) =>
  text.slice(l.start, Math.min(l.end, l.start + 400)).replace(COLOR, '');
/** Where in the line it is (not found when colors were removed from its middle). */
function within(text: string, l: Line, part: string): Line | null {
  const at = text.slice(l.start, l.end).indexOf(part);
  return at < 0 ? null : { start: l.start + at, end: l.start + at + part.length };
}
const isFiller = (s: string) => s.length <= 40 && !/[A-Za-z0-9]/.test(s.replace(/^\s*\d+/, ''));

/** Where key text that follows a begin marker stops, when the end marker is missing (cut output). */
function keyAfter(text: string, lines: Line[], from: number): number {
  let end = from;
  let passed = 0;
  let body = false;
  let headers = false;
  for (const l of lines) {
    const key = keyText(text, l);
    if (key) {
      end = key.end;
      body = true;
      passed = 0;
      continue;
    }
    const s = plain(text, l);
    const short = body ? SHORT_KEY_TEXT.exec(s)?.[1] : undefined;
    // The last line of the key, whole or cut. A word that merely follows the key is not one.
    if (short && (short.endsWith('=') || short.length >= 20))
      return within(text, l, short)?.end ?? l.end;
    if (!body && KEY_HEADER.test(s)) headers = true;
    // Between the headers and the key is a line that is blank but for a label.
    else if (!isFiller(s) && !(headers && !body && s.length <= 80)) break;
    if (++passed > MAX_SKIPPED) break;
  }
  return end;
}

/** Where key text that precedes an end marker starts, when the begin marker is missing. */
function keyBefore(text: string, lines: Line[], to: number): number {
  let start = to;
  let passed = 0;
  let body = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const key = keyText(text, l, true);
    if (key) {
      start = key.start;
      body = true;
      passed = 0;
      continue;
    }
    if (i === lines.length - 1) continue; // what precedes the marker on its own line
    if (++passed > MAX_SKIPPED) break;
    const s = plain(text, l);
    if (isFiller(s)) continue;
    const short = SHORT_KEY_TEXT.exec(s)?.[1];
    if (body || !short) break;
    if (short.length >= 16) start = within(text, l, short)?.start ?? l.start;
  }
  return start;
}

/**
 * Private keys, whole: from the begin marker to its end marker, or, when one of them was cut off,
 * the marker that is left and the key lines next to it. A begin marker alone counts as a key; an
 * end marker without key lines does not. Each stretch between two markers is read at most twice,
 * so the time is linear in the length of the text, which others choose.
 */
function privateKeys(text: string): Line[] {
  const marks = [...text.matchAll(KEY_MARKER)].map((m) => ({
    begin: m[1] === 'BEGIN',
    start: m.index,
    end: m.index + m[0].length,
  }));
  const out: Line[] = [];
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]!;
    const next = marks[i + 1];
    if (!m.begin) {
      // Not past the previous marker, nor into what was taken as the text after it.
      const from = Math.max(marks[i - 1]?.end ?? 0, out.at(-1)?.end ?? 0);
      const start = keyBefore(text, linesOf(text, from, m.start), m.start);
      if (start < m.start) out.push({ start, end: m.end });
    } else if (next && !next.begin && next.start - m.end <= MAX_KEY) {
      out.push({ start: m.start, end: next.end });
      i++;
    } else {
      const lines = linesOf(text, m.end, next?.start ?? text.length);
      out.push({ start: m.start, end: keyAfter(text, lines, m.end) });
    }
  }
  return out;
}

export interface SecretFinding {
  type: string;
  index: number;
}

export function findSecrets(text: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  const [key] = privateKeys(text);
  if (key) out.push({ type: 'private_key', index: key.start });
  for (const { name, re } of PATTERNS) {
    const m = re.exec(text);
    if (m) out.push({ type: name, index: m.index });
  }
  return out;
}

export const containsSecret = (text: string) => findSecrets(text).length > 0;

export function redactSecrets(text: string): { text: string; redacted: boolean } {
  const keys = privateKeys(text);
  let redacted = keys.length > 0;
  let out = '';
  let at = 0;
  for (const k of keys) {
    out += `${text.slice(at, k.start)}[REDACTED]`;
    at = k.end;
  }
  out += text.slice(at);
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

const SEG = String.raw`[^\/\\:\s\`'"<>()\[\]]+`;
const PATH_END = String.raw`[^\s\`'"<>()\[\]]*`;
// Not the middle of an address or of a longer path. `file://` may stand before it.
const NO_PATH_BEFORE = String.raw`(?:file:\/\/|(?<![\w./~-]))`;
const LOCAL_PATHS = new RegExp(
  [
    // Somebody's own folder on Windows, with either stroke.
    String.raw`(?<![\w])[A-Za-z]:[\\/]Users[\\/]${SEG}(?:[\\/]${PATH_END})?`,
    // On a Mac.
    String.raw`${NO_PATH_BEFORE}\/Users\/${SEG}(?:\/${PATH_END})?`,
    // On Linux, only what lies deep in it: "/home/pricing" is a page and "/home/node/app" a container.
    String.raw`${NO_PATH_BEFORE}\/home\/${SEG}\/${SEG}\/${PATH_END}`,
    // Where a Mac keeps what programs put aside, and where a run has its files on any computer.
    String.raw`${NO_PATH_BEFORE}(?:\/private)?\/var\/folders\/${PATH_END}`,
    String.raw`${NO_PATH_BEFORE}\/[^\s\`'"<>()\[\]]*\/ycs-runs\/${PATH_END}`,
  ].join('|'),
  'g',
);

/**
 * (1.27.0) A text for other people, without where things are on the computer it was written on:
 * such a path names its person and helps nobody else. The file's name stays.
 */
export function withoutLocalPaths(text: string): string {
  return text.replace(LOCAL_PATHS, (path) => {
    const end = /[.,;:!?]+$/.exec(path)?.[0] ?? '';
    const parts = path
      .slice(0, path.length - end.length)
      .split(/[\\/]/)
      .filter(Boolean);
    // Only the folder of the person: nothing of it is for others.
    const own = /^(?:(?:file:\/\/)?\/Users\/[^/]+\/?|[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]?)$/.test(
      path.slice(0, path.length - end.length),
    );
    return (own ? '~' : (parts.at(-1) ?? '~')) + end;
  });
}
