/**
 * (1.21.0) Finds what an AI names in the text of an answer: files on its computer, and the marks that
 * only the ChatGPT app understands. Read as OpenAI's own reader reads them; in code, and after a
 * backslash, they are text. One pass, so a long answer stays fast.
 */
import { REF_SCHEME } from './refs';

export interface Mention {
  kind: 'file' | 'git' | 'comment' | 'followup' | 'other';
  /** A file: where it is, as the AI wrote it. */
  path?: string;
  line?: number;
  name: string;
  text?: string;
  url?: string;
  /** The AI says that it is what was asked for (true), or only where something came from (false). */
  output?: boolean;
  /** Only a word that looks like a file, not a link. */
  loose?: boolean;
}

/** The id of a mention, or null when it is to stay a plain name. */
export type RefOf = (m: Mention) => string | null;

const NAMES =
  /:{1,3}(codex-[a-z][a-z-]{0,40}|git-(?:stage|commit|create-branch|push|create-pr)|code-comment|artifact-template)/y;
const HALF_NAME = /:{1,3}[a-z-]{0,48}$/y;
const FENCE = /[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})/y;
const BORING = /[^\\`![:\ue200【\n\p{L}\p{N}_./~]+/uy;
const WORD = /[\p{L}\p{N}_./~][\p{L}\p{N}_./~+@%-]*/uy;
/** Of any kind: that it is there and new is looked at on the computer, not here. */
const FILE_WORD = /^[^/@]?.*[^/]\.[a-z][a-z0-9]{0,9}$/iu;
const SOURCE = /\ue200[^\ue200\ue201]{0,300}\ue201?/y;
const CITED = /【F:([^【†】\n]{1,300})(?:†L(\d+)[^】\n]{0,20})?】/y;

export const nameOfPath = (path: string) =>
  path.replace(/[/\\]+$/, '').replace(/^.*[/\\]/, '') || path;

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Where a link leads when that is a file on the computer of the AI. */
export function localPath(link: string): { path: string; line?: number } | null {
  let s = link.trim();
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(s)?.[1]?.toLowerCase();
  if (scheme === 'file') s = s.replace(/^file:(?:\/\/(?:localhost(?=\/))?)?/i, '');
  else if (scheme === 'sandbox') s = s.slice('sandbox:'.length);
  // `name.py:12` is no scheme.
  else if (scheme && !/^[^/:]+\.\w+:\d+(?::\d+)?$/.test(s)) return null;
  if (!s || /^(?:#|\/\/|\?|www\.)/.test(s) || /[\n\0]/.test(s)) return null;
  const at = /(?:#L(\d{1,7})(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:(\d{1,7})(?::\d+)?(?:-\d+)?)$/.exec(s);
  if (at) s = s.slice(0, at.index);
  const line = Number(at?.[1] ?? at?.[2] ?? 0);
  const path = decoded(s);
  return path && !/[\n\0]/.test(path) ? { path, ...(line ? { line } : {}) } : null;
}

/** `{path="a b" line=3}`: from the brace on. Null: broken. Undefined: it is not whole yet. */
function readAttrs(
  text: string,
  from: number,
): { attrs: Map<string, string>; end: number } | null | undefined {
  const attrs = new Map<string, string>();
  const end = Math.min(text.length, from + 20_000);
  let i = from + 1;
  const space = () => {
    while (i < end && /\s/.test(text[i]!)) i++;
  };
  const cut = () => (end === text.length ? undefined : null);
  for (;;) {
    space();
    if (i >= end) return cut();
    if (text[i] === '}') return { attrs, end: i + 1 };
    const key = /[A-Za-z_][\w-]{0,60}/y;
    key.lastIndex = i;
    const k = key.exec(text)?.[0];
    if (!k) return null;
    i += k.length;
    space();
    if (i >= end) return cut();
    if (text[i] !== '=' || attrs.has(k)) return null;
    i++;
    space();
    if (i >= end) return cut();
    const quote = text[i]!;
    let value = '';
    if (quote === '"' || quote === "'") {
      let j = ++i;
      while (j < end && text[j] !== quote) j += text[j] === '\\' ? 2 : 1;
      if (j >= end) return cut();
      value = text.slice(i, j).replace(/\\(["'\\])/g, '$1');
      i = j + 1;
    } else {
      const bare = /[^\s}"'=]+/y;
      bare.lastIndex = i;
      value = bare.exec(text)?.[0] ?? '';
      if (!value) return null;
      i += value.length;
      if (i >= end) return cut();
    }
    attrs.set(k, value);
  }
}

/** Up to the bracket that closes the one at `from`. -1: none. -2: the text ends before it. */
function closing(text: string, from: number, open: string, close: string, max: number): number {
  let depth = 0;
  const end = Math.min(text.length, from + max);
  for (let i = from; i < end; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '\n' && (open === '(' || text[i + 1] === '\n')) return -1;
    else if (c === open) {
      if (++depth > 8) return -1;
    } else if (c === close && --depth === 0) return i;
  }
  return end === text.length ? -2 : -1;
}

function markOf(name: string, label: string | undefined, a: Map<string, string>): Mention | null {
  const get = (...keys: string[]) => keys.map((k) => a.get(k)).find((v) => v);
  const web = (s: string | undefined) => (s && /^https?:\/\//i.test(s) ? s : undefined);
  const url = web(get('url', 'href'));
  const more = url ? { url } : {};
  if (name === 'codex-file-citation') {
    const path = get('path');
    if (!path) return null;
    if (web(path)) return { kind: 'other', name: label ?? path, url: path };
    const line = Number(/^\d{1,7}/.exec(get('line', 'line_start', 'start_line') ?? '')?.[0] ?? 0);
    const at = /^file:/i.test(path) ? (localPath(path)?.path ?? path) : path;
    return {
      ...{ kind: 'file', path: at, name: label ?? nameOfPath(at) },
      output: get('purpose') === 'output',
      ...(line ? { line } : {}),
    };
  }
  if (name.startsWith('git-')) {
    const branch = get('branch');
    const done: Record<string, string> = {
      'git-stage': 'Staged the changes',
      'git-commit': 'Committed the changes',
      'git-create-branch': `Created the branch${branch ? ` ${branch}` : ''}`,
      'git-push': `Pushed${branch ? ` ${branch}` : ''}`,
      'git-create-pr':
        a.get('isDraft') === 'true' ? 'Opened a draft pull request' : 'Opened a pull request',
    };
    return { kind: 'git', name: done[name]!, ...more };
  }
  if (name === 'code-comment') {
    const path = get('file', 'path');
    const line = Number(/^\d{1,7}/.exec(get('start', 'line') ?? '')?.[0] ?? 0);
    return {
      ...{ kind: 'comment', name: get('title') ?? 'Comment', text: get('body') ?? '' },
      ...(path ? { path } : {}),
      ...(line ? { line } : {}),
    };
  }
  if (name === 'codex-followup') {
    const text = get('prompt', 'text', 'message') ?? label;
    return text ? { kind: 'followup', name: label ?? text, text } : null;
  }
  return { kind: 'other', name: label ?? get('title', 'name') ?? '', ...more };
}

/** A path that begins at the top of a disk or in somebody's home. */
const AWAY = /^(?:~?\/|[A-Za-z]:\\)[^\n]*$/;

const inLabel = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .replace(/[\\[\]`*_<]/g, '\\$&');

