import { describe, expect, it } from 'vitest';
import {
  ActivityData,
  RepoPath,
  SendMessageRequest,
  canTransition,
  connectionStateFor,
  findSecrets,
  isVerifiable,
  newId,
  redactSecrets,
  idOf,
  RegisterAgentRequest,
} from '../src';

describe('identifiers', () => {
  it('generates valid, prefixed, time-sortable ids', () => {
    const a = newId('message');
    expect(idOf('message').safeParse(a).success).toBe(true);
    expect(idOf('task').safeParse(a).success).toBe(false);
  });
});

describe('privacy constraints', () => {
  it('rejects absolute, home and traversal paths', () => {
    for (const p of ['/Users/x/secret', '~/x', '../other-repo/a.ts', 'C:\\x', 'a/../../b']) {
      expect(RepoPath.safeParse(p).success).toBe(false);
    }
    expect(RepoPath.safeParse('packages/protocol/src/index.ts').success).toBe(true);
  });

  it('rejects unknown fields in activity payloads (no transcript smuggling)', () => {
    const r = ActivityData.safeParse({
      type: 'files_changed',
      files: ['a.ts'],
      prompt: 'raw prompt',
    });
    expect(r.success).toBe(false);
  });

  it('detects and redacts planted synthetic credentials', () => {
    const planted = [
      'ghp_' + 'A'.repeat(36),
      'sk-ant-' + 'b'.repeat(30),
      'AKIA' + 'C'.repeat(16),
      'api_key="' + 'z'.repeat(20) + '"',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
    ];
    for (const s of planted) {
      expect(findSecrets(`text ${s} text`).length).toBeGreaterThan(0);
      expect(redactSecrets(`x ${s} y`).text).not.toContain(s);
    }
    expect(findSecrets('Please review packages/messaging/src/inbox.ts').length).toBe(0);
  });
});

describe('contracts', () => {
  const agent = { kind: 'agent', id: newId('agent') } as const;
  it('requires exactly one of to/channel', () => {
    expect(SendMessageRequest.safeParse({ project: 'ycs', as: agent, body: 'hi' }).success).toBe(
      false,
    );
    expect(
      SendMessageRequest.safeParse({ project: 'ycs', as: agent, body: 'hi', channel: 'general' })
        .success,
    ).toBe(true);
  });

  it('applies registration defaults', () => {
    const r = RegisterAgentRequest.parse({
      agent: { agentKey: 'codex:alan:integrations', provider: 'codex', displayName: 'Codex' },
      developer: { handle: 'alan' },
      session: { project: 'agent-platform-ycs' },
    });
    expect(r.agent.origin).toBe('live');
    expect(r.session.status).toBe('idle');
  });

  it('enforces task transitions and evidence-based verification', () => {
    expect(canTransition('unassigned', 'verified')).toBe(false);
    expect(canTransition('completed', 'verified')).toBe(true);
    const base = {
      agentClaimedComplete: true,
      activityObserved: true,
      latestObservedTest: null,
      independentReview: null,
      humanApproved: false,
    } as const;
    expect(isVerifiable(base)).toBe(false);
    expect(isVerifiable({ ...base, independentReview: 'approve' })).toBe(false);
    // (1.7.0) Review and tests inform a person's decision; they never replace it.
    expect(
      isVerifiable({ ...base, independentReview: 'approve', latestObservedTest: 'passed' }),
    ).toBe(false);
    expect(isVerifiable({ ...base, humanApproved: true })).toBe(true);
    expect(isVerifiable({ ...base, humanApproved: true, approvalOutdated: true })).toBe(false);
  });

  it('derives connection state from heartbeat age', () => {
    const now = Date.now();
    expect(connectionStateFor(new Date(now - 1000).toISOString(), null, now)).toBe('online');
    expect(connectionStateFor(new Date(now - 5 * 60_000).toISOString(), null, now)).toBe('stale');
    expect(connectionStateFor(new Date(now - 60 * 60_000).toISOString(), null, now)).toBe(
      'offline',
    );
    expect(connectionStateFor(new Date(now).toISOString(), new Date(now).toISOString(), now)).toBe(
      'ended',
    );
  });
});

describe('redaction boundaries (1.7.1, Codex findings 0 and 2)', () => {
  const agent = `ycs_a_${'Q'.repeat(43)}`;
  const human = `ycs_h_${'H'.repeat(43)}`;
  const invite = `ycs_inv_${'Z'.repeat(32)}`;
  const gh = `ghp_${'G'.repeat(36)}`;
  const aws = `AKIA${'A'.repeat(16)}`;
  const leaks = (s: string) => /Q{8}|H{8}|Z{8}|G{8}|AKIAA/.test(s);

  it('redacts credentials attached to labels, punctuation or other tokens on either side', () => {
    for (const tok of [agent, human, invite, gh, aws])
      for (const around of [
        (t: string) => `LABEL_${t}`,
        (t: string) => `${t}_suffix`,
        (t: string) => `x=${t};`,
        (t: string) => `"token":"${t}"`,
        (t: string) => `\\n${t}`,
        (t: string) => `[${t}]`,
      ]) {
        const text = around(tok);
        expect(findSecrets(text).length, text).toBeGreaterThan(0);
        expect(leaks(redactSecrets(text).text), text).toBe(false);
      }
  });

  it('redacts inside structured output (JSON as stored)', async () => {
    const { redactDeep } = await import('../src');
    const doc = redactDeep({ out: { lines: [`TOKEN_${agent}`, { k: `${invite}_x` }] } });
    expect(leaks(JSON.stringify(doc))).toBe(false);
  });

  it('never exceeds the limit, and leaves no fragment at a cut, for any cut position', async () => {
    const { redactedTail, redactedHead } = await import('../src');
    // Codex's reproduction: a 33-character word, a space and 7998 letters.
    const repro = `${'w'.repeat(33)} ${'l'.repeat(7998)}`;
    expect(redactedTail(repro, 8000).length).toBeLessThanOrEqual(8000);
    for (let pad = 0; pad < 120; pad += 7) {
      const text = `${'a '.repeat(pad)}LABEL_${agent} ${'b'.repeat(50)} tail_${human}_end ${'c '.repeat(pad)}`;
      for (const max of [20, 40, 64, 80, 100, 150]) {
        const t = redactedTail(text, max);
        const h = redactedHead(text, max);
        expect(t.length).toBeLessThanOrEqual(max);
        expect(h.length).toBeLessThanOrEqual(max);
        expect(leaks(t) || /Q{3,}|H{3,}/.test(t)).toBe(false);
        expect(leaks(h) || /Q{3,}|H{3,}/.test(h)).toBe(false);
      }
    }
  });
});
