// EMPLOYEES' OWN WORK, COUNTED AND LISTED (0.9.1, ADR 0069): how much an employee began by itself, how long that ran, what
// of it goes on, and what it found that waits for somebody. Every number is read from the work itself when it is asked for.
// Nothing counts beside it, so nothing has to be put right after a crash, a cancel or a change of a limit: what was never
// begun is not counted, and what has ended is counted as ended.
import { Inject, Injectable } from "@nestjs/common";
import { isSettledOccurrence, RESPONSIBILITY_STATES, type AutonomyActivityFilter, type AutonomyOccurrenceState, type AutonomyOccurrenceView, type AutonomyReadingView, type AutonomyUse, type FailureClass, type ResponsibilityCounts, type ResponsibilityView, type WorkDecision, type WorkReading, type WorkType } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { nextCursorOf, type PageQuery } from "../../shared/application/paging.js";
import { BY_HAND } from "../domain/occurrence.js";
import type { Said } from "../domain/reading.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));

// A piece of its own work is going on while its root is in one of these: not while it waits for a person, for its team or
// for what blocks it, which takes nobody's time.
export const AT_WORK = ["QUEUED", "ASSIGNED", "RUNNING", "REVIEWING", "ANSWERING", "RECOVERING", "CANCELLING"] as const;

export interface EmployeeFacts {
  use: AutonomyUse;
  responsibilities: ResponsibilityCounts;
  approvalsWaiting: number;
  occurrencesWaiting: number;
  blocked: number;
  // When any of its responsibilities is looked at next.
  nextLookAt: string | null;
}

// The same of one responsibility, and what came of it last.
export interface ResponsibilityFacts {
  use: ResponsibilityView["use"];
  last: ResponsibilityView["last"];
}

const nothing = (): EmployeeFacts => ({
  use: { startedLastHour: 0, startedToday: 0, minutesToday: 0, atWork: 0, resultsWaiting: 0 },
  responsibilities: Object.fromEntries(RESPONSIBILITY_STATES.map((x) => [x, 0])) as ResponsibilityCounts,
  approvalsWaiting: 0,
  occurrencesWaiting: 0,
  blocked: 0,
  nextLookAt: null,
});

// What its occurrences began, with the day of each employee: $2 the employees, $3 when each one's day began.
const BEGUN = `WITH begun AS (
  SELECT d.employee_id, d.day, o.mission_id, o.began_at
    FROM unnest($2::uuid[], $3::timestamptz[]) AS d (employee_id, day)
    JOIN autonomy.occurrences o ON o.account_id = $1 AND o.employee_id = d.employee_id AND o.began_at IS NOT NULL)`;

// What its employee's AI said of it. (What was found beside it and is gone since, and whoever is, is not named.)
function readingViewOf(r: Row): AutonomyReadingView | null {
  if (r.reading_state === null) return null;
  const { dependsOn: _d, restsOn: _r, involves: _i, ...said } = (r.answer ?? {}) as Partial<Said>;
  const things = (names: unknown): AutonomyReadingView["dependsOn"] => ((names ?? []) as { id: string; title: string }[]).map(({ id, title }) => ({ occurrenceId: id, title }));
  return {
    state: s(r.reading_state) as AutonomyReadingView["state"],
    said: r.answer === null ? null : (said as WorkReading),
    dependsOn: things(r.depends_on),
    restsOn: things(r.rests_on),
    involves: ((r.involves ?? []) as { id: string; name: string }[]).map(({ id, name }) => ({ employeeId: id, name })),
    notes: r.notes as string[],
    withText: r.with_text === true,
    model: text(r.model),
    askedAt: iso(r.asked_at),
    endedAt: maybeIso(r.ended_at),
    failure: text(r.words),
  };
}

