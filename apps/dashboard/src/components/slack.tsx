'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { Alert } from './knowledge';
import { Button, Fold, Input, usePending } from './ui';

/** What goes there, said once where it is set: Slack is outside of who may read what here. */
const EDGE = 'Gets the line of the day. Never a chat’s title or text.';

/**
 * The owner gives a project a Slack channel, by the address of an "Incoming Webhook" made in Slack.
 * The address is a secret: it is sent once and never shown again.
 */
export function Slack({ projectId }: { projectId: string }) {
  const { auth, session, me } = useIdentity();
  const owner = auth !== 'required' || session?.role === 'owner';
  const res = useResource(owner ? `slack:${projectId}` : null, () =>
    // An older server has none.
    api.slackLink(projectId).catch(() => null),
  );
  const [address, setAddress] = useState('');
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  const link = res.data;
  if (!owner || !link) return null;
  const set = (next: { webhookUrl?: string | null; needs?: boolean }) => {
    setError(null);
    return run(
      () =>
        api
          .setSlackLink(projectId, { as: { kind: 'human', id: me?.id ?? '' }, ...next })
          .then(() => (setAddress(''), res.reload())),
      (e) => setError(e.message),
    );
  };
  return (
    <Fold title="Slack" count={link.connected ? 1 : 0}>
      {link.connected ? (
        <div className="space-y-3 px-4 pb-2">
          <p className={link.failed ? 'text-bad' : 'text-muted'}>
            {link.failed ? 'Slack did not answer' : 'Connected'}
          </p>
          <label className="flex items-start gap-1.5">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={link.needs}
              disabled={state === 'pending'}
              onChange={(e) => void set({ needs: e.target.checked })}
            />
            <span>
              Say when something waits for somebody
              <span className="block text-muted">Their name only, never what waits.</span>
            </span>
          </label>
          <Alert>{error}</Alert>
          <Button size="sm" variant="ghost" onClick={() => void set({ webhookUrl: null })}>
            Disconnect
          </Button>
        </div>
      ) : (
        <form
          className="space-y-3 px-4 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            void set({ webhookUrl: address.trim() });
          }}
        >
          <Input
            aria-label="Slack webhook address"
            placeholder="https://hooks.slack.com/services/…"
            // As a password: whoever has it can write to the channel.
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <p className="text-muted">{EDGE}</p>
          <Alert>{error}</Alert>
          {address.trim() && (
            <Button
              type="submit"
              size="sm"
              variant="primary"
              state={state}
              pendingLabel="Connecting…"
            >
              Connect
            </Button>
          )}
        </form>
      )}
    </Fold>
  );
}
