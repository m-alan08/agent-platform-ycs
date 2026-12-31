import type { PostAuthor } from '@ycs/protocol';
import { kindOf } from '@/lib/ai-faces';
import { cx } from '@/lib/format';
import { hueOf, initial } from '@/lib/channels';
import { AiPortrait } from '../ai-faces';
import { useTeam } from './data';

const SIZES = {
  xs: 'size-4 rounded text-2xs',
  sm: 'size-5 rounded text-2xs',
  md: 'size-7 rounded-lg text-body',
  lg: 'size-9 rounded-lg text-lg',
};
type Size = keyof typeof SIZES;
/** In a row an AI is smaller than its person. */
const AI_SIZES: Record<Size, string> = { xs: 'size-4', sm: 'size-4', md: 'size-7', lg: 'size-9' };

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
  const team = useTeam().map((p) => p.id);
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
  lively,
}: {
  of: Pick<PostAuthor, 'provider' | 'app' | 'kind'>;
  size?: Size;
  /** Not connected: asleep, without its colour. */
  off?: boolean;
  lively?: boolean;
}) {
  return (
    <AiPortrait
      kind={kindOf(of)}
      state={off ? 'asleep' : 'awake'}
      lively={lively}
      className={AI_SIZES[size]}
    />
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
          className="absolute -right-2 -bottom-2 box-content border-2 border-bg"
        />
      )}
    </span>
  );
}

/** Without its person: where there are several, or the name is beside it. */
export const SmallFace = ({ of }: { of: PostAuthor }) =>
  of.kind === 'person' ? <Face of={of} size="sm" /> : <AiFace of={of} />;
