/** What an AI writes in a chat as it is drawn there: formulas, notes, folded parts, few tags, files. */
import { describe, expect, it } from 'vitest';
import { createElement } from '../apps/dashboard/node_modules/react';
import { renderToStaticMarkup } from '../apps/dashboard/node_modules/react-dom/server';
import Markdown from '../apps/dashboard/node_modules/react-markdown';
import remarkGfm from '../apps/dashboard/node_modules/remark-gfm';
import remarkMath from '../apps/dashboard/node_modules/remark-math';
import type { ChatRef } from '../packages/protocol/src';
import {
  drawMarks,
  keepLineBreaks,
  placeFiles,
  prepare,
  refOf,
  safeUrl,
} from '../apps/dashboard/src/lib/chat-text';

/** As the chat reads it, drawn without its looks. */
const html = (text: string, live = false, refs?: ChatRef[]) =>
  renderToStaticMarkup(
    createElement(
      Markdown,
      {
        remarkPlugins: [
          remarkGfm,
          [remarkMath, { singleDollarTextMath: false }],
          drawMarks,
          keepLineBreaks,
          [placeFiles, refs],
        ],
        urlTransform: (url: string) => (refOf(url) !== undefined ? url : safeUrl(url)),
      } as object,
      prepare(text, live),
    ),
  ).replace(/\n/g, '');
const D = '$';