const occurrenceViewOf = (r: Row): AutonomyOccurrenceView => ({
  id: s(r.id),
  responsibilityId: s(r.responsibility_id),
  responsibilityName: s(r.responsibility_name),
  employeeId: s(r.employee_id),
  employeeName: s(r.employee_name),
  revision: Number(r.revision),
  state: s(r.state) as AutonomyOccurrenceState,
  decision: text(r.decision) as WorkDecision | null,
  reason: r.reason_code === null ? null : { code: s(r.reason_code), words: s(r.reason) },
  failure: text(r.failure) as FailureClass | null,
  subject: s(r.subject),
  round: s(r.round),
  what: s(r.what) as AutonomyOccurrenceView["what"],
  workType: text(r.work_type) as WorkType | null,
  title: s(r.title),
  url: text(r.url),
  // (While somebody has it in hand, `due_at` is when that runs out: nobody's business but the sweep's. What is ready says
  // why, where it waits.)
  notBefore: r.state === "DEFERRED" || r.state === "BLOCKED" || (r.state === "READY" && r.reason_code !== null && r.reason_code !== "approved") ? maybeIso(r.due_at) : null,
  approvalId: text(r.approval_id),
  missionId: text(r.mission_id),
  began: r.began_at !== null,
  outdated: r.outdated === true,
  reading: readingViewOf(r),
  priority: r.priority === null ? null : Number(r.priority),
  putOff: r.reason_code === "put_off" ? { until: maybeIso(r.put_off_until) } : null,
  foundAt: iso(r.found_at),
  settledAt: maybeIso(r.settled_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

const named = (table: string, name: string, ids: string): string => `(SELECT jsonb_agg(jsonb_build_object('id', n.id, '${name}', n.${name}) ORDER BY n.${name}, n.id) FROM ${table} n WHERE n.account_id = o.account_id AND x.answer IS NOT NULL AND n.id::text IN (SELECT jsonb_array_elements_text(x.answer -> '${ids}')))`;
// (What was found in one round of a thing says nothing of the next: another commit, or the same issue opened again.)
const OUTDATED = "EXISTS (SELECT 1 FROM autonomy.occurrences n WHERE n.account_id = o.account_id AND n.responsibility_id = o.responsibility_id AND n.subject = o.subject AND n.round <> o.round AND n.found_at > o.found_at AND n.state <> 'SUPERSEDED')";
const OCCURRENCES = `SELECT o.*, r.name AS responsibility_name, e.name AS employee_name, ${OUTDATED} AS outdated,
              x.state AS reading_state, x.answer, x.notes, x.with_text, x.model, x.asked_at, x.ended_at, x.words,
              ${named("autonomy.occurrences", "title", "dependsOn")} AS depends_on, ${named("autonomy.occurrences", "title", "restsOn")} AS rests_on, ${named("workforce.employees", "name", "involves")} AS involves
         FROM autonomy.occurrences o
         JOIN autonomy.responsibilities r ON r.account_id = o.account_id AND r.id = o.responsibility_id
         JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.employee_id
         LEFT JOIN autonomy.readings x ON x.account_id = o.account_id AND x.id = o.reading_id`;

@Injectable()
export class AutonomyReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What each of these employees has going, as of `now`; `dayBegan`: when its own day began. Asked while the employee's
  // profile is held, the numbers stay true until the transaction ends: nothing else begins work of that employee.
  async of(orbitId: string, employees: readonly { id: string; dayBegan: string }[], now: string): Promise<Map<string, EmployeeFacts>> {
    const facts = new Map(employees.map((e) => [e.id, nothing()]));
    if (employees.length === 0) return facts;
    const ids = employees.map((e) => e.id);
    const days = employees.map((e) => e.dayBegan);
    const hourAgo = new Date(Date.parse(now) - 3_600_000).toISOString();
    const [begun, minutes, read, found, looks] = await Promise.all([
      this.db.query(
        `${BEGUN}
         SELECT b.employee_id, count(*) FILTER (WHERE b.began_at > $4) AS last_hour, count(*) FILTER (WHERE b.began_at >= b.day) AS today,
                count(*) FILTER (WHERE a.state = ANY($5)) AS at_work, count(*) FILTER (WHERE a.state = 'AWAITING_ACCEPTANCE') AS results
           FROM begun b LEFT JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = b.mission_id AND a.parent_id IS NULL
          GROUP BY b.employee_id`,
        [orbitId, ids, days, hourAgo, AT_WORK],
      ),
      // Every attempt of those missions, whoever made it; one that began yesterday counts from midnight. (A mission that
      // ended before today has none left to count.)
      this.db.query(
        `${BEGUN}
         SELECT b.employee_id, coalesce(sum(extract(epoch FROM least(coalesce(r.ended_at, $4), $4) - greatest(r.started_at, b.day))), 0) / 60 AS minutes
           FROM begun b
           JOIN workforce.missions m ON m.account_id = $1 AND m.id = b.mission_id AND (m.state = 'open' OR m.updated_at >= b.day)
           JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = b.mission_id
           JOIN workforce.runs r ON r.account_id = $1 AND r.assignment_id = a.id AND r.started_at < $4 AND coalesce(r.ended_at, $4) > b.day
          GROUP BY b.employee_id`,
        [orbitId, ids, days, now],
      ),
      // And what its AI was asked about what was found, whatever came of it. (None of that takes a day.)
      this.db.query(
        `SELECT d.employee_id, coalesce(sum(extract(epoch FROM least(coalesce(c.ended_at, $4), $4) - greatest(c.started_at, d.day))), 0) / 60 AS minutes
           FROM unnest($2::uuid[], $3::timestamptz[]) AS d (employee_id, day)
           JOIN workforce.conversation_runs c ON c.account_id = $1 AND c.employee_id = d.employee_id AND c.purpose = 'triage' AND c.started_at < $4 AND c.started_at > d.day - interval '1 day' AND coalesce(c.ended_at, $4) > d.day
          GROUP BY d.employee_id`,
        [orbitId, ids, days, now],
      ),
      this.db.query(
        `SELECT employee_id, count(*) FILTER (WHERE state = 'WAITING_APPROVAL') AS approvals, count(*) FILTER (WHERE state = 'BLOCKED') AS blocked,
                count(*) FILTER (WHERE state NOT IN ('WAITING_APPROVAL', 'BLOCKED')) AS waiting
           FROM autonomy.occurrences WHERE account_id = $1 AND employee_id = ANY($2) AND settled_at IS NULL GROUP BY employee_id`,
        [orbitId, ids],
      ),
      this.db.query("SELECT employee_id, state, count(*) AS n, min(next_look_at) AS next FROM autonomy.responsibilities WHERE account_id = $1 AND employee_id = ANY($2) GROUP BY employee_id, state", [orbitId, ids]),
    ]);
    const of = (r: Row): EmployeeFacts => facts.get(s(r.employee_id)) as EmployeeFacts;
    for (const r of begun) Object.assign(of(r).use, { startedLastHour: Number(r.last_hour), startedToday: Number(r.today), atWork: Number(r.at_work), resultsWaiting: Number(r.results) });
    const worked = new Map<string, number>();
    for (const r of [...minutes, ...read]) worked.set(s(r.employee_id), (worked.get(s(r.employee_id)) ?? 0) + Number(r.minutes));
    for (const [id, n] of worked) (facts.get(id) as EmployeeFacts).use.minutesToday = Math.round(n);
    for (const r of found) Object.assign(of(r), { approvalsWaiting: Number(r.approvals), blocked: Number(r.blocked), occurrencesWaiting: Number(r.waiting) });
    for (const r of looks) {
      const f = of(r);
      const next = maybeIso(r.next);
      f.responsibilities[s(r.state) as keyof ResponsibilityCounts] = Number(r.n);
      if (next !== null && (f.nextLookAt === null || next < f.nextLookAt)) f.nextLookAt = next;
    }
    return facts;
  }

  // What each of these responsibilities has going; `dayBegan`: when its employee's own day began.
  async ofResponsibilities(orbitId: string, of: readonly { id: string; dayBegan: string }[]): Promise<Map<string, ResponsibilityFacts>> {
    const rows = of.length === 0 ? [] : await this.db.query(
      `SELECT d.id, n.started, n.today, n.at_work, n.results, l.found_at, l.reason_code, l.reason, l.mission_id
         FROM unnest($2::uuid[], $3::timestamptz[]) AS d (id, day)
         CROSS JOIN LATERAL (
           SELECT count(*) AS started, count(*) FILTER (WHERE o.began_at >= d.day) AS today, count(*) FILTER (WHERE a.state = ANY($4)) AS at_work, count(*) FILTER (WHERE a.state = 'AWAITING_ACCEPTANCE') AS results
             FROM autonomy.occurrences o LEFT JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = o.mission_id AND a.parent_id IS NULL
            WHERE o.account_id = $1 AND o.responsibility_id = d.id AND o.began_at IS NOT NULL) n
         LEFT JOIN LATERAL (
           SELECT o.found_at, o.reason_code, o.reason, o.mission_id FROM autonomy.occurrences o
            WHERE o.account_id = $1 AND o.responsibility_id = d.id AND o.reason_code IS NOT NULL ORDER BY o.found_at DESC, o.id LIMIT 1) l ON true`,
      [orbitId, of.map((r) => r.id), of.map((r) => r.dayBegan), AT_WORK],
    );
    return new Map(rows.map((r) => [s(r.id), {
      use: { started: Number(r.started), startedToday: Number(r.today), atWork: Number(r.at_work), resultsWaiting: Number(r.results) },
      last: r.found_at === null ? null : { at: iso(r.found_at), code: s(r.reason_code), words: s(r.reason), missionId: text(r.mission_id) },
    }]));
  }

  // When each piece of work an employee began by itself in the last hour was begun, earliest first.
  async begunLastHour(orbitId: string, employeeId: string, now: string): Promise<string[]> {
    const rows = await this.db.query("SELECT began_at FROM autonomy.occurrences WHERE account_id = $1 AND employee_id = $2 AND began_at > $3::timestamptz - interval '1 hour' ORDER BY began_at", [orbitId, employeeId, now]);
    return rows.map((r) => iso(r.began_at));
  }

  // The one a person had it run that is not over yet: it waits for an approval, or is being done (null: there is none).
  async byHand(orbitId: string, responsibilityId: string): Promise<{ id: string; missionId: string | null } | null> {
    const r = await this.db.one(
      `SELECT o.id, o.mission_id FROM autonomy.occurrences o LEFT JOIN workforce.assignments a ON a.account_id = $1 AND a.mission_id = o.mission_id AND a.parent_id IS NULL
        WHERE o.account_id = $1 AND o.responsibility_id = $2 AND o.what = $3 AND (o.settled_at IS NULL OR a.state = ANY($4)) ORDER BY o.found_at DESC LIMIT 1`,
      [orbitId, responsibilityId, BY_HAND, AT_WORK],
    );
    return r === null ? null : { id: s(r.id), missionId: text(r.mission_id) };
  }

  async occurrence(orbitId: string, id: string): Promise<AutonomyOccurrenceView | null> {
    return (await this.occurrencesOf(orbitId, [id])).get(id) ?? null;
  }

  // These, by their ids.
  async occurrencesOf(orbitId: string, ids: readonly string[]): Promise<Map<string, AutonomyOccurrenceView>> {
    const rows = ids.length === 0 ? [] : await this.db.query(`${OCCURRENCES} WHERE o.account_id = $1 AND o.id = ANY($2)`, [orbitId, ids]);
    return new Map(rows.map((r) => [s(r.id), occurrenceViewOf(r)]));
  }

  // What was found, newest first, a page at a time: an employee's, a responsibility's, or everybody's.
  async occurrences(orbitId: string, f: { employeeId?: string | null; responsibilityId?: string | null; state?: AutonomyActivityFilter | null }, page: PageQuery): Promise<{ items: AutonomyOccurrenceView[]; nextCursor: string | null }> {
    const open = f.state === "open" || (f.state !== undefined && f.state !== null && !isSettledOccurrence(f.state));
    const rows = await this.db.query(
      `${OCCURRENCES}
        WHERE o.account_id = $1 AND ($2::uuid IS NULL OR o.employee_id = $2) AND ($3::uuid IS NULL OR o.responsibility_id = $3)
          AND (NOT $4::boolean OR o.settled_at IS NULL) AND ($5::text IS NULL OR o.state = $5)
          AND ($6::timestamptz IS NULL OR o.found_at < $6 OR (o.found_at = $6 AND o.id > $7))
        ORDER BY o.found_at DESC, o.id LIMIT $8`,
      [orbitId, f.employeeId ?? null, f.responsibilityId ?? null, open, f.state === "open" ? null : (f.state ?? null), page.cursor?.at ?? null, page.cursor?.id ?? null, page.limit + 1],
    );
    const items = rows.slice(0, page.limit).map(occurrenceViewOf);
    const last = items.at(-1);
    return { items, nextCursor: nextCursorOf(rows.length > page.limit, last === undefined ? undefined : { at: last.foundAt, id: last.id }) };
  }
}
