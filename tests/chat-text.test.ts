import { describe, expect, it } from 'vitest';
import type { ChatAi } from '../packages/protocol/src';
import { drawer } from '../apps/dashboard/src/lib/chats';
import {
  disguised,
  keepLineBreaks,
  prepare,
  safeUrl,
  textOf,
} from '../apps/dashboard/src/lib/chat-text';

describe('formulas', () => {
  it('both ways of writing them work, and money stays money', () => {
    expect(prepare('a \\(x^2\\) b')).toBe('a $$x^2$$ b');
    expect(prepare('so\n\\[\nx\n\\]\nend')).toBe('so\n\n$$\nx\n$$\n\nend');
    expect(prepare('$5 and $10')).toBe('$5 and $10');
  });

  it('code is never touched, closed or not', () => {
    for (const code of [
      '```sh\necho \\(x\\) $$\n```',
      '`\\(x\\)`',
      '```\n\\[ $$ open',
      '~~~\n\\(x\\)\n~~~',
      '  ```js\n  \\(x\\)\n  ```',
    ]) {
      expect(prepare(code)).toBe(code);
      expect(prepare(code, true)).toBe(code);
    }
    expect(prepare('```\n\\(a\\)\n```\n\\(b\\)\n```\n\\(c\\)\n```')).toBe(
      '```\n\\(a\\)\n```\n$$b$$\n```\n\\(c\\)\n```',
    );
  });

  it('one that is still being written is text until it ends', () => {
    expect(prepare('a $$x$$ b $$\\frac{', true)).toBe('a $$x$$ b \\$\\$\\frac{');
    expect(prepare('a $$x$$ b', true)).toBe('a $$x$$ b');
    expect(prepare('a \\[ x', true)).toBe('a \\[ x');
  });

  it('a long text takes no time', () => {
    const start = Date.now();
    for (const s of ['`', '\\[', '\\(', '$$', '```\n', '~~~', '\\(a'])
      prepare(s.repeat(5000), true);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('links', () => {
  it('open pages and mail, nothing else', () => {
    for (const ok of ['https://a.example/x', 'http://a.example', 'mailto:a@b.example'])
      expect(safeUrl(ok)).toBe(ok);
    for (const bad of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'vscode://x',
      '//evil.example',
      'src/app.ts',
      '#x',
      '',
    ])
      expect(safeUrl(bad)).toBeUndefined();
  });

  it('show the real host when the text names another', () => {
    const evil = 'https://evil.example/x';
    expect(disguised('github.com', evil)).toBe('evil.example');
    expect(disguised('https://github.com/a', evil)).toBe('evil.example');
    expect(disguised('github．com', evil)).toBe('evil.example');
    expect(disguised('me@github.com', 'mailto:me@evil.example')).toBe('evil.example');
    expect(disguised('github.com', 'https://github.com@evil.example/')).toBe('evil.example');
    for (const label of ['the docs', 'evil.example', 'www.evil.example', evil, 'version 1.2'])
      expect(disguised(label, evil)).toBeNull();
  });
});

it('a single line break is kept', () => {
  const tree = {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', value: 'a\nb\n' }] },
      { type: 'code', value: 'a\nb' },
    ],
  };
  keepLineBreaks()(tree);
  expect(tree.children[0]!.children!.map((n) => n.type)).toEqual([
    'text',
    'break',
    'text',
    'break',
  ]);
  expect(tree.children[1]).toEqual({ type: 'code', value: 'a\nb' });
  expect(textOf(tree)).toBe('aba\nb');
});

describe('who makes a picture', () => {
  const ai = (name: string, more: Partial<ChatAi> = {}) =>
    ({ id: name, name, draws: true, usage: null, ...more }) as ChatAi;
  it('one that can and has room, or why none does', () => {
    const limited = { usage: { state: 'limited', resetsAt: null } as ChatAi['usage'] };
    const [claude, codex] = [ai('Claude', { draws: false }), ai('Codex')];
    expect(drawer([claude, codex])).toBe(codex);
    expect(drawer([ai('Full', limited), codex])).toBe(codex);
    expect(drawer([claude, ai('Codex', limited)])).toBe('Pictures need Codex, at its limit.');
    expect(drawer([claude])).toBe('Pictures need ChatGPT.');
  });
});
