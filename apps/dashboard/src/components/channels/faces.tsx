import type { PostAuthor } from '@ycs/protocol';
import { cx } from '@/lib/format';
import { hueOf, initial } from '@/lib/channels';
import { useChannels } from './data';

/** The letter and the colour of an AI. */
function markOf({ provider, app, kind }: Pick<PostAuthor, 'provider' | 'app' | 'kind'>) {
  if (provider === 'claude-code') return ['C', '--face-claude'] as const;
  if (provider === 'codex') return ['X', '--face-codex'] as const;
  if (app === 'gemini') return ['G', '--face-gemini'] as const;
  if (app === 'grok') return ['K', '--fg'] as const;
  if (app === 'cursor') return ['U', '--fg'] as const;
  return [kind === 'app' ? 'A' : '?', '--muted'] as const;
}

const SIZES = {
  xs: 'size-4 rounded text-[0.5625rem]',
  sm: 'size-5 rounded text-2xs',
  md: 'size-[1.875rem] rounded-md text-body',
  lg: 'size-[2.125rem] rounded-lg text-lg',
};
type Size = keyof typeof SIZES;

const color = (c: string) => ({ '--c': `var(${c})` }) as React.CSSProperties;

export function PersonFace({
  id,
  name,
  size = 'sm',
  className,
}: {
  id: string;
  name: string;
  size?: Size;
  className?: string;
}) {
  const team = useChannels().view?.team.map((p) => p.id) ?? [];
  return (
    <span
      aria-hidden
      style={color(`--face-${hueOf(id, team)}`)}
      className={cx(
        'washed inline-flex shrink-0 items-center justify-center font-semibold',
        SIZES[size],
        '!rounded-full',
        className,
      )}
    >
      {initial(name)}
    </span>
  );
}

export function AiFace({
  of,
  size = 'sm',
  off,
}: {
  of: Pick<PostAuthor, 'provider' | 'app' | 'kind'>;
  size?: Size;
  /** Not connected: without its colour. */
  off?: boolean;
}) {
  const [letter, c] = markOf(of);
  return (
    <span
      aria-hidden
      style={color(off ? '--faint' : c)}
      className={cx(
        'washed inline-flex shrink-0 items-center justify-center font-mono font-semibold',
        SIZES[size],
      )}
    >
      {letter}
    </span>
  );
}

/** Who wrote it. An AI has its person beside it. */
export function Face({ of, size }: { of: PostAuthor; size: 'sm' | 'md' | 'lg' }) {
  if (of.kind === 'person') return <PersonFace id={of.id} name={of.name} size={size} />;
  return (
    <span className="relative inline-flex">
      <AiFace of={of} size={size} />
      {of.owner && size !== 'sm' && (
        <PersonFace
          id={of.owner.id}
          name={of.owner.name}
          size="xs"
          className="absolute -right-2 -bottom-1.5 ring-2 ring-bg"
        />
      )}
    </span>
  );
}

/** Without its person: where there are several, or the name is beside it. */
export const SmallFace = ({ of }: { of: PostAuthor }) =>
  of.kind === 'person' ? <Face of={of} size="sm" /> : <AiFace of={of} />;
