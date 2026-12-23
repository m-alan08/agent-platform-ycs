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
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
