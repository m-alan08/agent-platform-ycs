'use client';

import type { AppAi, AppBridge, ChatAi, ConnectState } from '@ycs/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { ButtonLink, Button, Input, usePending } from '@/components/ui';
import { NOT_OFFERED, OWN_AIS } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { connectNote, connectProblem, useAppAis } from '@/lib/desktop';

type RowProps = {
  name: string;
  note?: string;
  button?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
};
type Row = (p: RowProps) => ReactNode;

const offered = OWN_AIS.filter((x) => !x.app || !NOT_OFFERED.includes(x.app));

/** One button for each AI: the app and the maker's own page do the rest. */
export function AppAis({
  app,
  ais,
  reload,
  Row,
}: {
  app: AppBridge;
  ais: ChatAi[];
  reload: () => void;
  Row: Row;
}) {
  const now = useAppAis(app);
  const [open, setOpen] = useState<string | null>(null);
  const done = Object.values(now ?? {}).filter((s) => s.state === 'connected').length;
  useEffect(reload, [done, reload]);
  if (!now) return null;
  return offered.map((x) => {
    const ai = x.add as AppAi;
    const s: ConnectState = now[ai] ?? { state: 'off' };
    const known = ais.find(
      (a) => a.answers && a.provider === x.provider && (!x.app || a.app === x.app),
    );
    const again = s.state === 'connected' && !!known?.out;
    if (s.state === 'connected' && !again)
      return (
        <Row
          key={ai}
          name={x.name}
          note={known ? usageNotes(known.usage) : ''}
          button="Connected"
          open={open === ai}
          onToggle={() => setOpen(open === ai ? null : ai)}
        >
          <Disconnect
            onClick={async () => {
              await app.disconnect(ai);
              setOpen(null);
              reload();
            }}
          />
        </Row>
      );
    const off = s.state === 'off' || again;
    const problem = connectProblem(s, x.name);
    return (
      <Row
        key={ai}
        name={x.name}
        note={connectNote(s)}
        button={!off ? 'Cancel' : again ? 'Sign in again' : 'Connect'}
        open={!!problem || s.state === 'waiting'}
        onToggle={() => void (off ? app.connect(ai, again) : app.cancel(ai))}
      >
        {problem && (
          <p role="alert" className="text-bad">
            {problem}
          </p>
        )}
        {s.state === 'waiting' && <Waiting app={app} ai={ai} name={x.name} s={s} />}
      </Row>
    );
  });
}

function Waiting({
  app,
  ai,
  name,
  s,
}: {
  app: AppBridge;
  ai: AppAi;
  name: string;
  s: Extract<ConnectState, { state: 'waiting' }>;
}) {
  const [typing, setTyping] = useState(false);
  return (
    <>
      {s.showsCode && (
        <p>
          Your code: <strong className="font-mono text-sm select-all">{s.showsCode}</strong>
        </p>
      )}
      {s.wantsCode === 'yes' || typing ? (
        <CodeField label={`Code from ${name}`} send={(code) => app.code(ai, code)} />
      ) : null}
      <p className="flex gap-4 text-muted">
        <button type="button" className="underline" onClick={() => void app.connect(ai)}>
          Open the page again
        </button>
        {s.wantsCode === 'perhaps' && !typing && (
          <button type="button" className="underline" onClick={() => setTyping(true)}>
            I have a code
          </button>
        )}
      </p>
    </>
  );
}

/** For what a page in the browser shows. */
export function CodeField({
  label,
  send,
}: {
  label: string;
  send: (code: string) => Promise<boolean>;
}) {
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);
  const [state, run] = usePending();
  return (
    <form
      className="w-full space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setWrong(false);
        void run(async () => setWrong(!(await send(code.trim()))));
      }}
    >
      <div className="flex gap-2">
        <Input
          aria-label={label}
          placeholder="Paste the code"
          autoComplete="off"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant="primary" state={state} disabled={!code.trim()}>
          Continue
        </Button>
      </div>
      {wrong && (
        <p role="alert" className="text-xs text-bad">
          That code did not work.
        </p>
      )}
    </form>
  );
}

function Disconnect({ onClick }: { onClick: () => Promise<void> }) {
  const [state, run] = usePending();
  return (
    <Button
      size="sm"
      variant="danger"
      state={state}
      pendingLabel="Disconnecting…"
      onClick={() => void run(onClick)}
    >
      Disconnect
    </Button>
  );
}

/** In a browser: what the app connected, and where to get it. */
export function InBrowser({ ais, Row }: { ais: ChatAi[]; Row: Row }) {
  const mine = OWN_AIS.flatMap((x) =>
    ais
      .filter((a) => a.answers && a.provider === x.provider && (!x.app || a.app === x.app))
      .map((a) => <Row key={a.id} name={a.name} note={usageNotes(a.usage) || 'Connected'} />),
  );
  return (
    <>
      {mine}
      <li className="flex items-center gap-3 px-4 py-3">
        <span className="min-w-0 flex-1">Connect your AIs in the app</span>
        <ButtonLink href="/download" size="sm">
          Download
        </ButtonLink>
      </li>
    </>
  );
}
