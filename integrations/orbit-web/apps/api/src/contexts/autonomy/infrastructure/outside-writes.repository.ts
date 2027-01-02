// WHAT EMPLOYEES' WORK WROTE OUTSIDE THAT COMES BACK AS AN EVENT (0.9.1, ADR 0069), kept before it is written: whoever finds
// that event knows what it came of (domain/came-of.ts). Names and numbers alone: never what was written.
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { lineOf } from "../../shared/domain.js";
import type { OutsideWrite } from "../domain/came-of.js";
import type { Repository } from "../domain/places.js";
import { ORIGIN, originOf } from "./origins.js";

const s = (v: unknown): string => String(v);
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));

export type ToWrite = { repositoryId: string; branch: string; commit: string; files: readonly string[] } | { thing: string; state: string };

// A pull request of a mission's, as it was proposed, and the company's repository it is in.
export interface Pull {
  repository: Repository;
  branch: string;
  number: number;
  commit: string;
  files: string[];
  at: string;
}

// How many of what was written lately are looked through for one look, the newest first.
const MOST = 500;
// How many files of a change are named, how long a name is, and how many changes of one mission are looked at.
const FILES = 200;
const NAME = 500;
const PULLS = 20;

@Injectable()
export class OutsideWritesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async keep(orbitId: string, missionId: string, w: ToWrite, at: string): Promise<string> {
    const id = randomUUID();
    const pull = "thing" in w ? null : w;
    const [thing, state] = "thing" in w ? [w.thing, w.state] : [null, null];
    await this.db.query(
      `INSERT INTO autonomy.outside_writes (id, account_id, mission_id, what, repository_id, branch, thing, state, at, head_commit, files, handed_in)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::text[], (SELECT count(*) FROM workforce.handoffs h JOIN workforce.assignments a ON a.account_id = h.account_id AND a.id = h.assignment_id
                WHERE a.account_id = $2 AND a.mission_id = $3 AND a.parent_id IS NULL))`,
      [id, orbitId, missionId, pull === null ? "state" : "pull_request", pull?.repositoryId ?? null, pull?.branch ?? null, thing, state, at, pull?.commit ?? null, pull === null ? null : pull.files.slice(0, FILES).map((f) => lineOf(f, NAME))],
    );
    return id;
  }

  // The pull requests that stand for what a mission handed in as its nth: of each repository those proposed since the hand-in
  // before -- or, where none was, those that were proposed last. (One that waited for approval comes after the hand-in it is of.)
  // `until`: as it was then, when somebody looked at that hand-in (null: as it is).
  async standingFor(orbitId: string, missionId: string, revision: number, until: string | null = null): Promise<Pull[]> {
    const rows = await this.db.query(
      `SELECT * FROM (
         SELECT w.branch, w.number, w.head_commit, w.files, w.at, w.id AS write_id, c.id, c.source, c.external_id, c.full_name, c.owner, c.project, c.name, rank() OVER (PARTITION BY w.repository_id ORDER BY least(w.handed_in, $3 - 1) DESC) AS turn
           FROM autonomy.outside_writes w JOIN workforce.repository_catalog c ON c.account_id = w.account_id AND c.id = w.repository_id
          WHERE w.account_id = $1 AND w.mission_id = $2 AND w.what = 'pull_request' AND w.number IS NOT NULL AND w.head_commit IS NOT NULL AND ($4::timestamptz IS NULL OR w.at <= $4)) x
        WHERE x.turn = 1 ORDER BY x.at, x.write_id LIMIT ${PULLS}`,
      [orbitId, missionId, revision, until],
    );
    return rows.map((r) => ({
      repository: { id: s(r.id), source: s(r.source) as Repository["source"], externalId: s(r.external_id), fullName: s(r.full_name), owner: s(r.owner), project: text(r.project), name: s(r.name) },
      branch: s(r.branch), number: Number(r.number), commit: s(r.head_commit), files: (r.files as unknown[] | null ?? []).map(s), at: iso(r.at),
    }));
  }

  // Of the pull requests a mission's attempts asked somebody's approval for, how many wait for that or are on their way, and how
  // many were not approved.
  async approvalsOf(orbitId: string, missionId: string): Promise<{ waiting: number; refused: number }> {
    const r = await this.db.one(
      `SELECT count(*) FILTER (WHERE p.state IN ('pending', 'granted') OR (p.state = 'consumed' AND p.outcome IS NULL)) AS waiting, count(*) FILTER (WHERE p.state IN ('rejected', 'expired')) AS refused
         FROM governance.run_bindings b JOIN governance.approvals p ON p.account_id = b.account_id AND p.run_id = b.run_id AND p.action = 'connector.write' AND p.params->>'operation' = 'pull_request'
        WHERE b.account_id = $1 AND b.mission_id = $2`,
      [orbitId, missionId],
    );
    return { waiting: Number(r?.waiting ?? 0), refused: Number(r?.refused ?? 0) };
  }

  // Whether a mission's own work changed how this stands where it is kept.
  async changed(orbitId: string, missionId: string, thing: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS x FROM autonomy.outside_writes WHERE account_id = $1 AND mission_id = $2 AND what = 'state' AND thing = $3 LIMIT 1", [orbitId, missionId, thing])) !== null;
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
