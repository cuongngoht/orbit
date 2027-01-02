// WHAT EMPLOYEES' OWN WORK HOLDS NOW, AND WHAT ITS AI CONNECTIONS ARE AT (0.9.1, ADR 0069): read from the runs themselves each
// time it is asked, so nothing has to be given back when one ends, is cut off or changes hands. Whoever decides by it asks
// while nobody else admits anything (admission.service.ts); whoever shows it asks the same.
import { Inject, Injectable } from "@nestjs/common";
import type { RuntimeKind } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import type { OwnHeld } from "../domain/own-work.js";

// The mission something was begun as that a responsibility found, of a mission (`m`: its alias) or of a check of what came of it.
export const begunAs = (m: string): string => `(CASE WHEN ${m}.origin_kind = 'check' THEN ${m}.origin_ref::uuid ELSE ${m}.id END)`;

// A PIECE OF WORK THAT IS A COLLEAGUE'S CHECK of what such a mission came to (`a`: an assignment's alias): it is no result of its own.
export const isACheck = (a: string): string => `EXISTS (SELECT 1 FROM workforce.missions checks WHERE checks.account_id = ${a}.account_id AND checks.id = ${a}.mission_id AND checks.origin_kind = 'check')`;

// A MISSION THAT NOBODY GAVE (`m`: its alias): something a responsibility of an employee found began it -- not a person who had
// it run -- and it is its employee's own still: whoever hands it over gives it like any other work. What its employee gives
// colleagues of it is part of it, and so is a colleague's check of what came of it.
export const isOwnWork = (m: string): string => `(COALESCE(${m}.origin_kind IN ('responsibility', 'check'), false)
  AND EXISTS (SELECT 1 FROM workforce.assignments own_root WHERE own_root.account_id = ${m}.account_id AND own_root.mission_id = ${m}.id AND own_root.parent_id IS NULL AND own_root.apart)
  AND EXISTS (SELECT 1 FROM autonomy.occurrences own_start WHERE own_start.account_id = ${m}.account_id AND own_start.mission_id = ${begunAs(m)} AND own_start.began_at IS NOT NULL AND own_start.what <> 'manual'))`;

// AN ATTEMPT IN THAT LANE (`r`: a run's alias): of a mission that is its employee's own still, whether that found it or a person
// had it run.
export const isApart = (r: string): string => `EXISTS (SELECT 1 FROM workforce.assignments own_part JOIN workforce.assignments own_root ON own_root.account_id = own_part.account_id AND own_root.mission_id = own_part.mission_id AND own_root.parent_id IS NULL AND own_root.apart
    WHERE own_part.account_id = ${r}.account_id AND own_part.id = ${r}.assignment_id)`;

const LIVE = "('starting', 'running', 'unknown')";

// An AI connection: how many runs it has now -- an attempt, an answer, a chat, a question of Research -- and how many of them
// are own work's; and until when its provider said there is no more (null: it did not, or that is over).
export interface ConnectionUseNow {
  id: string;
  label: string;
  runtime: RuntimeKind;
  running: number;
  own: number;
  limitedUntil: string | null;
}

