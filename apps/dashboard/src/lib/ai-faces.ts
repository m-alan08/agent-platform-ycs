import type { ChatAi, ChatListItem, PostAuthor } from '@ycs/protocol';
import { standingOf } from './states';

/** Which face an AI has. One of our own drawings each, never its maker's logo. */
export const KINDS = ['claude', 'codex', 'gemini', 'grok', 'cursor', 'other'] as const;
export type FaceKind = (typeof KINDS)[number];

export function kindOf({ provider, app }: Partial<Pick<PostAuthor, 'provider' | 'app'>>): FaceKind {
  if (provider === 'claude-code') return 'claude';
  if (provider === 'codex') return 'codex';
  return app === 'gemini' || app === 'grok' || app === 'cursor' ? app : 'other';
}

export const NAMES: Record<Exclude<FaceKind, 'other'>, string> = {
  claude: 'Claude',
  codex: 'ChatGPT',
  gemini: 'Gemini',
  grok: 'Grok',
  cursor: 'Cursor',
};

/** `asleep`: nobody would answer. `working`: the server says that it is at one of the person's chats. */
export type FaceState = 'awake' | 'working' | 'asleep';
export interface AiFaceOf {
  kind: FaceKind;
  name: string;
  state: FaceState;
}

/** The AIs a person has in a project, one face for each kind. Nothing here is guessed. */
export function facesOf({
  ais,
  chats,
  me,
  projectId,
  live,
}: {
  ais: ChatAi[];
  chats: Pick<ChatListItem, 'ownerId' | 'status'>[];
  me: string | undefined;
  projectId: string | undefined;
  /** Without the server nobody knows that what was at work still is. */
  live: boolean;
}): AiFaceOf[] {
  const busy = new Set(
    chats
      .filter((c) => live && c.ownerId === me && standingOf(c.status) === 'working')
      .map((c) => c.status.agentId),
  );
  const faces = new Map<FaceKind, AiFaceOf>();
  for (const a of ais) {
    if (!a.answers || !projectId || !a.projectIds.includes(projectId)) continue;
    const kind = kindOf(a);
    const there = a.connection === 'online' && !a.out;
    const state = !there ? 'asleep' : busy.has(a.id) ? 'working' : 'awake';
    const had = faces.get(kind);
    // Of several of one kind, the one that does most counts.
    if (had && (had.state === 'working' || state === 'asleep' || had.state === state)) continue;
    faces.set(kind, { kind, name: kind === 'other' ? a.name : NAMES[kind], state });
  }
  return KINDS.flatMap((k) => faces.get(k) ?? []);
}

const SAID: Record<FaceState, string> = {
  awake: 'ready',
  working: 'working',
  asleep: 'not connected',
};
export const sayFaces = (faces: AiFaceOf[]) =>
  faces.map((f) => `${f.name} ${SAID[f.state]}`).join(', ');
