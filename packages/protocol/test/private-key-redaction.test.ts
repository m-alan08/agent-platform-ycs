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
});