@Injectable()
export class OwnWorkReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What it holds of this server, company by company (none: it holds nothing). Its workspaces are `storage`'s to say.
  async held(): Promise<Map<string, OwnHeld>> {
    const rows = await this.db.query(
      `SELECT h.account_id, sum(h.cpu_millis) AS cpu, sum(h.memory_mib) AS memory, count(*) AS n FROM (
         SELECT c.account_id, c.cpu_millis, c.memory_mib
           FROM workforce.compute_reservations c
           JOIN workforce.runs r ON r.account_id = c.account_id AND r.id = c.run_id
           JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
           JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
          WHERE c.released_at IS NULL AND ${isOwnWork("m")}
         UNION ALL
         SELECT account_id, cpu_millis, memory_mib FROM workforce.conversation_runs WHERE purpose = 'triage' AND reserved_at IS NOT NULL AND released_at IS NULL
       ) h GROUP BY h.account_id`,
    );
    return new Map(rows.map((r) => [String(r.account_id), { cpuMillis: Number(r.cpu), memoryMiB: Number(r.memory), running: Number(r.n), storageMiB: 0 }]));
  }

  // What its workspaces may fill, those of results that wait for their owner too (MiB, by company).
  async storage(accounts: readonly string[]): Promise<Map<string, number>> {
    if (accounts.length === 0) return new Map();
    const rows = await this.db.query(
      `WITH trees AS MATERIALIZED (SELECT account_id, owner_ref::uuid AS assignment_id, committed_mib FROM workforce.storage_usage WHERE category = 'scratch' AND account_id = ANY($1::uuid[]))
       SELECT t.account_id, sum(t.committed_mib) AS mib
         FROM trees t
         JOIN workforce.assignments a ON a.account_id = t.account_id AND a.id = t.assignment_id
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
        WHERE ${isOwnWork("m")} GROUP BY t.account_id`,
      [accounts],
    );
    return new Map(rows.map((r) => [String(r.account_id), Number(r.mib)]));
  }

  // Every AI connection of these companies, as it is used now. (What names none runs on its runtime's default one, as whoever
  // starts it picks it: the default first, then the oldest.)
  async connections(accounts: readonly string[]): Promise<Map<string, ConnectionUseNow[]>> {
    const of = new Map<string, ConnectionUseNow[]>(accounts.map((id) => [id, []]));
    if (accounts.length === 0) return of;
    const rows = await this.db.query(
      `SELECT id, account_id, label, runtime, CASE WHEN limited_until > now() THEN limited_until END AS limited_until
         FROM app.ai_connections WHERE account_id = ANY($1::uuid[]) AND removed_at IS NULL ORDER BY account_id, runtime, is_default DESC, created_at, id`,
      [accounts],
    );
    for (const r of rows) of.get(String(r.account_id))?.push({ id: String(r.id), label: String(r.label), runtime: String(r.runtime) as RuntimeKind, running: 0, own: 0, limitedUntil: r.limited_until === null ? null : new Date(String(r.limited_until)).toISOString() });
    const runs = await this.db.query(
      `SELECT l.account_id, l.connection_id, l.runtime, count(*) AS n, count(*) FILTER (WHERE l.own) AS own FROM (
         SELECT r.account_id, r.requested->>'connectionId' AS connection_id, COALESCE(r.requested->>'runtime', 'claude') AS runtime, ${isOwnWork("m")} AS own
           FROM workforce.runs r
           JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
           JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
          WHERE r.account_id = ANY($1::uuid[]) AND r.state IN ${LIVE}
         UNION ALL
         SELECT account_id, requested->>'connectionId', COALESCE(requested->>'runtime', 'claude'), purpose = 'triage'
           FROM workforce.conversation_runs WHERE account_id = ANY($1::uuid[]) AND state IN ('starting', 'running')
         UNION ALL
         SELECT r.account_id, s.connection_id::text, s.runtime, false
           FROM app.runs r JOIN app.sessions s ON s.account_id = r.account_id AND s.id = r.session_id WHERE r.account_id = ANY($1::uuid[]) AND r.status = 'running'
         UNION ALL
         SELECT r.account_id, s.connection_id::text, s.runtime, false
           FROM research.research_runs r JOIN research.research_sessions s ON s.account_id = r.account_id AND s.id = r.session_id WHERE r.account_id = ANY($1::uuid[]) AND r.status = 'running'
       ) l GROUP BY l.account_id, l.connection_id, l.runtime`,
      [accounts],
    );
    for (const r of runs) {
      const its = of.get(String(r.account_id)) ?? [];
      const c = r.connection_id === null ? its.find((x) => x.runtime === String(r.runtime)) : its.find((x) => x.id === String(r.connection_id));
      if (c === undefined) continue;
      c.running += Number(r.n);
      c.own += Number(r.own);
    }
    return of;
  }
}
