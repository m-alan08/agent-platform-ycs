'use client';

import { type RefObject, useLayoutEffect, useState } from 'react';
import { firstOf } from '@/lib/first';

const join = firstOf<Element>(
  (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
);

/** Whether this is the first place on the page with this key. Null as the key: it does not count. */
export function useFirst(place: RefObject<Element | null>, key: string | null): boolean {
  const [first, setFirst] = useState(false);
  // Before anything is painted, so that nothing shows twice and goes again.
  useLayoutEffect(() => {
    if (key === null || !place.current) return;
    return join(key, place.current, setFirst);
  }, [place, key]);
  return first;
}
