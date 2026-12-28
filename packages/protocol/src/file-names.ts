/**
 * (1.22.0) Files by a part of their name, the likeliest first: the name begins with it, has it, the path
 * has it, or has its letters in this order.
 */
export function filesLike(files: readonly string[], typed: string, most = 20): string[] {
  const q = typed.toLowerCase();
  const rank = (path: string): number => {
    const p = path.toLowerCase();
    const name = p.slice(p.lastIndexOf('/') + 1);
    if (!q || name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (name.includes(q)) return 2;
    if (p.includes(q)) return 3;
    let at = 0;
    for (const letter of p) if (letter === q[at]) at++;
    return at === q.length ? 4 : -1;
  };
  return files
    .map((path) => ({ path, rank: rank(path) }))
    .filter((x) => x.rank >= 0)
    .sort(
      (a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path),
    )
    .slice(0, most)
    .map((x) => x.path);
}
