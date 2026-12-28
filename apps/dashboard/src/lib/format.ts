export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const diff = Math.round((now - Date.parse(iso)) / 1000);
  if (Number.isNaN(diff)) return '—';
  // Also covers a server whose clock runs slightly ahead of this machine's.
  const s = Math.abs(diff);
  if (s < 10) return 'just now';
  const say = (n: number, unit: string) => (diff < 0 ? `in ${n}${unit}` : `${n}${unit} ago`);
  if (s < 60) return say(s, 's');
  const m = Math.round(s / 60);
  if (m < 60) return say(m, 'm');
  const h = Math.round(m / 60);
  if (h < 24) return say(h, 'h');
  return say(Math.round(h / 24), 'd');
}

/** How long something has lasted: "12s", "5m", "2h", "3d". */
export function lasting(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-6)}` : id);

export const humanize = (s: string) => s.replace(/_/g, ' ');
/** The same, where it stands by itself: on a badge, over a list, in a menu. */
export const label = (s: string) => humanize(s).replace(/^./, (c) => c.toUpperCase());

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');
