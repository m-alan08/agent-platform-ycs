import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { checkCommitMessage, checkIdentity } from '../scripts/commit-policy.mjs';

describe('commit attribution policy', () => {
  it('accepts a normal professional message', () => {
    expect(
      checkCommitMessage('Add message acknowledgment endpoint\n\nPersists ack state.\n'),
    ).toEqual([]);
  });

  it('accepts human co-authors', () => {
    expect(checkCommitMessage('Fix bug\n\nCo-authored-by: Jane Doe <jane@example.com>\n')).toEqual(
      [],
    );
  });

  it.each([
    'Co-authored-by: Claude <noreply@anthropic.com>',
    'Co-Authored-By: Claude Opus <noreply@anthropic.com>',
    'Co-authored-by: Codex <codex@openai.com>',
    'Generated-by: Claude Code',
    'AI-assisted-by: ChatGPT',
    'Assisted-by: someone',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
  ])('rejects %s', (trailer) => {
    expect(checkCommitMessage(`Implement feature\n\n${trailer}\n`).length).toBeGreaterThan(0);
  });

  it('ignores git comment lines', () => {
    expect(checkCommitMessage('Implement feature\n# Generated-by: template comment\n')).toEqual([]);
  });

  it('rejects AI author identities', () => {
    expect(checkIdentity('Claude', 'noreply@anthropic.com').length).toBeGreaterThan(0);
    expect(checkIdentity('m-alan08', 'person@example.com')).toEqual([]);
  });
});
