// WHAT EMPLOYEES' AIS WERE ASKED ABOUT THINGS FOUND, KEPT (0.9.1, ADR 0069): one row a question, whoever asks it again and
// however often; the run it is asked in, and what came of it. An answer is written for the run it was asked in, and only while
// it is still asked: what was let go of meanwhile, or asked anew, takes no answer that comes late.
//
// Rows are held after everything found that waits for them (occurrences.repository.ts), whoever holds both.
import { Inject, Injectable } from "@nestjs/common";
import type { ReadingState } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { NO_PLACE, NotRead, Said } from "../domain/reading.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

type Unread = NotRead | typeof NO_PLACE;

export interface Reading {
  id: string;
  employeeId: string;
  responsibilityId: string;
  key: string;
  state: ReadingState;
  runId: string;
  tries: number;
  model: string;
  withText: boolean;
  said: Said | null;
  notes: string[];
  failure: { code: Unread; words: string } | null;
  // Until when its AI is asked nothing else (null: it may be).
  retryAt: string | null;
  askedAt: string;
  endedAt: string | null;
}

const readingOf = (r: Row): Reading => ({
  id: s(r.id),
  employeeId: s(r.employee_id),
  responsibilityId: s(r.responsibility_id),
  key: s(r.key),
  state: s(r.state) as ReadingState,
  runId: s(r.run_id),
  tries: Number(r.tries),
  model: s(r.model),
  withText: r.with_text === true,
  said: (r.answer ?? null) as Said | null,
  notes: r.notes as string[],
  failure: r.failure === null ? null : { code: s(r.failure) as Unread, words: s(r.words) },
  retryAt: maybeIso(r.retry_at),
  askedAt: iso(r.asked_at),
  endedAt: maybeIso(r.ended_at),
});

