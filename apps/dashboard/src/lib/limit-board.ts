import { LIMIT_BOARD_DAYS, type LimitBoardAi } from '@ycs/protocol';
import { kindOf } from './ai-faces';
import { type UsageRow, usageRows } from './usage';

export interface BoardAi {
  id: string;
  name: string;
  /** Its limits as they read now, the five hours first. */
  rows: UsageRow[];
  /** In place of the rows, where nothing was read. */
  none: string;
  /** How often it reached its limit and another AI took over, in the days counted. */
  counts: string;
  /** "Ran out of Claude on 4 of 5 days", where it did on more than one day. */
  ranOut: string;
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** Why there is nothing to show. Cursor never says; Grok says only on a paid plan. */
function noneOf(ai: LimitBoardAi): string {
  const kind = kindOf(ai);
  if (kind === 'cursor') return 'Cursor gives no reading';
  if (kind === 'grok') return 'No reading. Grok’s free plan gives none';
  return 'No reading yet';
}

/**
 * One AI on the founder's board. The days are the viewer's own: today and the six before. Every
 * number is a count of what the server recorded; where it recorded nothing, nothing is said.
 */
export function boardAi(ai: LimitBoardAi, now = new Date()): BoardAi {
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - (LIMIT_BOARD_DAYS - 1));
  const counted = (at: string[]) => at.map((t) => new Date(t)).filter((d) => d >= from && d <= now);
  const days = (at: Date[]) => new Set(at.map((d) => d.toDateString()));
  const reached = counted(ai.reached);
  const takeovers = counted(ai.takeovers).length;
  const used = days([...counted(ai.usedAt), ...reached]);
  const out = days(reached).size;
  const rows = usageRows(ai, now);
  return {
    id: ai.id,
    name: ai.name,
    rows,
    none: rows.length ? '' : noneOf(ai),
    counts: reached.length
      ? `Limit reached ${times(reached.length)}` +
        (takeovers ? `, another AI took over ${times(takeovers)}` : '') +
        ` in ${LIMIT_BOARD_DAYS} days`
      : takeovers
        ? `Another AI took over ${times(takeovers)} in ${LIMIT_BOARD_DAYS} days`
        : used.size
          ? `No limit reached in ${LIMIT_BOARD_DAYS} days`
          : '',
    ranOut: out > 1 ? `Ran out of ${ai.name} on ${out} of ${used.size} days` : '',
  };
}
