// HOW MUCH OF THEIR DAY EMPLOYEES' OWN WORK TOOK, AND HOW MUCH IT MAY STILL TAKE (0.9.1, ADR 0069). Every number is read from the
// runs themselves when it is asked for. What goes on was given a time of its own when it started, and may take all of that: it
// is counted with it from the start, so nobody spends the same minutes twice, and with what it took once it has ended.
//
// It counts every attempt of what an employee began, whoever of the team made it and whether it found that itself or a person
// had it run, and what its AI was asked about what was found. What was handed over since is nobody's own work any more.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { AT_WORK, NO_MINUTES, type OwnMinutes, type OwnWorkUsed } from "../domain/limits.js";
import { READING_MINUTES } from "../domain/reading.js";

// Somebody, and when the day began that is asked about: their own, or their company's.
export interface OnADay {
  id: string;
  dayBegan: string;
}

// What one of them began by themselves, on their company's day.
export interface OwnUse extends OwnWorkUsed {
  employeeId: string;
  departmentId: string | null;
}

// What an AI CLI said a run cost, of everything of one day.
export interface Said {
  usd: number | null;
  reported: number;
  unknown: number;
}

// As many of the last pieces of work of one responsibility as what an attempt takes is measured by.
const MEASURED = 50;

const APART = "EXISTS (SELECT 1 FROM workforce.assignments root WHERE root.account_id = m.account_id AND root.mission_id = m.id AND root.parent_id IS NULL AND root.apart)";

