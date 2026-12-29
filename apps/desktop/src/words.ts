/**
 * What was said, with the names of programming as they are written. One listener writes good sentences and knows no
 * names ("use effect"), the other knows the names that it was told of and little else: where they stand at the
 * same place, the name wins.
 */

/** Said by many who write programs. The names of the chat and its repository come on top. */
export const TERMS = [
  ...[
    'pull request',
    'OAuth',
    'localhost',
    'JSON',
    'YAML',
    'regex',
    'README',
    'changelog',
    'npm',
    'pnpm',
  ],
  ...[
    'TypeScript',
    'JavaScript',
    'GitHub',
    'GitLab',
    'vitest',
    'Playwright',
    'useEffect',
    'useState',
  ],
  ...[
    'Next.js',
    'Node.js',
    'PostgreSQL',
    'SQLite',
    'Supabase',
    'Tailwind',
    'webhook',
    'middleware',
  ],
  ...[
    'API',
    'CLI',
    'CSS',
    'HTML',
    'SQL',
    'URL',
    'UUID',
    'async',
    'await',
    'enum',
    'Docker',
    'Kubernetes',
  ],
  ...['Claude', 'ChatGPT', 'Codex', 'Gemini', 'Agentycs', 'Vercel', 'Railway'],
];

/** How they are heard, where that means nothing else. */
const HEARD: Array<[RegExp, string]> = [
  [/\bpool request(s?)\b/gi, 'pull request$1'],
  [/\b(?:v|vee|vi) ?tests?\b(?! drive)/gi, 'vitest'],
  [/\btype script\b/gi, 'TypeScript'],
  [/\bjava script\b/gi, 'JavaScript'],
  [/\b(?:git|get) ?hub\b/gi, 'GitHub'],
  [/\bu ?u ?i ?d(s?)\b/gi, 'UUID$1'],
  [/\bweb (?:book|hook)(s?)\b/gi, 'webhook$1'],
  [/\bused? state\b(?= (?:with|hook|in|instead|and))/gi, 'useState'],
  [
    /\b(?:o|oh)[ -]?(?:auth|off)\b(?= (?:call|token|flow|login|sign|scope|app|provider|client|server))/gi,
    'OAuth',
  ],
  [/\bwealth cal(?:l)?[ -]?back(s?)\b/gi, 'OAuth callback$1'],
  [/\b(?:doctor|jocker|docket|dock her) (container|image|compose|file)(s?)\b/gi, 'Docker $1$2'],
  [/\bpost[ -]?(?:g|q)[\w-]*[ -](?:sql|s q l|l)\b|\bpost[ -]?g[\w-]* rescue\b/gi, 'PostgreSQL'],
  [
    /\bj[ -]sun\b|\bjason\b(?= (?:file|object|response|body|format|string|data|schema)\b)/gi,
    'JSON',
  ],
  [/\bwe[bd][ -]hook(s?)\b/gi, 'webhook$1'],
  [/\b(with|through|by|via) (?:o|oh)[ -]?(?:off|auth|often)\b/gi, '$1 OAuth'],
  [/\b(run|use|with) (?:in |and |an )?p\.?m\.? install\b/gi, '$1 npm install'],
  [/\blocal (?:list|hust)\b(?= (?:and|in|on|at)\b)/gi, 'localhost'],
  [/\bwithin PM\b(?= (?:and|or|then|to|in)\b|[.,;:!?]|$)/g, 'with npm'],
  [/\b(replace|call|import|a|an) used? steak\b/gi, '$1 useState'],
  [/\blocal host\b/gi, 'localhost'],
  [/\b(on|to|at|from|the|with) locke(?:l|lh|lf|h)?(?:ist|ost|urst)\b/gi, '$1 localhost'],
  [/\ba rejects\b/gi, 'a regex'],
  [/\breg ?ex(es)?\b|\bregx\b/gi, 'regex$1'],
  [/\bp ?n ?p ?m\b/gi, 'pnpm'],
  [/\bn ?p ?m\b/gi, 'npm'],
  [/\bj-?(?:song|son)\b/gi, 'JSON'],
  [/\bnext(?: dot |\.| )js\b/gi, 'Next.js'],
  [/\bnode(?: dot |\.| )js\b/gi, 'Node.js'],
  [/\b(the|a|an|our|my|your|this|and) read[, ]+me\b/gi, '$1 README'],
  [/\b(the|a|our|my|your|this) change log\b/gi, '$1 changelog'],
];

/** After one of these somebody means a name, not the words it is made of. */
const CODE =
  /^(?:function|method|variable|hook|component|class|file|constant|const|type|interface|call|calls|called|rename|import|export|module|test|a|an|the|to)$/i;
