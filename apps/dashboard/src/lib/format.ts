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

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-6)}` : id);

export const humanize = (s: string) => s.replace(/_/g, ' ');

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');
