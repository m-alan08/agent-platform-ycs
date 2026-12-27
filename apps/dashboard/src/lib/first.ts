/**
 * Which of several places that name the same thing comes first on the page. An answer can name one
 * file many times and shows it once.
 */
export function firstOf<Place>(before: (a: Place, b: Place) => boolean) {
  const groups = new Map<string, Map<Place, (first: boolean) => void>>();
  const tell = (group: Map<Place, (first: boolean) => void>) => {
    const [first] = [...group.keys()].sort((a, b) => (before(a, b) ? -1 : 1));
    group.forEach((say, place) => say(place === first));
  };
  /** Says at once whether this one is first, and again when that changes. */
  return (key: string, place: Place, say: (first: boolean) => void): (() => void) => {
    const group = groups.get(key) ?? new Map<Place, (first: boolean) => void>();
    groups.set(key, group.set(place, say));
    tell(group);
    return () => {
      group.delete(place);
      if (group.size) tell(group);
      else if (groups.get(key) === group) groups.delete(key);
    };
  };
}
