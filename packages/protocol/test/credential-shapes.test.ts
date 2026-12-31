import { describe, expect, it } from 'vitest';
import { findSecrets, redactSecrets } from '../src';

/**
 * Made up, and put together here: written out whole, a scanner that guards the repository takes
 * them for real ones and refuses the push.
 */
const LETTERS = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ';
const NPM = `${'npm'}_${'aB3dE5gH7jK9mN1pQ3'}${'sT5vX7zA9cE1gI3kM5'}`;
const GITLAB = `${'glpat'}-${LETTERS.slice(0, 20)}`;
const HUGGING = `${'hf'}_${LETTERS}${LETTERS.slice(0, 8)}`;
const SENDGRID = `${'SG'}.${LETTERS.slice(0, 22)}`;
const SENDGRID_END = `${LETTERS}${LETTERS.slice(0, 17)}`;

describe('credentials as they are written in env files, JSON and YAML', () => {
  // Synthetic values. The second column is the part that must not survive redaction.
  const shapes: Array<[string, string]> = [
    ['DB_PASSWORD=hunter2hunter2hunter2', 'hunter2hunter2hunter2'],
    [
      'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ],
    ['export MY_API_KEY=abcdef0123456789abcdef', 'abcdef0123456789abcdef'],
    ['{"password": "correct-horse-battery"}', 'correct-horse-battery'],
    ["{'client_secret' : 'correct-horse-battery'}", 'correct-horse-battery'],
    ['dbPassword: "hunter2hunter2"', 'hunter2hunter2'],
    ['token: 9f8e7d6c5b4a39281706f5e4d3c2b1a0', '9f8e7d6c5b4a39281706f5e4d3c2b1a0'],
    ['"token":"9f8e7d6c5b4a39281706f5e4d3c2b1a0"', '9f8e7d6c5b4a39281706f5e4d3c2b1a0'],
    ['GITHUB_TOKEN=9f8e7d6c5b4a39281706f5e4d3c2b1a0', '9f8e7d6c5b4a39281706f5e4d3c2b1a0'],
    ['SECRET_KEY_BASE=9f8e7d6c5b4a39281706', '9f8e7d6c5b4a39281706'],
    [`//registry.npmjs.org/:_authToken=${NPM}`, NPM],
    [GITLAB, GITLAB],
    [HUGGING, HUGGING],
    [`${SENDGRID}.${SENDGRID_END}`, SENDGRID_END],
    ['password=hunter2hunter2hunter2', 'hunter2hunter2hunter2'],
  ];

  it.each(shapes)('finds and redacts %s', (text, value) => {
    expect(findSecrets(text).length, text).toBeGreaterThan(0);
    const out = redactSecrets(`+ ${text}\n`);
    expect(out.redacted).toBe(true);
    expect(out.text).not.toContain(value);
  });

  it('keeps the text around the value', () => {
    expect(redactSecrets('a=1\nDB_PASSWORD=hunter2hunter2hunter2\nb=2\n').text).toBe(
      'a=1\nDB_[REDACTED]\nb=2\n',
    );
  });

  // Text with a match is refused outright where people write (tasks, messages), so ordinary
  // sentences and code about credentials must stay clear.
  it.each([
    'password: see the vault',
    'Add password reset by email',
    'Rotate the API key: ask Ana for the new one',
    'The token: it expires after an hour',
    'token: authenticationRefreshFlow',
    'Set max_tokens=4096 and tokens: 15000000000000000',
    'passwords: mentioned in the handbook',
    'passwordless=enabled-by-default',
    'secretary: appointment-on-monday',
    'password: string; token: string | undefined',
    'next_page_token: none-so-far-on-this-page',
    'Run npm_config_user_agent and npm_package_name checks',
    'the hf_hub_download function and SG.Mail classes',
    'Please review packages/messaging/src/inbox.ts',
  ])('leaves "%s" alone', (text) => {
    expect(findSecrets(text)).toEqual([]);
    expect(redactSecrets(text)).toEqual({ text, redacted: false });
  });

  it('takes time in proportion to the text', () => {
    const long = `${'secret_'.repeat(20_000)}${'token_a1'.repeat(20_000)}${'a_'.repeat(50_000)}`;
    const t0 = performance.now();
    redactSecrets(long);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});
