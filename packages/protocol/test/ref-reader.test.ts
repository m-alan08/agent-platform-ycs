import { describe, expect, it } from 'vitest';
import { type Mention, localPath, plainRefs, rewriteRefs } from '../src/ref-reader';

const read = (text: string, take: (m: Mention) => boolean = (m) => !m.loose, done = true) => {
  const found: Mention[] = [];
  const out = rewriteRefs(text, (m) => (take(m) ? String(found.push(m)) : null), done);
  return { out, found };
};
const paths = (text: string) => read(text).found.map((m) => m.path);

describe('files that an AI names', () => {
  it('E1: the ChatGPT app’s own mark for a file', () => {
    const { out, found } = read(
      'I made the essay:\n\n:codex-file-citation{path="/private/tmp/world_war_ii_essay.pdf" purpose="output"}\n\nEnjoy.',
    );
    expect(out).toBe('I made the essay:\n\n[world\\_war\\_ii\\_essay.pdf](ycs-ref:1)\n\nEnjoy.');
    expect(found).toEqual([
      {
        ...{ kind: 'file', path: '/private/tmp/world_war_ii_essay.pdf', output: true },
        name: 'world_war_ii_essay.pdf',
      },
    ]);
  });

  it('E4: as OpenAI reads it: one to three colons, either quote, spaces, braces inside', () => {
    expect(
      paths(
        [
          "::codex-file-citation{ path = 'a b.pdf' }",
          ':::codex-file-citation{purpose="source" path="x}y.pdf"}',
          ':codex-file-citation[the file]{path=c.pdf}',
          ':codex-file-citation{path="say \\"hi\\".pdf"}',
        ].join('\n'),
      ),
    ).toEqual(['a b.pdf', 'x}y.pdf', 'c.pdf', 'say "hi".pdf']);
  });

  it.each([
    ['a code block', '```\n:codex-file-citation{path="a.pdf"}\n[a](/tmp/a.pdf)\n```\nand on'],
    ['a code block in a list', '- so:\n\n  ~~~md\n  [a](/tmp/a.pdf)\n  ~~~'],
    ['a longer fence with a shorter one in it', '````md\n```\n[a](/tmp/a.pdf)\n```\n````'],
    ['a code block that never ends', '```\n[a](/tmp/a.pdf)'],
    ['inline code', 'write `:codex-file-citation{path="a.pdf"}` or ``[a](/tmp/a.pdf) ` ``'],
    ['a backslash', '\\:codex-file-citation{path="a.pdf"} \\[a](/tmp/a.pdf)'],
    ['four colons', '::::codex-file-citation{path="a.pdf"}'],
    ['no path', ':codex-file-citation{purpose="output"}'],
    ['broken quotes', ':codex-file-citation{path="a.pdf} and so on'],
    ['the same key twice', ':codex-file-citation{path="a.pdf" path="b.pdf"}'],
    ['a web link', '[a](https://example.com/a.pdf) [b](mailto:a@b.c) [c](#top) [d](//x.y/z)'],
    ['a list of tasks', '- [ ] one\n- [x] two\n[1]: note'],
    ['times and ratios', 'At 12:30, 1:16.7, a::b, std::vector'],
  ])('E3: %s is text', (_, text) => {
    expect(read(text)).toEqual({ out: text, found: [] });
  });

  it('E7: links as Gemini writes them', () => {
    expect(
      paths(
        [
          'Renamed `old.txt` to [new name (final) ü.txt](file:///private/tmp/x/new%20name%20%28final%29%20%C3%BC.txt).',
          'See [data.csv](file:///w/data.csv#L2) and [the plan](file:///w/plan).',
          '![A chart](/Users/me/.gemini/antigravity-cli/brain/1/chart.png)',
          '| [a.csv](<out/a b.csv>) | [b](./b.html "title") |',
          '[c](/Users/me/My Files/c (1).pdf) [d](~/Desktop/d.pdf) [e](100%.pdf)',
          '[`src/a.ts:12`](src/a.ts:12) [x](sandbox:/mnt/data/x.xlsx) 【F:src/b.ts†L3-L9】',
        ].join('\n'),
      ),
    ).toEqual([
      '/private/tmp/x/new name (final) ü.txt',
      ...['/w/data.csv', '/w/plan', '/Users/me/.gemini/antigravity-cli/brain/1/chart.png'],
      ...['out/a b.csv', './b.html', '/Users/me/My Files/c (1).pdf', '~/Desktop/d.pdf'],
      ...['100%.pdf', 'src/a.ts', '/mnt/data/x.xlsx', 'src/b.ts'],
    ]);
    expect(localPath('/a/b.ts:12:4')).toEqual({ path: '/a/b.ts', line: 12 });
    expect(localPath('b.ts#L3-L9')).toEqual({ path: 'b.ts', line: 3 });
  });

  it('keeps the words of a link, and only them when it leads nowhere', () => {
    expect(read('**[the _tea_](/t.pdf)** and ![](/x/y_z.png)').out).toBe(
      '**[the _tea_](ycs-ref:1)** and [y\\_z.png](ycs-ref:2)',
    );
    expect(read('**[the _tea_](/t.pdf)**', () => false).out).toBe('**the _tea_**');
    expect(read('a [name](ycs-ref:7) of its own').out).toBe('a name of its own');
  });

  it('finds a file that is only a word, when there is such a file', () => {
    const made = (m: Mention) => m.path === 'tea.pdf' || m.path === '/tmp/x/My Tea.pdf';
    expect(
      read(
        'Saved as `tea.pdf`, tea.pdf, `/tmp/x/My Tea.pdf`. Not no.pdf or https://a.b/tea.pdf.',
        made,
      ).out,
    ).toBe(
      'Saved as [`tea.pdf`](ycs-ref:1), [tea.pdf](ycs-ref:2), [`/tmp/x/My Tea.pdf`](ycs-ref:3). Not no.pdf or https://a.b/tea.pdf.',
    );
  });
});