describe('formulas with one dollar', () => {
  it('are drawn when they cannot be money, code or a name of a shell', () => {
    for (const x of ['x', '5n', 'T = 5n + 10m', 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'])
      for (const [before, after] of [
        ['It is ', '.'],
        ['(', ')'],
        ['', ', so'],
        ['| ', ' | b |'],
        ['**', '**'],
      ])
        expect(prepare(before + D + x + D + after)).toBe(before + D + D + x + D + D + after);
    expect(prepare('costs $5 and a book $10, so $T = 5n + 10m$')).toBe(
      'costs $5 and a book $10, so $$T = 5n + 10m$$',
    );
    expect(prepare('$v \\text{ of the car}$')).toBe('$$v \\text{ of the car}$$');
    for (const text of [
      '$5 and $10',
      '$5-$10',
      'from $5/month or 10$ a day',
      'US$5 or US$6',
      '$HOME and $PATH',
      '$HOME/$USER/x',
      '$ x $',
      '\\$x\\$',
      '`$x$`',
      '```sh\necho $x$\n```',
      'https://a.example/?a=$b$',
      '[a](https://a.example/$b$)',
      '$a\nb$',
    ])
      expect(prepare(text)).toBe(text);
  });

  it('one that is being written waits, and money does not', () => {
    expect(prepare('so $E = mc', true)).toBe('so ');
    expect(prepare('so $E = mc^2$', true)).toBe('so $$E = mc^2$$');
    expect(prepare('it costs $5 and', true)).toBe('it costs $5 and');
    expect(prepare('so $E = mc')).toBe('so $E = mc');
  });
});

describe('notes and tags', () => {
  it('a note of GitHub has its kind, and any other quote stays one', () => {
    expect(html('> [!WARNING]\n> Be **careful**.\n>\n> Twice.')).toBe(
      '<blockquote data-note="warning"><p>Be <strong>careful</strong>.</p><p>Twice.</p></blockquote>',
    );
    expect(html('> [!tip]\n>\n> - a')).toContain('<blockquote data-note="tip"><ul>');
    for (const text of ['> [!OTHER]\n> x', '> [!NOTE] x', '> x'])
      expect(html(text)).not.toContain('data-note');
  });

  it('what folds is read like everything else, however it is written', () => {
    const folded = '<details><summary>More</summary><p>a <strong>b</strong></p></details>';
    for (const text of [
      '<details>\n<summary>More</summary>\n\na **b**\n\n</details>',
      '<details>\n<summary>More</summary>\na **b**\n</details>',
      '<details><summary>More</summary>a **b**</details>',
      '<DETAILS>\n  <summary>\n  More\n  </summary>\n\na **b**\n</DETAILS>',
    ]) {
      expect(html(text)).toBe(folded);
      expect(html(`x\n${text}\ny`)).toBe(`<p>x</p>${folded}<p>y</p>`);
    }
    expect(html('<details open>\n<summary>`c`</summary>\n\n```js\n<b>\n```\n</details>')).toBe(
      '<details open=""><summary><code>c</code></summary><pre><code class="language-js">&lt;b&gt;</code></pre></details>',
    );
    expect(html('<details>\n\nx\n\n</details>')).toBe(
      '<details><summary>Details</summary><p>x</p></details>',
    );
    expect(html('> <details>\n> <summary>A</summary>\n>\n> x\n> </details>')).toBe(
      '<blockquote><details><summary>A</summary><p>x</p></details></blockquote>',
    );
    const inner = '<details>\n<summary>B</summary>\nx\n</details>';
    expect(html(`<details>\n<summary>A</summary>\n\n${inner}\ny\n</details>\nz`)).toBe(
      '<details><summary>A</summary><details><summary>B</summary><p>x</p></details><p>y</p></details><p>z</p>',
    );
  });

  it('few tags are drawn, and everything else is text', () => {
    expect(html('H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd><br>end')).toBe(
      '<p>H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd><br/>end</p>',
    );
    expect(html('| a |\n|---|\n| b<br/>c |')).toContain('<td>b<br/>c</td>');
    for (const text of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      'a <b>b</b>',
      'a <sub onclick="x">b</sub>',
      'a <sub>b',
      'a b</kbd>',
      '<details ontoggle=alert(1)>\n\nx',
      '<iframe src="https://a.example"></iframe>',
      '<style>p{}</style>',
      'see </summary> there',
    ]) {
      const shown = html(text);
      expect(shown).not.toMatch(/<(?!\/?p>)/);
      const back = shown
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"');
      expect(back).toContain(text.split('\n')[0]!);
    }
  });

  it('other HTML is a paragraph like the ones around it', () => {
    expect(html('a\n\n<div>\nb\n</div>\n\nc')).toBe(
      '<p>a</p><p>&lt;div&gt;<br/>b<br/>&lt;/div&gt;</p><p>c</p>',
    );
  });

  it('nothing changes its looks while it is written', () => {
    const texts = [
      'See [the plan](https://a.example/x) and `code [x` now.',
      'So **this one** is H<sub>2</sub>O with <kbd>Page Up</kbd> and $E = m c^2$ in it.',
      '> [!NOTE]\n> Be careful.',
      '<details>\n<summary>More of it</summary>\n\nIn **here** it is.\n\n</details>\n\nAfter.',
    ];
    const plain = (s: string) => s.replace(/<[^>]*>|\$/g, '');
    for (const text of texts) {
      const whole = plain(html(text));
      for (let i = 0; i <= text.length; i++) {
        const now = text.slice(0, i);
        if ((now.match(/`/g)?.length ?? 0) % 2) continue; // code, as before
        const shown = plain(html(now, true));
        expect(whole.startsWith(shown), `${JSON.stringify(now)}: ${shown}`).toBe(true);
      }
    }
  });

  it('a long text of marks takes no time', () => {
    const start = Date.now();
    for (const s of ['[', '![', '<', '<details>', '$a', '$a b', '> ', '](', '**', '<sub>', '$$ '])
      for (const live of [true, false]) prepare(s.repeat(5_000), live);
    html('<sub>'.repeat(2_000));
    html('<details>\n'.repeat(200));
    expect(Date.now() - start).toBeLessThan(3_000);
  });
});

describe('files in an answer', () => {
  const file = (id: string, given = true): ChatRef => ({
    ...{ id, kind: 'file', name: `${id}.pdf`, state: 'coming' },
    ...(given ? { given } : {}),
  });
  const alone = (id: string, label = `${id}.pdf`) =>
    `<div><a href="ycs-ref:${id}" data-alone="true">${label}</a></div>`;

  it('one that stands alone has its place there, the others that are given come after the text', () => {
    expect(html('Here:\n\n[tea](ycs-ref:1)\n\nEnjoy.', false, [file('1')])).toBe(
      `<p>Here:</p>${alone('1', 'tea')}<p>Enjoy.</p>`,
    );
    const text = 'Made [a](ycs-ref:1) and **[b](ycs-ref:2)** from [c](ycs-ref:3).';
    const [a, b, c] = ['1', '2', '3'].map((id, i) => `<a href="ycs-ref:${id}">${'abc'[i]}</a>`);
    for (const live of [true, false])
      expect(html(text, live, [file('1'), file('2'), file('3', false)])).toBe(
        `<p>Made ${a} and <strong>${b}</strong> from ${c}.</p>${alone('1')}${alone('2')}`,
      );
  });

  it('each has one, and what is only named has none', () => {
    expect(html('[a](ycs-ref:1)\n\n[a](ycs-ref:1)', false, [file('1')])).toBe(
      `${alone('1', 'a')}<p><a href="ycs-ref:1">a</a></p>`,
    );
    expect(html('[a](ycs-ref:1)', false, [file('1', false)])).toBe(
      '<p><a href="ycs-ref:1">a</a></p>',
    );
    const table = '- [x] see [a](ycs-ref:1)\n\n| f |\n|---|\n| [b](ycs-ref:2) |';
    expect(html(table, false, [file('2')])).toContain(`</table>${alone('2')}`);
    expect(html('![p](ycs-ref:1)', false, [file('1')])).toContain(
      '<div><img src="ycs-ref:1" alt="p" data-alone="true"/></div>',
    );
  });

  it('a link to one opens nothing', () => {
    expect(safeUrl('ycs-ref:1')).toBeUndefined();
    expect(refOf('ycs-ref:1')).toBe('1');
    expect(refOf('https://a.example/ycs-ref:1')).toBeUndefined();
  });
});
