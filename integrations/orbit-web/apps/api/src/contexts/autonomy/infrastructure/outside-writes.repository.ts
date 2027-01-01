// WHAT EMPLOYEES' WORK WROTE OUTSIDE THAT COMES BACK AS AN EVENT (0.9.1, ADR 0069), kept before it is written: whoever finds
// that event knows what it came of (domain/came-of.ts). Names and numbers alone: never what was written.
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import type { OutsideWrite } from "../domain/came-of.js";
import { ORIGIN, originOf } from "./origins.js";

const s = (v: unknown): string => String(v);
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));

export type ToWrite = { repositoryId: string; branch: string } | { thing: string; state: string };

// How many of what was written lately are looked through for one look, the newest first.
const MOST = 500;

@Injectable()
export class OutsideWritesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async keep(orbitId: string, missionId: string, w: ToWrite, at: string): Promise<string> {
    const id = randomUUID();
    const [repositoryId, branch, thing, state] = "thing" in w ? [null, null, w.thing, w.state] : [w.repositoryId, w.branch, null, null];
    await this.db.query(
      "INSERT INTO autonomy.outside_writes (id, account_id, mission_id, what, repository_id, branch, thing, state, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [id, orbitId, missionId, "thing" in w ? "state" : "pull_request", repositoryId, branch, thing, state, at],
    );
    return id;
  }

  // The pull request has its number.
  async numbered(orbitId: string, id: string, number: number): Promise<void> {
    await this.db.query("UPDATE autonomy.outside_writes SET number = $3 WHERE account_id = $1 AND id = $2 AND what = 'pull_request'", [orbitId, id, number]);
  }

  // What was written in these repositories, and to these things, since a moment.
  async about(orbitId: string, of: { repositories: readonly string[]; things: readonly string[] }, since: string): Promise<OutsideWrite[]> {
    if (of.repositories.length === 0 && of.things.length === 0) return [];
    const rows = await this.db.query(
      `SELECT w.*, ${ORIGIN.of} FROM (
          (SELECT * FROM autonomy.outside_writes WHERE account_id = $1 AND what = 'pull_request' AND repository_id = ANY($2) AND at >= $4 ORDER BY at DESC LIMIT $5)
          UNION ALL (SELECT * FROM autonomy.outside_writes WHERE account_id = $1 AND what = 'state' AND thing = ANY($3) AND at >= $4 ORDER BY at DESC LIMIT $5)) w
         JOIN workforce.missions m ON m.account_id = w.account_id AND m.id = w.mission_id
         ${ORIGIN.from}
        ORDER BY w.at DESC, w.id`,
      [orbitId, of.repositories, of.things, since, MOST],
    );
    return rows.map((r) => ({
      repositoryId: text(r.repository_id), branch: text(r.branch), number: r.number === null ? null : Number(r.number), thing: text(r.thing), state: text(r.state), at: iso(r.at), missionId: s(r.mission_id), ...originOf(r),
    }));
  }
}
