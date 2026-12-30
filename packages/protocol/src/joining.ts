import { z } from 'zod';
import { idOf } from './common';

/** Who could be in a project and is not yet, and where people are added on GitHub (protocol 1.24.0). */

export const JoiningRepository = z.object({
  /** "owner/name". */
  name: z.string(),
  /** GitHub's page on which people get access. */
  accessUrl: z.string().url(),
  /** Who can push and has not joined, by GitHub name. Absent: GitHub did not say. */
  waiting: z.array(z.string()).optional(),
});
export type JoiningRepository = z.infer<typeof JoiningRepository>;

/** For the founder only. */
export const Joining = z.object({
  /** The one on GitHub that people join through. Null: nobody can join this project by themselves. */
  repository: JoiningRepository.nullable(),
});
export type Joining = z.infer<typeof Joining>;

/** Which of the caller's own organizations has this channel. */
export const ChannelOrganization = z.object({ workspaceId: idOf('workspace') });
export type ChannelOrganization = z.infer<typeof ChannelOrganization>;

export const JOINING_ROUTES = {
  joining: { method: 'GET', path: '/projects/:project/joining' },
  channelOrganization: { method: 'GET', path: '/channels/:channel/organization' },
} as const;
