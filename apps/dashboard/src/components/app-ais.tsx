'use client';

import type {
  AppAi,
  AppBridge,
  AppFollows,
  AgentProvider,
  ChatAi,
  ConnectedApp,
  ConnectState,
  EarlierChat,
} from '@ycs/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { Skeleton } from '@/components/skeleton';
import { ButtonLink, Button, Input, usePending } from '@/components/ui';
import { NOT_OFFERED, OWN_AIS } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { relTime } from '@/lib/format';
import { connectNote, connectProblem, useAppAis } from '@/lib/desktop';
import type { Standing } from '@/lib/states';

type RowProps = {
  name: string;
  note?: string;
  ai?: { provider?: AgentProvider; app?: ConnectedApp };
  standing?: Standing;
  button?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
};
type Row = (p: RowProps) => ReactNode;

/** At its limit: it goes on by itself, and the note says when. */
export const limited = (ai: ChatAi | undefined): Standing | undefined =>
  ai?.usage?.state === 'limited' ? 'waiting' : undefined;

/** What to do after it failed, where the reason does not say it already. */
const next = (s: ConnectState): string | null => {
  const p = 'problem' in s ? s.problem : undefined;
  if (!p || p === 'code' || p === 'plan') return null;
  return p === 'network' ? 'Check your internet, then connect again.' : 'Connect again.';
};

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
  const [follows, setFollows] = useState<AppFollows>();
  // Asked again with every change of its AIs.
  useEffect(() => void app.follows?.().then(setFollows, () => {}), [app, now]);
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
          ai={x}
          note={known ? usageNotes(known.usage) : ''}
          standing={limited(known)}
          button="Connected"
          open={open === ai}
          onToggle={() => setOpen(open === ai ? null : ai)}
        >
          {follows?.[ai] && (
            <Follows app={app} ai={ai} name={x.name} state={follows[ai]} onChange={setFollows} />
          )}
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
        ai={x}
        note={again ? 'Signed out' : connectNote(s)}
        standing={!off ? 'working' : problem ? 'failed' : again ? 'needs' : undefined}
        button={!off ? 'Cancel' : again ? 'Sign in again' : 'Connect'}
        open={!!problem || s.state === 'waiting'}
        onToggle={() => void (off ? app.connect(ai, again) : app.cancel(ai))}
      >
        {problem && (
          <p role="alert" className="text-bad">
            {problem}
          </p>
        )}
        {problem && off && next(s) && <p className="text-muted">{next(s)}</p>}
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
          Your code:{' '}
          <strong className="font-mono text-body font-semibold select-all">{s.showsCode}</strong>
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
          That code did not work. Check it and paste it again.
        </p>
      )}
    </form>
  );
}

/** The chats in the AI's own app on this computer. The app itself asks before it turns this on. */
function Follows({
  app,
  ai,
  name,
  state,
  onChange,
}: {
  app: AppBridge;
  ai: AppAi;
  name: string;
  state: 'on' | 'off' | 'odd';
  onChange: (f: AppFollows) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [picking, setPicking] = useState(false);
  const on = state !== 'off';
  return (
    <>
      <label className="flex items-center gap-3 text-ui">
        <span className="flex-1">Show my {name} chats here</span>
        <input
          type="checkbox"
          checked={on}
          disabled={asking}
          onChange={(e) => {
            setAsking(true);
            setPicking(false);
            void app.follow!(ai, e.target.checked)
              .then(onChange, () => {})
              .finally(() => setAsking(false));
          }}
        />
      </label>
      {state === 'odd' && (
        <p role="status" className="text-bad">
          Update Agentycs to see your {name} chats.
        </p>
      )}
      {on &&
        (picking ? (
          <Earlier app={app} ai={ai} onDone={() => setPicking(false)} />
        ) : (
          <p>
            <button type="button" className="text-muted underline" onClick={() => setPicking(true)}>
              Bring in earlier chats
            </button>
          </p>
        ))}
    </>
  );
}

function Earlier({ app, ai, onDone }: { app: AppBridge; ai: AppAi; onDone: () => void }) {
  const [all, setAll] = useState<EarlierChat[] | null>();
  const [picked, setPicked] = useState<string[]>([]);
  const [state, run] = usePending();
  useEffect(() => void app.earlier!(ai).then(setAll, () => setAll(null)), [app, ai]);
  if (all === undefined) return <Skeleton shape="lines" rows={3} />;
  if (!all?.length)
    return (
      <p role="status" className="text-muted">
        {all
          ? 'There are none in your connected repositories.'
          : 'They could not be listed. Close this and try again.'}
      </p>
    );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (await app.bringIn!(ai, picked)) onDone();
        });
      }}
    >
      <ul
        aria-label="Earlier chats"
        className="max-h-64 overflow-y-auto rounded-xl border border-line"
      >
        {all.map((c) => (
          <li key={c.id}>
            <label className="flex items-center gap-3 px-3 py-2 hover:bg-raised">
              <input
                type="checkbox"
                checked={picked.includes(c.id)}
                onChange={(e) =>
                  setPicked(
                    e.target.checked ? [...picked, c.id] : picked.filter((id) => id !== c.id),
                  )
                }
              />
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              <span className="shrink-0 text-muted">{c.repository}</span>
              {c.at && <span className="shrink-0 text-muted max-sm:hidden">{relTime(c.at)}</span>}
            </label>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" state={state} disabled={!picked.length}>
          Bring in
        </Button>
        <Button size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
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
      .map((a) => (
        <Row
          key={a.id}
          name={a.name}
          ai={x}
          note={usageNotes(a.usage) || 'Connected'}
          standing={limited(a)}
        />
      )),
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