it('other marks of the ChatGPT app', () => {
  const { found, out } = read(
    [
      '::git-commit{cwd="/w"}',
      '::git-create-pr{cwd="/w" branch="b" url="https://github.com/a/b/pull/1" isDraft=true}',
      '::code-comment{title="[P1] Wrong" body="It is wrong" file="/w/a.ts" start=4 end=5}',
      ':codex-followup[Add tests]{prompt="Add tests for it"}',
      ':codex-inline-vis{title="A picture"}',
      ':codex-file-citation{path="https://docs.google.com/d/1"}',
      'Rain is wet\ue200cite\ue202turn0search1\ue201.',
    ].join('\n'),
  );
  expect(found).toMatchObject([
    { kind: 'git', name: 'Committed the changes' },
    { kind: 'git', name: 'Opened a draft pull request', url: 'https://github.com/a/b/pull/1' },
    { kind: 'comment', name: '[P1] Wrong', text: 'It is wrong', path: '/w/a.ts', line: 4 },
    { kind: 'followup', name: 'Add tests', text: 'Add tests for it' },
    { kind: 'other', name: 'A picture' },
    { kind: 'other', url: 'https://docs.google.com/d/1' },
  ]);
  expect(out).toContain('[\\[P1\\] Wrong](ycs-ref:3)');
  expect(out).toMatch(/Rain is wet\.$/);
  expect(plainRefs(out)).toContain('\n[P1] Wrong\n');
});

const ALL = `Here it is: \`tea.pdf\` and **[a (1).csv](file:///w/a%20%281%29.csv)**:

::codex-file-citation{path="/tmp/world war.pdf" purpose="output"}

| x | ![p](/w/p.png) |
|---|---|

\`\`\`md
[no](/tmp/no.pdf)
\`\`\`

- [ ] a [web](https://a.b/c_(d)) link, 【F:a.ts†L1】, ~~~ and \`\`x \` y\`\`: done. See /w/b.pdf.
`;
it('E2: what was shown while it is written only grows', () => {
  let before = '';
  for (let n = 1; n <= ALL.length; n++) {
    const { out } = read(ALL.slice(0, n), () => true, false);
    expect(out.startsWith(before), `${before.slice(-40)} | ${out.slice(-40)}`).toBe(true);
    expect(out).not.toMatch(/codex-file|file:\/\//);
    before = out;
  }
  expect(read(ALL, () => true).out.startsWith(before)).toBe(true);
  expect(read('See :codex-file-citation{path="/a').out).toBe('See :codex-file-citation{path="/a');
});

it.each([
  ':',
  '[',
  '![',
  '`',
  '`a``b',
  '[a](',
  ':codex-file-citation{',
  '【F:',
  '[ ](/a) ',
  '\\',
  '~',
  '\ue200',
])('E5: a hundred thousand of %j take no time', (one) => {
  const text = one.repeat(Math.ceil(100_000 / one.length));
  const began = performance.now();
  rewriteRefs(text, () => '1');
  rewriteRefs(text, () => '1', false);
  expect(performance.now() - began).toBeLessThan(400);
});