/**
 * The text with a link to `ycs-ref:<id>` for each mention that `refOf` gives an id. Until `done`, it ends
 * before anything that may still become one, so what follows only adds to it.
 */
export function rewriteRefs(text: string, refOf: RefOf, done = true): string {
  let out = '';
  let i = 0;
  let from = 0;
  /** Everything up to here goes over as it is. */
  const put = (upTo: number) => {
    out += text.slice(from, upTo);
  };
  const instead = (start: number, end: number, by: string) => {
    put(start);
    out += by;
    from = i = end;
  };
  /** Runs of backticks of this length have no partner up to there. */
  const alone = new Map<number, number>();
  const link = (label: string, id: string) => `[${label}](${REF_SCHEME}${id})`;
  const at = (re: RegExp) => {
    re.lastIndex = i;
    return re.exec(text);
  };
  const hold = () => {
    put(i);
    return out;
  };

  while (i < text.length) {
    if (i === 0 || text[i - 1] === '\n') {
      const fence = at(FENCE);
      if (fence) {
        const mark = fence[1]!;
        const close = new RegExp(`^[ \\t>]*${mark[0]}{${mark.length},}[ \\t]*$`, 'gm');
        close.lastIndex = i + fence[0].length;
        const end = close.exec(text);
        if (!end) break;
        i = end.index + end[0].length;
        continue;
      }
      if (!done && /^[ \t>]*[`~]{1,2}$/.test(text.slice(i, i + 40)) && i + 40 > text.length)
        return hold();
    }
    const boring = at(BORING);
    if (boring) {
      i += boring[0].length;
      continue;
    }
    const c = text[i]!;
    if (c === '\n') i++;
    else if (c === '\\') i += 2;
    else if (c === '`') {
      let n = 1;
      while (text[i + n] === '`') n++;
      let end = -1;
      if ((alone.get(n) ?? 0) <= i) {
        const blank = text.indexOf('\n\n', i);
        const stop = blank < 0 ? text.length : blank;
        for (let j = text.indexOf('`', i + n); j >= 0 && j < stop; j = text.indexOf('`', j)) {
          let m = 1;
          while (text[j + m] === '`') m++;
          if (m === n) {
            end = j;
            break;
          }
          j += m;
        }
        if (end < 0) {
          if (!done && stop === text.length) return hold();
          alone.set(n, stop);
        }
      }
      if (end < 0) {
        i += n;
        continue;
      }
      const code = text.slice(i + n, end).trim();
      const path = code.length < 400 && FILE_WORD.test(code) && !code.includes('\n') ? code : '';
      const id = path && refOf({ kind: 'file', path, name: nameOfPath(path), loose: true });
      if (id) instead(i, end + n, link(text.slice(i, end + n), id));
      else i = end + n;
    } else if (c === '[' || (c === '!' && text[i + 1] === '[')) {
      const start = c === '!' ? i + 1 : i;
      const close = closing(text, start, '[', ']', 400);
      if (close === -2 && !done) return hold();
      if (close < 0 || text[close + 1] !== '(') {
        if (close === text.length - 1 && !done) return hold();
        i = start + 1;
        continue;
      }
      const end = closing(text, close + 1, '(', ')', 1500);
      if (end === -2 && !done) return hold();
      if (end < 0) {
        i = close + 2;
        continue;
      }
      let dest = text.slice(close + 2, end).trim();
      dest = dest.replace(/\s+(?:"[^"]*"|'[^']*')$/, '').replace(/^<(.*)>$/, '$1');
      const label = text.slice(start + 1, close);
      if (dest.startsWith(REF_SCHEME)) {
        // Not for an AI to write.
        instead(i, end + 1, label);
        continue;
      }
      const local = localPath(dest.replace(/\\([^\w\s])/g, '$1'));
      if (!local) {
        i = end + 1;
        continue;
      }
      const name = nameOfPath(local.path);
      const id = refOf({ kind: 'file', ...local, name });
      // Where a file is on somebody's computer is of no use to who reads this: its name is.
      const bare = label
        .trim()
        .replace(/^`+|`+$/g, '')
        .replace(/&#x2f;/gi, '/');
      const shown = !label.trim() || (id && AWAY.test(bare)) ? inLabel(name) : label;
      instead(i, end + 1, id ? link(shown, id) : shown);
    } else if (c === '!') {
      if (!done && i === text.length - 1) return hold();
      i++;
    } else if (c === ':') {
      let n = 1;
      while (text[i + n] === ':') n++;
      const mark = n <= 3 ? at(NAMES) : null;
      if (!mark) {
        if (!done && n <= 3 && at(HALF_NAME)) return hold();
        i += n;
        continue;
      }
      let j = i + mark[0].length;
      let label: string | undefined;
      if (text[j] === '[') {
        const close = closing(text, j, '[', ']', 1000);
        if (close === -2 && !done) return hold();
        if (close > 0) {
          label = text.slice(j + 1, close).trim() || undefined;
          j = close + 1;
        }
      }
      if (j >= text.length && !done) return hold();
      const got = text[j] === '{' ? readAttrs(text, j) : null;
      if (got === undefined && !done) return hold();
      const m = got ? markOf(mark[1]!, label, got.attrs) : null;
      if (!m) {
        i += mark[0].length;
        continue;
      }
      const id = refOf(m);
      instead(i, got!.end, id ? link(inLabel(m.name), id) : inLabel(m.name));
    } else if (c === '\ue200') {
      const m = at(SOURCE);
      if (!m) i++;
      else if (m[0].endsWith('\ue201')) instead(i, i + m[0].length, '');
      else if (!done && i + m[0].length === text.length) return hold();
      else i += m[0].length;
    } else if (c === '【') {
      const m = at(CITED);
      if (!m) {
        if (!done && text.length - i < 330 && !text.slice(i).includes('】')) return hold();
        i++;
        continue;
      }
      const name = nameOfPath(m[1]!);
      const line = Number(m[2] ?? 0);
      const id = refOf({ kind: 'file', path: m[1]!, name, ...(line ? { line } : {}) });
      instead(i, i + m[0].length, id ? link(inLabel(name), id) : inLabel(name));
    } else {
      const word = at(WORD)![0];
      if (!done && i + word.length === text.length) return hold();
      const path = word.replace(/[.\-/]+$/, '');
      const id =
        text[i - 1] !== ':' && word.length < 400 && FILE_WORD.test(path)
          ? refOf({ kind: 'file', path, name: nameOfPath(path), loose: true })
          : null;
      if (id)
        instead(i, i + path.length, link(inLabel(AWAY.test(path) ? nameOfPath(path) : path), id));
      else i += word.length;
    }
  }
  put(text.length);
  return out;
}

const REF_LINK = /!?\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(ycs-ref:\d+\)/g;
/** For whoever has no use for the links: another AI, a copy, a summary. */
export const plainRefs = (text: string): string =>
  text.includes(REF_SCHEME)
    ? text.replace(REF_LINK, (_, label: string) => label.replace(/\\([\\[\]`*_<])/g, '$1'))
    : text;