const NAMED =
  /^(?:function|method|variable|hook|component|class|file|constant|const|type|interface|call|calls|called|rename|import|export|module)$/i;

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
interface Word {
  text: string;
  bare: string;
  /** With the space before it. */
  from: number;
  to: number;
}
const wordsOf = (s: string): Word[] =>
  [...s.matchAll(/[^\s]+/g)].map((m) => ({
    text: m[0],
    bare: letters(m[0]),
    from: m.index,
    to: m.index + m[0].length,
  }));

/** 1: the same letters. */
export function alike(a: string, b: string): number {
  if (!a || !b) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++)
      next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (a[i] === b[j] ? 0 : 1)));
    row = next;
  }
  return 1 - row.at(-1)! / Math.max(a.length, b.length);
}

/** A name written as one word, but said as several. */
const isJoined = (name: string) => !/\s/.test(name) && /[a-z][A-Z]|[._/-]/.test(name);

/** Puts `name` in place of these words, and leaves what stands around them. */
function put(text: string, words: Word[], i: number, n: number, name: string): string {
  const [first, last] = [words[i]!, words[i + n - 1]!];
  const before = /^[("'“‘[]*/.exec(first.text)![0];
  const after = /[.,;:!?)"'”’\]]*$/.exec(last.text)![0];
  return text.slice(0, first.from) + before + name + after + text.slice(last.to);
}

/** `run end.ts` → `run-end.ts`, `get user` → `getUser` where a name is meant. */
function join(text: string, names: string[]): string {
  let now = text;
  for (const name of names) {
    if (!isJoined(name)) continue;
    const want = letters(name);
    if (want.length < 4) continue;
    const isFile = /\.\w{1,5}$/.test(name);
    for (let i = 0, words = wordsOf(now); i < words.length; i++) {
      let have = '';
      for (let n = 1; n <= 6 && i + n <= words.length; n++) {
        have += words[i + n - 1]!.bare.replace(/^dot$/, isFile ? '' : 'dot');
        if (have.length > want.length) break;
        // A sentence ends between them.
        if (n > 1 && /[.!?]$/.test(words[i + n - 2]!.text)) break;
        if (have !== want) continue;
        const said = [words[i - 1], words[i - 2], words[i - 3]].some(
          (w) => w && NAMED.test(w.bare),
        );
        const together = [words[i - 1], words[i - 2]].some((w) => w && CODE.test(w.bare));
        if (n > 1 && !isFile && !said && !(together && /use[A-Z]/.test(name))) break;
        now = put(now, words, i, n, name);
        words = wordsOf(now);
        break;
      }
    }
  }
  return now;
}

/** The names that the second listener heard, in place of what sounds like them. */
function take(text: string, second: string, names: string[]): string {
  let now = text;
  const heard = wordsOf(second);
  for (const name of names) {
    const want = letters(name);
    if (want.length < 3) continue;
    const parts = name.split(/\s+/).length;
    for (let h = 0; h + parts <= heard.length; h++) {
      if (
        heard
          .slice(h, h + parts)
          .map((w) => w.bare)
          .join('') !== want
      )
        continue;
      const words = wordsOf(now);
      // It is there already as often as it was heard.
      const count = (all: Word[], upTo: number) =>
        all.slice(0, upTo).filter(
          (_, i) =>
            all
              .slice(i, i + parts)
              .map((w) => w.bare)
              .join('') === want,
        ).length;
      if (count(words, words.length) > count(heard, h)) continue;
      const at = Math.round((h / heard.length) * words.length);
      const [before, after] = [heard[h - 1]?.bare, heard[h + parts]?.bare];
      let best: { i: number; n: number; how: number } | undefined;
      for (let i = Math.max(0, at - 3); i < Math.min(words.length, at + 4); i++)
        for (let n = 1; n <= 3 && i + n <= words.length; n++) {
          const how = alike(
            want,
            words
              .slice(i, i + n)
              .map((w) => w.bare)
              .join(''),
          );
          // Both heard the same words around it.
          const between =
            !!before && !!after && words[i - 1]?.bare === before && words[i + n]?.bare === after;
          const enough = between ? 0.4 : n > 1 ? 0.8 : 0.65;
          if (how >= enough && how > (best?.how ?? 0)) best = { i, n, how };
        }
      if (best) now = put(now, words, best.i, best.n, name);
    }
  }
  return now;
}

export function written(text: string, second = '', names: string[] = []): string {
  const all = [...new Set([...names, ...TERMS])];
  let now = text;
  for (const [said, right] of HEARD) now = now.replace(said, right);
  return join(take(now, second, all), all);
}
