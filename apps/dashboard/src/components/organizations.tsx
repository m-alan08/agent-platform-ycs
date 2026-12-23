'use client';

import { useState } from 'react';
import { api, loadConnection, setConnection } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { Button, Select } from './ui';

/** Shown only to someone in several organizations. Each has its own credential. */
export function OrganizationSwitcher() {
  const { session } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const all = session?.organizations ?? [];
  if (all.length < 2 || !session?.workspace) return null;
  return (
    <div>
      <Select
        aria-label="Organization"
        value={session.workspace.id}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true);
          setError(null);
          try {
            const { token } = await api.switchOrganization(e.target.value);
            if (!token) throw new Error('You are no longer in that organization.');
            setConnection({ apiUrl: loadConnection().apiUrl, token });
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        {all.map((o) => (
          <option key={o.workspace.id} value={o.workspace.id}>
            {o.workspace.name}
          </option>
        ))}
      </Select>
      {error && (
        <p role="alert" className="mt-1 text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

const listNames = new Intl.ListFormat('en', { type: 'conjunction' });

export const whatFoundersSee =
  'every project here, with its messages, tasks, handoffs, reviews and usage, including what your AIs write';

/** Told once to each member, until they say they have seen it. */
export function FounderNotice() {
  const { session, reloadSession } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  const founders = session?.founderNotice?.founders;
  if (!founders) return null;
  return (
    <section
      aria-label="Who can see your work"
      className="flex flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-6 py-3 text-[13px]"
    >
      <p className="min-w-0 flex-1 basis-60">
        {founders.length ? (
          <>
            <b>{listNames.format(founders)}</b> can see {whatFoundersSee}.
          </>
        ) : (
          <>The founder of this organization can see {whatFoundersSee}.</>
        )}
        {error && (
          <span role="alert" className="block text-xs text-bad">
            {error}
          </span>
        )}
      </p>
      <Button
        size="sm"
        onClick={() =>
          api.acknowledgeNotice().then(reloadSession, (e: Error) => setError(e.message))
        }
      >
        Got it
      </Button>
    </section>
  );
}
