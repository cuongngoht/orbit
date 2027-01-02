// WHO HAS THE WORK ABOUT SOMETHING (0.9.1, ADR 0069). A claim is made in the transaction that makes the work, and the
// database keeps one: one piece of work at a time about one subject for one purpose, in the whole company, and one for
// each round of it. So two who begin the same at once make one, whatever each of them read before.
//
// HOW THAT WORK STANDS is never read from here: it is asked of its mission, every time. What a claim says of itself is only
// what the database counts by, and is brought up to that (`settle`) by whoever is about to make the next one.
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, MissionState } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));

// One thing, in one round of it.
export interface ThingInRound {
  subject: string;
  round: string;
}
// Whose work it is, and what for.
export interface Claimant {
  purpose: string;
  occurrenceId: string;
  responsibilityId: string;
  employeeId: string;
  missionId: string;
}
// Work about one thing, by its mission.
export interface ClaimedWork extends ThingInRound {
  employeeId: string;
  missionId: string;
  mission: MissionState;
  root: AssignmentState;
  // Whether it was one of several things that work was given.
  among: boolean;
  claimedAt: string;
}
const workOf = (r: Row): ClaimedWork => ({
  subject: s(r.subject),
  round: s(r.round),
  employeeId: s(r.employee_id),
  missionId: s(r.mission_id),
  mission: s(r.mission_state) as MissionState,
  root: s(r.root_state) as AssignmentState,
  among: r.among === true,
  claimedAt: iso(r.claimed_at),
});

// How much work about one thing is looked through, the last begun first.
const OF_ONE = 20;

@Injectable()
export class ClaimsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What of these is this one's now: all of it that nobody is at, and nobody did in this round. (`among`: they are several
  // things its work was given.)
  async claim(orbitId: string, c: Claimant, things: readonly ThingInRound[], among: boolean, at: string): Promise<number> {
    if (things.length === 0) return 0;
    return this.db.run(
      `INSERT INTO autonomy.claims (id, account_id, subject, purpose, round, occurrence_id, responsibility_id, employee_id, mission_id, state, claimed_at, among)
       SELECT t.id, $1, t.subject, $5, t.round, $6, $7, $8, $9, 'held', $10, $11 FROM unnest($2::uuid[], $3::text[], $4::text[]) AS t (id, subject, round) ON CONFLICT DO NOTHING`,
      [orbitId, things.map(() => randomUUID()), things.map((t) => t.subject), things.map((t) => t.round), c.purpose, c.occurrenceId, c.responsibilityId, c.employeeId, c.missionId, at, among],
    );
  }

  // The work about each of these for one purpose, whoever began it by themselves, that goes on or came to its end.
  async works(orbitId: string, subjects: readonly string[], purpose: string): Promise<ClaimedWork[]> {
    if (subjects.length === 0) return [];
    const rows = await this.db.query(
      `SELECT c.*, m.state AS mission_state, a.state AS root_state FROM unnest($2::text[]) AS t (subject)
         CROSS JOIN LATERAL (SELECT * FROM autonomy.claims x WHERE x.account_id = $1 AND x.subject = t.subject AND x.purpose = $3 AND x.state <> 'let_go' ORDER BY x.claimed_at DESC, x.id LIMIT ${OF_ONE}) c
         JOIN workforce.missions m ON m.account_id = $1 AND m.id = c.mission_id AND m.state IN ('open', 'completed')
         JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = m.id AND a.parent_id IS NULL`,
      [orbitId, subjects, purpose],
    );
    return rows.map(workOf);
  }

  // How often somebody began to work on this for one purpose since then, whatever became of that.
  async begunOn(orbitId: string, subject: string, purpose: string, since: string): Promise<number> {
    return Number((await this.db.one("SELECT count(DISTINCT mission_id) AS n FROM autonomy.claims WHERE account_id = $1 AND subject = $2 AND purpose = $3 AND claimed_at >= $4", [orbitId, subject, purpose, since]))?.n ?? 0);
  }

  // What the employee of this mission did about the same before, and for the same: their other missions, the last begun first.
  async before(orbitId: string, missionId: string, limit: number): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT x.mission_id FROM autonomy.claims c
         JOIN autonomy.claims x ON x.account_id = c.account_id AND x.subject = c.subject AND x.purpose = c.purpose AND x.employee_id = c.employee_id AND x.state <> 'let_go' AND NOT x.among AND x.claimed_at < c.claimed_at AND x.mission_id <> c.mission_id
        WHERE c.account_id = $1 AND c.mission_id = $2 AND NOT c.among GROUP BY x.mission_id ORDER BY max(x.claimed_at) DESC, x.mission_id LIMIT $3`,
      [orbitId, missionId, limit],
    );
    return rows.map((r) => s(r.mission_id));
  }

  // The claims on these brought up to how their work stands: what was handed in or done is at work no more, and what was let
  // go of stands for nothing -- its round may be begun again. (What was handed in and sent back is at work again, and its claim
  // still says it is over: whoever asks its mission is told so.)
  async settle(orbitId: string, subjects: readonly string[], purpose: string, at: string): Promise<number> {
    if (subjects.length === 0) return 0;
    return this.db.run(
      `UPDATE autonomy.claims c SET state = n.state, ended_at = coalesce(c.ended_at, $4)
         FROM (SELECT x.id, CASE WHEN m.state IN ('cancelled', 'failed') THEN 'let_go' WHEN m.state = 'completed' OR a.state = 'AWAITING_ACCEPTANCE' THEN 'done' ELSE 'held' END AS state
                 FROM autonomy.claims x
                 JOIN workforce.missions m ON m.account_id = x.account_id AND m.id = x.mission_id
                 JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
                WHERE x.account_id = $1 AND x.subject = ANY($2) AND x.purpose = $3 AND x.state <> 'let_go') n
        WHERE c.account_id = $1 AND c.id = n.id AND n.state <> 'held' AND n.state <> c.state`,
      [orbitId, subjects, purpose, at],
    );
  }
}