@Injectable()
export class ReadingsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string): Promise<Reading | null> {
    return this.first("id = $2", orbitId, id);
  }
  async ofRun(orbitId: string, runId: string): Promise<Reading | null> {
    return this.first("run_id = $2", orbitId, runId);
  }
  async ofKey(orbitId: string, employeeId: string, key: string): Promise<Reading | null> {
    const r = await this.db.one("SELECT * FROM autonomy.readings WHERE account_id = $1 AND employee_id = $2 AND key = $3", [orbitId, employeeId, key]);
    return r === null ? null : readingOf(r);
  }

  private async first(where: string, orbitId: string, id: string): Promise<Reading | null> {
    const r = await this.db.one(`SELECT * FROM autonomy.readings WHERE account_id = $1 AND ${where}`, [orbitId, id]);
    return r === null ? null : readingOf(r);
  }

  // Which of these have an answer.
  async answeredOf(orbitId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return new Set((await this.db.query("SELECT id FROM autonomy.readings WHERE account_id = $1 AND id = ANY($2::uuid[]) AND state = 'read'", [orbitId, ids])).map((r) => s(r.id)));
  }

  // Why an employee's AI is asked nothing else now: it is being asked already, or it failed a moment ago (null: it may be).
  // `over`: the run it is asked in has ended, and nobody came to say so.
  async inTheWay(orbitId: string, employeeId: string, now: string): Promise<{ asked: Reading; over: boolean } | { until: string } | null> {
    const asked = await this.db.one(
      `SELECT x.*, c.state NOT IN ('requested', 'waiting', 'starting', 'running') AS over FROM autonomy.readings x JOIN workforce.conversation_runs c ON c.account_id = x.account_id AND c.id = x.run_id
        WHERE x.account_id = $1 AND x.employee_id = $2 AND x.state = 'asked'`,
      [orbitId, employeeId],
    );
    if (asked !== null) return { asked: readingOf(asked), over: asked.over === true };
    const until = maybeIso((await this.db.one("SELECT max(retry_at) AS until FROM autonomy.readings WHERE account_id = $1 AND employee_id = $2 AND retry_at > $3", [orbitId, employeeId, now]))?.until);
    return until === null ? null : { until };
  }

  // It is asked, in this run: for the first time, or again where nothing came of it. (Null: it is asked already, or answered.)
  async ask(orbitId: string, q: { employeeId: string; responsibilityId: string; key: string; runId: string; model: string }, at: string): Promise<Reading | null> {
    const r = await this.db.one(
      `INSERT INTO autonomy.readings AS x (id, account_id, employee_id, responsibility_id, key, state, run_id, model, asked_at) VALUES ($1, $2, $3, $4, $5, 'asked', $6, $7, $8)
       ON CONFLICT (account_id, employee_id, key) DO UPDATE
         SET state = 'asked', responsibility_id = EXCLUDED.responsibility_id, run_id = EXCLUDED.run_id, model = EXCLUDED.model, tries = x.tries + 1, with_text = false, today = '{}', answer = NULL, notes = '{}', failure = NULL, words = NULL, retry_at = NULL,
             asked_at = EXCLUDED.asked_at, ended_at = NULL
       WHERE x.state IN ('failed', 'let_go') RETURNING *`,
      [randomUUID(), orbitId, q.employeeId, q.responsibilityId, q.key, q.runId, q.model, at],
    );
    return r === null ? null : readingOf(r);
  }

  // What it is given, written down before it is (false: it is not asked any more). `today`: the things of its owner's Orbit
  // Today whose words are in it.
  async gave(orbitId: string, runId: string, g: { withText: boolean; today: readonly string[] }): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.readings SET with_text = $3, today = $4 WHERE account_id = $1 AND run_id = $2 AND state = 'asked'", [orbitId, runId, g.withText, [...g.today]])) > 0;
  }

  async answered(orbitId: string, runId: string, a: { said: Said; notes: readonly string[] }, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.readings SET state = 'read', answer = $3, notes = $4, ended_at = $5 WHERE account_id = $1 AND run_id = $2 AND state = 'asked'", [orbitId, runId, jsonParam(a.said), [...a.notes], at])) > 0;
  }

  async failed(orbitId: string, runId: string, f: { code: Unread; words: string; retryAt: string | null }, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.readings SET state = 'failed', failure = $3, words = $4, retry_at = $5, ended_at = $6 WHERE account_id = $1 AND run_id = $2 AND state = 'asked'", [orbitId, runId, f.code, f.words.slice(0, 500), f.retryAt, at])) > 0;
  }

  // Nobody waits for what this run was asked: it is as if it had not been.
  async letGo(orbitId: string, runId: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.readings SET state = 'let_go', today = '{}', ended_at = $3 WHERE account_id = $1 AND run_id = $2 AND state = 'asked'", [orbitId, runId, at])) > 0;
  }

  // What was written from these things of an owner's Orbit Today goes, with what is being written from them.
  async forget(orbitId: string, itemIds: readonly string[], at: string): Promise<void> {
    await this.db.query(
      "UPDATE autonomy.readings SET state = 'let_go', answer = NULL, notes = '{}', failure = NULL, words = NULL, retry_at = NULL, today = '{}', ended_at = COALESCE(ended_at, $3) WHERE account_id = $1 AND today <> '{}' AND today && $2::uuid[]",
      [orbitId, [...itemIds], at],
    );
  }

  // Who else works for the company, as an AI is told of them: names and titles, never more than it can look through.
  async colleagues(orbitId: string, butNot: string, limit: number): Promise<{ id: string; name: string; title: string; department: string | null }[]> {
    const rows = await this.db.query(
      `SELECT e.id, e.name, p.profile->>'title' AS title, d.name AS department FROM workforce.employees e
         JOIN workforce.employee_profiles p ON p.account_id = e.account_id AND p.employee_id = e.id AND p.revision = e.profile_revision
         LEFT JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
        WHERE e.account_id = $1 AND e.id <> $2 AND e.kind = 'permanent' AND e.employment IN ('probation', 'active') AND d.system_kind IS NULL
        ORDER BY d.name NULLS FIRST, e.name, e.id LIMIT $3`,
      [orbitId, butNot, limit],
    );
    return rows.map((r) => ({ id: s(r.id), name: s(r.name), title: r.title === null ? "" : s(r.title), department: r.department === null ? null : s(r.department) }));
  }
}
