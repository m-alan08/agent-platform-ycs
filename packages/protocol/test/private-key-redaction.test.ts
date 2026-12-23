/** Redacting a private key must remove the key, not only its first line. */
import { describe, expect, it } from 'vitest';
import { findSecrets, redactDeep, redactSecrets, redactedHead, redactedTail } from '../src';

// Built at run time from a counter: no real key, and nothing for a scanner to find in this file.
const line = (n: number) => `K${n}`.padEnd(64, 'Ab1+/9zQ');
const lines = Array.from({ length: 25 }, (_, i) => line(i));
const mark = (edge: string, kind = 'RSA ') => `-----${edge} ${kind}PRIVATE KEY-----`;
const pem = (kind?: string) => [mark('BEGIN', kind), ...lines, 'c2hvcnQ=', mark('END', kind)];
const leaked = (text: string) => lines.filter((l) => text.includes(l.slice(0, 20)));

describe('private keys', () => {
  it.each(['RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ', ''])('removes a whole %skey', (kind) => {
    const { text, redacted } = redactSecrets(`before\n${pem(kind).join('\n')}\nafter`);
    expect(redacted).toBe(true);
    expect(leaked(text)).toEqual([]);
    expect(text).toBe('before\n[REDACTED]\nafter');
  });

  it('in a diff, in a JSON string, and with Windows line ends', () => {
    expect(
      leaked(
        redactSecrets(
          pem()
            .map((l) => `+${l}`)
            .join('\n'),
        ).text,
      ),
    ).toEqual([]);
    expect(leaked(redactSecrets(JSON.stringify({ k: pem().join('\n') })).text)).toEqual([]);
    expect(leaked(redactSecrets(pem().join('\r\n')).text)).toEqual([]);
    expect(leaked(JSON.stringify(redactDeep({ a: [pem().join('\n')] })))).toEqual([]);
  });

  it('when the end is missing, and at a cut', () => {
    const open = pem().slice(0, 12).join('\n');
    expect(leaked(redactSecrets(`${open}\nafter the key`).text)).toEqual([]);
    expect(redactSecrets(`${open}\nafter the key`).text).toContain('after the key');
    const long = `${'x '.repeat(500)}${pem().join('\n')} tail`;
    expect(leaked(redactedTail(long, 900))).toEqual([]);
    expect(leaked(redactedHead(long, 2000))).toEqual([]);
  });

  const headers = ['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0123456789ABCDEF', ''];
  const numbered = (l: string, i: number) => `${i + 1}: ${l}`;
  const body = [...lines, 'c2hvcnQ='];
  it.each([
    ['encryption headers', [mark('BEGIN'), ...headers, ...body].join('\n')],
    ['a PGP version', [mark('BEGIN', 'PGP '), 'Version: GnuPG v2', '', ...body].join('\n')],
    ['line numbers', [mark('BEGIN'), ...body].map(numbered).join('\n')],
    ['log prefixes', [mark('BEGIN'), ...body].map((l) => `web-1  | ${l}`).join('\n')],
    [
      'encryption headers and log prefixes',
      [mark('BEGIN'), ...headers, ...body].map((l) => `web-1  | ${l}`).join('\n'),
    ],
    ['escaped line ends', [mark('BEGIN'), ...body].join('\\n')],
    ['double-escaped line ends', [mark('BEGIN'), ...body].join('\\\\n')],
  ])('when the end is missing, with %s', (_name, text) => {
    const r = redactSecrets(`before\n${text}\nafter the key`).text;
    expect(leaked(r)).toEqual([]);
    expect(r).toContain('before\n');
    expect(r).toContain('after the key');
  });

  it.each([
    ['plain', [...body, mark('END')].join('\n')],
    ['line numbers', [...body, mark('END')].map(numbered).join('\n')],
    ['a diff', [...body, mark('END')].map((l) => `+${l}`).join('\n')],
    [
      'source text with a short last line',
      [...lines, 'c2hvcnQga2V5IGxpbmU', mark('END')].map((l) => `  "${l}\\n" +`).join('\n'),
    ],
    ['Windows line ends', [...body, mark('END')].join('\r\n')],
    ['double-escaped line ends', [...body, mark('END')].join('\\\\n')],
    ['a PGP checksum', [...body, '=aB3d', mark('END', 'PGP ')].join('\n')],
  ])('when the beginning is missing: %s', (_name, text) => {
    const r = redactSecrets(`before the key\n${text}\nafter the key`).text;
    expect(leaked(r)).toEqual([]);
    expect(r).not.toContain('c2hvcnQ=');
    expect(r).toContain('before the key\n');
    expect(r).toContain('\nafter the key');
    expect(findSecrets(text)).toHaveLength(1);
  });

  // Cut output is often embedded in something else, so more text can follow the last key line.
  const cut = [mark('BEGIN'), ...lines].join('\n');
  const color = (l: string) => `\u001b[32m${l}\u001b[0m`;
  it.each([
    ['a JSON object', JSON.stringify({ k: cut })],
    ['a JSON object with more fields', JSON.stringify({ k: cut, next: 'keep this' })],
    ['a JSON array', JSON.stringify([cut])],
    ['JSON inside JSON', JSON.stringify({ log: JSON.stringify({ k: cut }) })],
    ['an ellipsis', `${cut}...`],
    ['a closing tag', `<pre>${cut}</pre>`],
    ['a code span', `\`${cut}\``],
    ['terminal colors', [mark('BEGIN'), ...lines].map(color).join('\n')],
    ['terminal colors in JSON', JSON.stringify([mark('BEGIN'), ...lines].map(color).join('\n'))],
    ['terminal colors, no beginning', [...lines, 'c2hvcnQ=', mark('END')].map(color).join('\n')],
    [
      'encryption headers in quoted source inside JSON',
      JSON.stringify({
        k: [mark('BEGIN'), ...headers, ...lines].map((l) => `  "${l}\\n" +`).join('\r\n'),
      }),
    ],
    ['line ends turned into spaces', cut.replace(/\n/g, ' ')],
    ['spaces, no beginning', [...lines, 'c2hvcnQ=', mark('END')].join(' ')],
    ['a list of lines in JSON', JSON.stringify([mark('BEGIN'), ...lines])],
    ['a list of lines, no beginning', JSON.stringify([...lines, 'c2hvcnQ=', mark('END')])],
    ['a short last line in JSON', JSON.stringify({ k: `${cut}\nc2hvcnQ=` })],
  ])('when the end is missing or the key is wrapped: %s', (_name, text) => {
    const r = redactSecrets(text).text;
    expect(leaked(r)).toEqual([]);
    expect(r).not.toContain('c2hvcnQ=');
    if (text.includes('keep this')) expect(r).toContain('keep this');
  });

  it('leaves the rest of one-line JSON that only mentions a marker', () => {
    const image = lines.join('');
    const after = JSON.stringify({ a: mark('BEGIN'), text: 'words '.repeat(60), image });
    expect(redactSecrets(after).text).toContain(image);
    const before = JSON.stringify({ image, text: 'words '.repeat(60), a: mark('END') });
    expect(redactSecrets(before)).toEqual({ text: before, redacted: false });
  });

  it('an end marker alone is not a key', () => {
    const text = `const end =\n  '${mark('END')}';`;
    expect(redactSecrets(text)).toEqual({ text, redacted: false });
  });

  it('two keys are two redactions, and the text between them stays', () => {
    const { text } = redactSecrets(`${pem().join('\n')}\nkeep me\n${pem('').join('\n')}`);
    expect(text).toBe('[REDACTED]\nkeep me\n[REDACTED]');
  });

  it('text that only mentions the marker loses the marker and nothing else', () => {
    const text = `if (s.includes('${mark('BEGIN')}')) reject(s); // a normal line of code`;
    expect(redactSecrets(text).text).toContain("')) reject(s); // a normal line of code");
    expect(findSecrets(text)).toHaveLength(1);
  });

  it('stays fast on text full of markers without an end', () => {
    const t = Date.now();
    redactSecrets(`${mark('BEGIN')}\n`.repeat(4000));
    redactSecrets(`${mark('BEGIN')}\n${'A'.repeat(200_000)}!\n${mark('END')}`);
    redactSecrets(`${mark('BEGIN')}\n${'\\'.repeat(200_000)}!`);
    redactSecrets(`${`${lines[0]}\n`.repeat(4000)}!\n${mark('END')}\n`.repeat(3));
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it.each([
    ['end markers', `${mark('END')}\n`],
    ['begin markers', `${mark('BEGIN')}\n`],
    ['end markers after a word', `x\n${mark('END')}\n`],
    ['end markers after a short line', `c2hvcnQ=\n${mark('END')}\n`],
    ['end markers after key text', `${lines[0]}\n${mark('END')}\n`],
    ['end markers after blank lines', `\n\n\n${mark('END')}\n`],
    ['markers on one line', `${mark('END')} ${mark('BEGIN')} `],
  ])('takes time in proportion to the text: %s', (_name, unit) => {
    const time = (size: number) => {
      const text = unit.repeat(Math.ceil(size / unit.length));
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        redactSecrets(text);
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    time(50_000);
    const small = time(100_000);
    // Eight times the text: about 8 times as long, 64 times if it were quadratic.
    expect(time(800_000)).toBeLessThan(Math.max(small, 1) * 30);
  });
});
