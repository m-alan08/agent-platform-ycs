'use client';

import { useState } from 'react';
import { api, organizationChanged } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { isChannelPath } from '@/lib/people';
import { ActionButton, Select } from './ui';

/** Shown only to someone in several organizations. Each has its own rights. */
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
            // The channel on the screen would only lead back to the organization that has it.
            if (isChannelPath(window.location.pathname)) window.history.replaceState(null, '', '/');
            organizationChanged(token);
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

/** Who sees everybody's work, in one sentence. Without names: the founder, whoever it is. */
export const foundersSee = (founders: string[] | null) =>
  `${founders?.length ? listNames.format(founders) : 'The founder'} can see everything people and their AIs do here.`;

/** As true as the sentence before it: `GET /chats` gives a chat to everybody who has its project. */
const TEAM_READS = 'People in a repository can read each other’s chats in it.';

/** Told once to each member, until they say they have seen it. */
export function FounderNotice() {
  const { session, reloadSession } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  const founders = session?.founderNotice?.founders;
  if (!founders) return null;
  return (
    <section
      aria-label="Who can see your work"
      className="flex flex-wrap items-center gap-3 border-b border-warn/30 bg-warn/10 px-6 py-3 text-ui"
    >
      <p className="min-w-0 flex-1 basis-60">
        {foundersSee(founders)} {TEAM_READS}
        {error && (
          <span role="alert" className="block text-xs text-bad">
            {error}
          </span>
        )}
      </p>
      <ActionButton
        size="sm"
        pendingLabel="Saving…"
        doneLabel="Saved"
        action={async () => {
          await api.acknowledgeNotice();
          reloadSession();
        }}
        onFail={(e) => setError(e.message)}
      >
        Got it
      </ActionButton>
    </section>
  );
}
