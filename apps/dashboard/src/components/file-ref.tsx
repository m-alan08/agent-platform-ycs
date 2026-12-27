'use client';

import type { ChatRef } from '@ycs/protocol';

/** Where an answer is, for what a person can do with something in it. */
export interface RefPlace {
  chatId: string;
  runId: string;
  partId: string;
  /** Set for the person whose chat it is, also when the answer is over. */
  me: string | undefined;
}

/**
 * A file that an AI named, in its place in the answer. `label`: the words of the link. `alone`: it
 * stands in a paragraph of its own, so there is room for its beginning.
 */
export function FileRef({
  label,
}: {
  of: ChatRef;
  label: string;
  alone: boolean;
  place: RefPlace | undefined;
}) {
  return <>{label}</>;
}
