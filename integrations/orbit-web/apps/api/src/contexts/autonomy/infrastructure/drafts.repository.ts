// WHAT SOMEBODY SAID AN EMPLOYEE IS TO LOOK AFTER, KEPT (0.9.1, ADR 0069): one row for each responsibility that is being put
// into words -- everything that was said about it, in order, what its employee's AI last made of that, and what a person
// answered of what was asked back. An answer is written for the run it was asked in, and only while it is still asked: what was
// stopped meanwhile takes none that comes late.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilityDraftState } from "@orbit-web/contracts";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import type { Json } from "../domain/drafting.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

// What was said in one go, and the company's repositories that were chosen beside it.
export interface Round {
  words: string;
  repositories: string[];
  at: string;
}

export interface KeptDraft {
  id: string;
  employeeId: string;
  // What it is to change (null: it is a new one).
  responsibilityId: string | null;
  state: ResponsibilityDraftState;
  runId: string;
  said: Round[];
  // What was made of it the last time anything was, and by which model (null each: nothing yet).
  answer: Json | null;
  model: string | null;
  settled: Record<string, string | null>;
  failure: { code: string; words: string } | null;
  askedAt: string;
  endedAt: string | null;
  version: number;
  // While it is asked: what its run waits for before it can begin (null: nothing) -- and whether that run has ended, and
  // nobody came to say so.
  waiting: string | null;
  over: boolean;
}

const LIVE = "('requested', 'waiting', 'starting', 'running')";
const KEPT = `SELECT d.*, CASE WHEN c.state IN ('requested', 'waiting', 'starting') THEN c.waiting_reason END AS waiting, d.state = 'asked' AND c.state NOT IN ${LIVE} AS over
  FROM autonomy.drafts d JOIN workforce.conversation_runs c ON c.account_id = d.account_id AND c.id = d.run_id`;

const keptOf = (r: Row): KeptDraft => ({
  id: s(r.id),
  employeeId: s(r.employee_id),
  responsibilityId: maybe(r.responsibility_id),
  state: s(r.state) as ResponsibilityDraftState,
  runId: s(r.run_id),
  said: r.said as Round[],
  answer: (r.answer ?? null) as Json | null,
  model: maybe(r.model),
  settled: r.settled as Record<string, string | null>,
  failure: r.failure === null ? null : { code: s(r.failure), words: s(r.words) },
  askedAt: iso(r.asked_at),
  endedAt: maybeIso(r.ended_at),
  version: Number(r.version),
  waiting: r.state === "asked" ? maybe(r.waiting) : null,
  over: r.over === true,
});

@Injectable()
export class DraftsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string, hold = false): Promise<KeptDraft | null> {
    return this.first(`d.id = $2${hold ? " FOR UPDATE OF d" : ""}`, orbitId, id);
  }
  async ofRun(orbitId: string, runId: string): Promise<KeptDraft | null> {
    return this.first("d.run_id = $2", orbitId, runId);
  }
  // The one of an employee's that is being read (null: none is).
  async asked(orbitId: string, employeeId: string): Promise<KeptDraft | null> {
    return this.first("d.employee_id = $2 AND d.state = 'asked'", orbitId, employeeId);
  }
  private async first(where: string, orbitId: string, id: string): Promise<KeptDraft | null> {
    const r = await this.db.one(`${KEPT} WHERE d.account_id = $1 AND ${where}`, [orbitId, id]);
    return r === null ? null : keptOf(r);
  }

  // An employee's, the one that was last spoken of first.
  async ofEmployee(orbitId: string, employeeId: string, limit: number): Promise<KeptDraft[]> {
    return (await this.db.query(`${KEPT} WHERE d.account_id = $1 AND d.employee_id = $2 ORDER BY d.updated_at DESC, d.id LIMIT $3`, [orbitId, employeeId, limit])).map(keptOf);
  }

  async insert(orbitId: string, d: { id: string; employeeId: string; responsibilityId: string | null; runId: string; said: readonly Round[]; by: string }, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO autonomy.drafts (id, account_id, employee_id, responsibility_id, state, run_id, said, asked_at, created_by, updated_at) VALUES ($1, $2, $3, $4, 'asked', $5, $6, $7, $8, $7)`,
      [d.id, orbitId, d.employeeId, d.responsibilityId, d.runId, jsonParam(d.said), at, d.by],
    );
  }

  // It is read again, in this run: with everything that was said by now.
  async askAgain(orbitId: string, id: string, { runId, said }: { runId: string; said: readonly Round[] }, at: string): Promise<boolean> {
    return this.set("id = $2 AND state <> 'asked'", "state = 'asked', run_id = $4, said = $5, failure = NULL, words = NULL, asked_at = $3, ended_at = NULL", [orbitId, id, at, runId, jsonParam(said)]);
  }

  async settle(orbitId: string, id: string, settled: Readonly<Record<string, string | null>>, at: string): Promise<boolean> {
    return this.set("id = $2", "settled = $4", [orbitId, id, at, jsonParam(settled)]);
  }

  async answered(orbitId: string, runId: string, { answer, model }: { answer: Json; model: string }, at: string): Promise<boolean> {
    return this.set("run_id = $2 AND state = 'asked'", "state = 'ready', answer = $4, model = $5, ended_at = $3", [orbitId, runId, at, jsonParam(answer), model]);
  }

  async failed(orbitId: string, runId: string, { code, words }: { code: string; words: string }, at: string): Promise<boolean> {
    return this.set("run_id = $2 AND state = 'asked'", "state = 'failed', failure = $4, words = $5, ended_at = $3", [orbitId, runId, at, code, words.slice(0, 500)]);
  }

  async stopped(orbitId: string, runId: string, at: string): Promise<boolean> {
    return this.set("run_id = $2 AND state = 'asked'", "state = 'stopped', ended_at = $3", [orbitId, runId, at]);
  }

  // ($1 the account, $2 what `where` names, $3 when.)
  private async set(where: string, what: string, params: Param[]): Promise<boolean> {
    return (await this.db.run(`UPDATE autonomy.drafts SET ${what}, updated_at = $3, version = version + 1 WHERE account_id = $1 AND ${where}`, params)) > 0;
  }

  async remove(orbitId: string, id: string): Promise<void> {
    await this.db.query("DELETE FROM autonomy.drafts WHERE account_id = $1 AND id = $2", [orbitId, id]);
  }

  // Those nobody has said anything about since.
  async forget(orbitId: string, since: string): Promise<void> {
    await this.db.query("DELETE FROM autonomy.drafts WHERE account_id = $1 AND updated_at < $2 AND state <> 'asked'", [orbitId, since]);
  }
}
