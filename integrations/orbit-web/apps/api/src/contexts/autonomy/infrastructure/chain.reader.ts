// WHAT CAME OF SOMETHING FOUND, READ WHERE EACH STEP OF IT IS KEPT (0.9.1, ADR 0069): its mission, and the thing itself as its
// provider was last heard of it. What the Factory made of it is the Factory's to say. Read only.
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, AutonomyChainView, ChainWorkState, MissionState } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { standsOf } from "../domain/already.js";
import type { Occurrence } from "../domain/occurrence.js";
import { TODAY } from "../domain/today-findings.js";

const STATES = { at_work: "at_work", handed_in: "handed_in", done: "accepted" } as const;
const stateOf = (mission: MissionState, root: AssignmentState): ChainWorkState => {
  const stands = standsOf(mission, root);
  return stands === null ? "ended" : STATES[stands];
};
// What Orbit Today concluded of something nobody can read any more says nothing of it.
const UNREAD = ["access_lost", "moved", "unknown"];
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

@Injectable()
export class ChainReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  async work(orbitId: string, missionId: string): Promise<AutonomyChainView["work"]> {
    const r = await this.db.one("SELECT m.title, m.state, a.state AS root FROM workforce.missions m JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL WHERE m.account_id = $1 AND m.id = $2", [orbitId, missionId]);
    return r === null ? null : { missionId, title: String(r.title), state: stateOf(String(r.state) as MissionState, String(r.root) as AssignmentState) };
  }

  // (Of what Orbit Web itself has, and of a message, there is no such word.)
  there(orbitId: string, o: Pick<Occurrence, "source" | "entry" | "subject">): Promise<AutonomyChainView["there"]> {
    return o.source === TODAY ? this.onToday(orbitId, o.entry) : this.heard(orbitId, o.subject);
  }

  private async onToday(orbitId: string, entry: string | null): Promise<AutonomyChainView["there"]> {
    const r = entry === null ? null : await this.db.one("SELECT provider_state, status, verified_at FROM today.items WHERE account_id = $1 AND id = $2 AND emptied_at IS NULL", [orbitId, entry]);
    return r === null ? null : { state: String(r.provider_state) || null, open: UNREAD.includes(String(r.status)) ? null : r.status !== "closed", asOf: iso(r.verified_at) };
  }

  private async heard(orbitId: string, subject: string): Promise<AutonomyChainView["there"]> {
    const r = await this.db.one(
      `SELECT v.news ->> 'state' AS state, v.news -> 'open' AS open, coalesce(v.thing_at, v.received_at) AS at
         FROM automation.event_sources q CROSS JOIN LATERAL (
              SELECT news, thing_at, received_at FROM automation.incoming_events WHERE account_id = q.account_id AND source_id = q.id AND thing = $2 AND news IS NOT NULL ORDER BY thing_at DESC, received_at DESC LIMIT 1) v
        WHERE q.account_id = $1 ORDER BY at DESC LIMIT 1`,
      [orbitId, subject],
    );
    return r === null ? null : { state: r.state === null ? null : String(r.state), open: typeof r.open === "boolean" ? r.open : null, asOf: iso(r.at) };
  }
}