@Injectable()
export class OwnUseReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What the attempts at the last pieces of a responsibility's work took, those that are over (null: there was none).
  async attempts(orbitId: string, responsibilityId: string): Promise<{ attempts: number; minutesEach: number } | null> {
    const r = await this.db.one(
      `SELECT count(*) AS n, avg(extract(epoch FROM r.ended_at - r.started_at)) / 60 AS minutes
         FROM (SELECT mission_id FROM autonomy.occurrences WHERE account_id = $1 AND responsibility_id = $2 AND began_at IS NOT NULL ORDER BY began_at DESC LIMIT ${MEASURED}) o
         JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = o.mission_id
         JOIN workforce.runs r ON r.account_id = $1 AND r.assignment_id = a.id AND r.started_at IS NOT NULL AND r.ended_at IS NOT NULL`,
      [orbitId, responsibilityId],
    );
    const n = Number(r?.n ?? 0);
    return n === 0 ? null : { attempts: n, minutesEach: Math.round(Number(r?.minutes) * 10) / 10 };
  }

  // (Nobody is left out: who used nothing has used nothing.)
  async minutes(orbitId: string, of: readonly OnADay[], now: string): Promise<Map<string, OwnMinutes>> {
    const all = new Map<string, OwnMinutes>(of.map((e) => [e.id, { ...NO_MINUTES }]));
    if (of.length === 0) return all;
    const rows = await this.db.query(
      `WITH days AS (SELECT * FROM unnest($2::uuid[], $3::timestamptz[]) AS d (employee_id, day)),
       runs AS (
         SELECT d.employee_id, d.day, r.state, r.started_at, r.ended_at, (r.resources->'requested'->>'timeoutMinutes')::numeric AS given, (m.run_ceiling->>'timeoutMinutes')::numeric AS asked
           FROM days d
           JOIN autonomy.occurrences o ON o.account_id = $1 AND o.employee_id = d.employee_id AND o.began_at IS NOT NULL
           JOIN workforce.missions m ON m.account_id = $1 AND m.id = o.mission_id AND (m.state = 'open' OR m.updated_at >= d.day) AND ${APART}
           JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = m.id
           JOIN workforce.runs r ON r.account_id = $1 AND r.assignment_id = a.id AND COALESCE(r.ended_at, $4) > d.day
         UNION ALL
         SELECT d.employee_id, d.day, c.state, c.started_at, c.ended_at, $5::numeric, $5::numeric
           FROM days d
           JOIN workforce.conversation_runs c ON c.account_id = $1 AND c.employee_id = d.employee_id AND c.purpose = 'triage' AND COALESCE(c.ended_at, $4) > d.day
            AND (c.started_at > d.day - interval '1 day' OR c.state IN ('requested', 'waiting', 'starting'))),
       spent AS (
         SELECT employee_id, state, given, asked,
                CASE WHEN started_at IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM least(COALESCE(ended_at, $4), $4) - greatest(started_at, day))) / 60 END AS today,
                CASE WHEN started_at IS NULL THEN 0 ELSE greatest(0, extract(epoch FROM day - started_at)) / 60 END AS before
           FROM runs)
       SELECT employee_id, sum(today) AS worked,
              COALESCE(sum(greatest(0, given - before - today)) FILTER (WHERE state IN ('starting', 'running', 'unknown')), 0) AS running,
              COALESCE(sum(asked) FILTER (WHERE state IN ('requested', 'waiting_for_resources', 'waiting')), 0) AS waiting
         FROM spent GROUP BY employee_id`,
      [orbitId, of.map((e) => e.id), of.map((e) => e.dayBegan), now, READING_MINUTES],
    );
    for (const r of rows) all.set(String(r.employee_id), { worked: Number(r.worked), running: Number(r.running), waiting: Number(r.waiting) });
    return all;
  }

  // Everybody of a company who began anything by themselves that goes on, or did so since its day began.
  async company(orbitId: string, dayBegan: string, now: string): Promise<OwnUse[]> {
    const rows = await this.db.query(
      `SELECT e.id, e.department_id, COALESCE(t.n, 0) AS today, COALESCE(w.n, 0) AS at_work
         FROM workforce.employees e
         LEFT JOIN (SELECT employee_id, count(*) AS n FROM autonomy.occurrences WHERE account_id = $1 AND began_at >= $2 GROUP BY employee_id) t ON t.employee_id = e.id
         LEFT JOIN (SELECT o.employee_id, count(*) AS n
                      FROM workforce.missions m
                      JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL AND a.apart AND a.state = ANY($3)
                      JOIN autonomy.occurrences o ON o.account_id = m.account_id AND o.mission_id = m.id AND o.began_at IS NOT NULL
                     WHERE m.account_id = $1 AND m.state = 'open' AND m.origin_kind = 'responsibility' GROUP BY o.employee_id) w ON w.employee_id = e.id
         LEFT JOIN (SELECT DISTINCT employee_id FROM workforce.conversation_runs WHERE account_id = $1 AND purpose = 'triage' AND started_at > $2::timestamptz - interval '1 day') q ON q.employee_id = e.id
         LEFT JOIN (SELECT DISTINCT o.employee_id
                      FROM workforce.missions m JOIN autonomy.occurrences o ON o.account_id = m.account_id AND o.mission_id = m.id AND o.began_at IS NOT NULL
                     WHERE m.account_id = $1 AND m.origin_kind = 'responsibility' AND m.updated_at >= $2) l ON l.employee_id = e.id
        WHERE e.account_id = $1 AND (t.n IS NOT NULL OR w.n IS NOT NULL OR q.employee_id IS NOT NULL OR l.employee_id IS NOT NULL)
        ORDER BY e.id`,
      [orbitId, dayBegan, AT_WORK],
    );
    const minutes = await this.minutes(orbitId, rows.map((r) => ({ id: String(r.id), dayBegan })), now);
    return rows.map((r) => ({ employeeId: String(r.id), departmentId: r.department_id === null ? null : String(r.department_id), atWork: Number(r.at_work), startedToday: Number(r.today), minutes: minutes.get(String(r.id)) ?? NO_MINUTES }));
  }

  // Who began each of these missions by themselves.
  async beginners(orbitId: string, missions: readonly string[]): Promise<Map<string, string>> {
    if (missions.length === 0) return new Map();
    const rows = await this.db.query("SELECT mission_id, employee_id FROM autonomy.occurrences WHERE account_id = $1 AND mission_id = ANY($2::uuid[]) AND began_at IS NOT NULL", [orbitId, missions]);
    return new Map(rows.map((r) => [String(r.mission_id), String(r.employee_id)]));
  }

  // What was said to have cost, of everything of theirs that ended since. (A run that never came to ask its AI cost nothing, and
  // is none of them.)
  async cost(orbitId: string, since: string): Promise<Said> {
    const r = await this.db.one(
      `SELECT sum(x.usd) AS usd, count(x.usd) AS reported, count(*) - count(x.usd) AS unknown FROM (
         SELECT (r.model_usage->>'costUsd')::numeric AS usd
           FROM workforce.missions m
           JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id
           JOIN workforce.runs r ON r.account_id = a.account_id AND r.assignment_id = a.id AND r.started_at IS NOT NULL AND r.ended_at >= $2
          WHERE m.account_id = $1 AND m.origin_kind = 'responsibility' AND (m.state = 'open' OR m.updated_at >= $2) AND ${APART}
         UNION ALL
         SELECT (c.model_usage->>'costUsd')::numeric FROM workforce.conversation_runs c WHERE c.account_id = $1 AND c.purpose = 'triage' AND c.started_at IS NOT NULL AND c.ended_at >= $2
       ) x`,
      [orbitId, since],
    );
    return { usd: r?.usd === null || r?.usd === undefined ? null : Number(r.usd), reported: Number(r?.reported ?? 0), unknown: Number(r?.unknown ?? 0) };
  }
}
