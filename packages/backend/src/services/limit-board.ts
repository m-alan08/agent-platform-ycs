/**
 * The founder's board of limits: every teammate's AIs, how full each limit is and when it resets,
 * and for the last days each time one reached its limit and each time another AI took over. Counted
 * from what the server recorded, never from what an AI said. It holds no chat text and no task.
 */
import { type Agent, type LimitBoard, type LimitBoardAi, LIMIT_BOARD_DAYS } from '@ycs/protocol';
import { type Ctx, type Principal, docs, forbidden, iso, listMembers } from '@ycs/storage';
import { aiName } from './chats';
import { paceOf } from './pace';
import { currentUsage } from './usage';

/** The owner of the organisation alone: how much a teammate uses their own plan is not for peers. */
export function limitBoard(ctx: Ctx, p: Principal): LimitBoard {
  if (p.kind !== 'human' || p.role !== 'owner') throw forbidden('only the founder can see this');
  // A day more than is counted: whoever shows it cuts at the start of a day in their own time zone.
  const since = new Date(ctx.now().getTime() - (LIMIT_BOARD_DAYS + 1) * 86_400_000).toISOString();
  const times = (sql: string, ...params: string[]) =>
    ctx.db.all<{ at: string }>(sql, ...params).map((r) => r.at);
  const ai = (a: Agent): LimitBoardAi => {
    const usage = currentUsage(ctx, a.id);
    const pace = paceOf(ctx, a.id, usage);
    return {
      id: a.id,
      name: aiName(a),
      provider: a.provider,
      ...(a.app ? { app: a.app } : {}),
      usage,
      ...(pace.length ? { pace } : {}),
      reached: times(
        `SELECT read_at AS at FROM usage_readings
          WHERE agent_id = ? AND kind = 'limit' AND read_at >= ? ORDER BY seq`,
        a.id,
        since,
      ),
      takeovers: times(
        `SELECT created_at AS at FROM handoffs
          WHERE created_at >= ? AND json_extract(doc, '$.from.id') = ?
            AND json_extract(doc, '$.trigger') = 'usage_limit'
            AND json_extract(doc, '$.to.id') IS NOT NULL
          ORDER BY created_at`,
        since,
        a.id,
      ),
      // Every time zone's day begins on a quarter of an hour, so the first reading of each quarter
      // tells the days as well as all of them would.
      usedAt: times(
        `SELECT MIN(read_at) AS at FROM usage_readings
          WHERE agent_id = ? AND kind != 'limit' AND used_percent > 0 AND read_at >= ?
          GROUP BY substr(read_at, 1, 14) || (CAST(substr(read_at, 15, 2) AS INTEGER) / 15)
          ORDER BY at`,
        a.id,
        since,
      ),
    };
  };
  return {
    people: listMembers(ctx.db, p).map((m) => ({
      developerId: m.developerId,
      displayName: m.displayName,
      ais: docs<Agent>(
        ctx.db.all(
          'SELECT doc FROM agents WHERE developer_id = ? AND workspace_id = ? ORDER BY rowid',
          m.developerId,
          p.workspaceId,
        ),
      ).map(ai),
    })),
    generatedAt: iso(ctx),
  };
}
