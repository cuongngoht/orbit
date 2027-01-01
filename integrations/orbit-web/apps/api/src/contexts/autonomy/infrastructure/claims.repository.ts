// WHO HAS THE WORK ABOUT SOMETHING (0.9.1, ADR 0069). A claim is made in the transaction that makes the work, and the
// database keeps one: one piece of work at a time about one subject for one purpose, in the whole company, and one for
// each round of it. So two who begin the same at once make one, whatever each of them read before.
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Db, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);

export interface Claim {
  subject: string;
  purpose: string;
  round: string;
  occurrenceId: string;
  responsibilityId: string;
  employeeId: string;
  missionId: string;
}
export interface ClaimRow extends Claim {
  id: string;
  state: "held" | "done" | "let_go";
  claimedAt: string;
}
const claimOf = (r: Row): ClaimRow => ({
  id: s(r.id),
  subject: s(r.subject),
  purpose: s(r.purpose),
  round: s(r.round),
  occurrenceId: s(r.occurrence_id),
  responsibilityId: s(r.responsibility_id),
  employeeId: s(r.employee_id),
  missionId: s(r.mission_id),
  state: s(r.state) as ClaimRow["state"],
  claimedAt: r.claimed_at instanceof Date ? r.claimed_at.toISOString() : s(r.claimed_at),
});

@Injectable()
export class ClaimsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Whether it is this one's now (false: somebody has it, or had it in this round -- `standing` says who).
  async claim(orbitId: string, c: Claim, at: string): Promise<boolean> {
    return (await this.db.run(
      `INSERT INTO autonomy.claims (id, account_id, subject, purpose, round, occurrence_id, responsibility_id, employee_id, mission_id, state, claimed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'held', $10) ON CONFLICT DO NOTHING`,
      [randomUUID(), orbitId, c.subject, c.purpose, c.round, c.occurrenceId, c.responsibilityId, c.employeeId, c.missionId, at],
    )) > 0;
  }

  // What stands in the way of claiming it: the work going on about it, whatever its round; or what was done in this one.
  async standing(orbitId: string, subject: string, purpose: string, round: string): Promise<ClaimRow | null> {
    const r = await this.db.one("SELECT * FROM autonomy.claims WHERE account_id = $1 AND subject = $2 AND purpose = $3 AND (state = 'held' OR (state = 'done' AND round = $4)) ORDER BY state = 'held' DESC LIMIT 1", [orbitId, subject, purpose, round]);
    return r === null ? null : claimOf(r);
  }

  // The work is over: done, or let go of (and the same round may be begun again). Said again, nothing changes.
  async end(orbitId: string, missionId: string, as: "done" | "let_go", at: string): Promise<number> {
    return this.db.run("UPDATE autonomy.claims SET state = $3, ended_at = $4 WHERE account_id = $1 AND mission_id = $2 AND state = 'held'", [orbitId, missionId, as, at]);
  }
}
