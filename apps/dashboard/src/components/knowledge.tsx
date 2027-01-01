'use client';

import type { ActorRef, PersonMemory, ProjectGuide } from '@ycs/protocol';
import { MAX_MEMORY_TEXT, MAX_PERSON_INSTRUCTIONS, MAX_PROJECT_INSTRUCTIONS } from '@ycs/protocol';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { prepare } from '@/lib/files';
import { useResource } from '@/lib/live';
import { learnedBy } from '@/lib/shared';
import { SentFiles } from './files';
import { Skeleton } from './skeleton';
import { Button, ErrorNote, Input, usePending } from './ui';

export function Alert({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="text-xs text-bad">
      {children}
    </p>
  ) : null;
}

/** A text for AIs, with a button that appears once it differs from what is saved. */
export function Instructions({
  saved,
  max,
  placeholder,
  onSave,
}: {
  saved: string;
  max: number;
  placeholder: string;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(saved);
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        void run(
          () => onSave(text),
          (x) => setError(x.message),
        );
      }}
    >
      <textarea
        aria-label="Instructions"
        value={text}
        maxLength={max}
        rows={3}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        className="field-sizing-content block max-h-80 min-h-20 w-full resize-none rounded-lg border border-line bg-bg px-3 py-2 text-ui placeholder:text-muted focus:border-faint max-sm:text-base"
      />
      <Alert>{error}</Alert>
      {text.trim() !== saved && (
        <Button type="submit" size="sm" variant="primary" state={state} pendingLabel="Saving…">
          Save
        </Button>
      )}
    </form>
  );
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg"
    >
      <svg viewBox="0 0 24 24" aria-hidden className="size-3.5 stroke-current stroke-2">
        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** What the AIs of a person remember. Without `onChange` it is only read. */
export function MemoryList({
  memory,
  onChange,
}: {
  memory: PersonMemory;
  onChange?: (now: PersonMemory) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, add] = usePending();
  const as: ActorRef = { kind: 'human', id: memory.personId };
  const run = async (change: Promise<PersonMemory>) => {
    setError(null);
    try {
      onChange?.(await change);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return (
    <>
      {memory.items.length > 0 && (
        <ul aria-label="Memory" className="max-h-80 overflow-y-auto">
          {memory.items.map((m) => (
            <li key={m.id} className="flex min-h-8 items-center gap-2">
              <span className="min-w-0 flex-1 py-1 text-ui break-words">{m.text}</span>
              {onChange && (
                <Remove
                  label={`Forget ${m.text}`}
                  onClick={() => void run(api.forget(memory.personId, m.id, as))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {onChange && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            await add(async () => {
              if (await run(api.addMemory(memory.personId, { as, text }))) setText('');
            });
          }}
        >
          <Input
            aria-label="Add to memory"
            placeholder="Add something"
            maxLength={MAX_MEMORY_TEXT}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {adding === 'pending' && (
            <p role="status" className="mt-1 text-xs text-muted">
              Adding…
            </p>
          )}
        </form>
      )}
      <Alert>{error}</Alert>
    </>
  );
}

export const usePersonMemory = (id: string | undefined) =>
  useResource(id ? `person-memory:${id}` : null, () => api.personMemory(id!));

export function OwnInstructions({
  memory,
  onSaved,
}: {
  memory: PersonMemory;
  onSaved: () => void;
}) {
  return (
    <Instructions
      key={memory.instructions}
      saved={memory.instructions}
      max={MAX_PERSON_INSTRUCTIONS}
      placeholder="What all your AIs should know, or how they should answer"
      onSave={async (instructions) => {
        await api.updatePersonMemory(memory.personId, {
          as: { kind: 'human', id: memory.personId },
          instructions,
        });
        onSaved();
      }}
    />
  );
}

/** What the founder reads about somebody. Asked for only when it is opened. */
export function KnownAbout({ personId }: { personId: string }) {
  const { data, error } = usePersonMemory(personId);
  if (!data) return error ? <ErrorNote error={error} /> : <Skeleton shape="lines" rows={2} />;
  if (!data.instructions && !data.items.length)
    return <p className="text-xs text-muted">Nothing yet</p>;
  return (
    <div className="space-y-3">
      {data.instructions && <p className="whitespace-pre-wrap">{data.instructions}</p>}
      <MemoryList memory={data} />
    </div>
  );
}

/** What every chat of a project knows. Anybody in the project can change it. */
export function Guide({ projectId, me }: { projectId: string; me: string | undefined }) {
  const res = useResource(`guide:${projectId}`, () => api.projectGuide(projectId));
  if (!res.data)
    return res.error ? <ErrorNote error={res.error} /> : <Skeleton shape="lines" rows={3} />;
  return <GuideForm guide={res.data} projectId={projectId} me={me} reload={res.reload} />;
}

function GuideForm({
  guide,
  projectId,
  me,
  reload,
}: {
  guide: ProjectGuide;
  projectId: string;
  me: string | undefined;
  reload: () => void;
}) {
  /** How many of the chosen files are on the server. Null: none are being sent. */
  const [sending, setSending] = useState<{ done: number; of: number } | null>(null);
  const busy = !!sending;
  const [error, setError] = useState<string | null>(null);
  // The text on the screen belongs to this version, also after somebody else saved another one.
  const [base, setBase] = useState(guide);
  /** Counts how often the text was replaced by somebody else's. */
  const [taken, setTaken] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const as: ActorRef = { kind: 'human', id: me ?? '' };
  const add = async (files: File[]) => {
    if (!files.length) return;
    setSending({ done: 0, of: files.length });
    setError(null);
    try {
      for (const [i, f] of files.entries()) {
        const file = await prepare(f, 0);
        await api.addProjectFile(projectId, as, file.name, file);
        setSending({ done: i + 1, of: files.length });
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(null);
    reload();
  };
  return (
    <div className="space-y-3">
      <Instructions
        key={taken}
        saved={base.instructions}
        max={MAX_PROJECT_INSTRUCTIONS}
        placeholder="What every chat in this project should know"
        onSave={async (instructions) => {
          setBase(
            await api.updateProjectGuide(projectId, { as, instructions, version: base.version }),
          );
          reload();
        }}
      />
      {guide.version > base.version && (
        <div role="status" className="space-y-1.5 text-ui">
          <p>Somebody else changed this:</p>
          <p className="max-h-60 overflow-y-auto whitespace-pre-wrap text-muted">
            {guide.instructions || 'Now empty'}
          </p>
          <Button
            size="sm"
            onClick={() => {
              setBase(guide);
              setTaken(taken + 1);
            }}
          >
            Use theirs
          </Button>{' '}
          <Button size="sm" variant="ghost" onClick={() => setBase(guide)}>
            Keep mine
          </Button>
        </div>
      )}
      {guide.files.length > 0 && (
        <ul aria-label="Project files" className="space-y-1.5">
          {guide.files.map((f) => (
            <li key={f.id} className="flex items-center gap-1">
              <SentFiles files={[f]} className="min-w-0 flex-1" />
              <Remove
                label={`Remove ${f.name}`}
                onClick={() =>
                  void api
                    .removeFile(as, f.id)
                    .then(reload)
                    .catch((e: Error) => setError(e.message))
                }
              />
            </li>
          ))}
        </ul>
      )}
      {!!guide.learned?.length && (
        <section aria-label="Learned">
          <h3 className="text-xs text-muted">Learned</h3>
          <ul className="mt-1 max-h-80 overflow-y-auto">
            {guide.learned.map((l) => (
              <li key={l.id} className="flex min-h-8 items-center gap-2">
                <span className="min-w-0 flex-1 py-1 text-ui break-words">
                  {l.text}
                  <span className="ms-2 text-xs whitespace-nowrap text-muted">
                    {learnedBy(l, (at) => new Date(at).toLocaleDateString())}
                  </span>
                </span>
                {l.removable && (
                  <Remove
                    label={`Remove ${l.text}`}
                    onClick={() =>
                      void api
                        .removeLearned(projectId, l.id, as)
                        .then(reload)
                        .catch((e: Error) => setError(e.message))
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Alert>{error}</Alert>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Files for the project"
        onChange={(e) => {
          void add([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <Button size="sm" disabled={busy || !me} onClick={() => input.current?.click()}>
        <span aria-live="polite">
          {!sending
            ? 'Add files'
            : sending.of > 1
              ? `Adding ${sending.done} of ${sending.of}…`
              : 'Adding…'}
        </span>
      </Button>
    </div>
  );
}
