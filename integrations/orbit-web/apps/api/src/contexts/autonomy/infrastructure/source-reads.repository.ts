// HOW FAR EACH SOURCE OF A RESPONSIBILITY WAS READ (0.9.1, ADR 0069), and how that is going: a row for each, kept with the
// responsibility. What is read is what was written down since the last time, and a little before it again -- something may be
// written down a moment after something later was, and finding a thing twice is finding it once. A source that could not be
// read says since when, how often and why, and keeps its place: whatever happened meanwhile is found when it can be again.
//
// A place is a moment things were WRITTEN DOWN at, by whichever clock that source writes (domain/listens.ts); what is due goes
// by the clock everybody's day goes by.
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilitySourceHealth } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { BY_THE_CLOCK, writtenAt, type WrittenAt } from "../domain/listens.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export interface SourceRead {
  source: string;
  readFrom: string;
  readUntil: string;
  cut: boolean;
  readAt: string | null;
  failing: ResponsibilitySourceHealth["failing"];
  // What of it was not read the last time, although the rest was (null: nothing).
  missing: string | null;
  trueSince: string | null;
}

const readOf = (r: Row): SourceRead => ({
  source: s(r.source),
  readFrom: iso(r.read_from),
  readUntil: iso(r.read_until),
  cut: r.cut === true,
  readAt: maybeIso(r.read_at),
  failing: r.failing_since === null ? null : { since: iso(r.failing_since), times: Number(r.failures), words: s(r.words), retryAt: maybeIso(r.retry_at) },
  missing: r.missing === null ? null : s(r.missing),
  trueSince: maybeIso(r.true_since),
});

@Injectable()
export class SourceReadsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async of(orbitId: string, responsibilityIds: readonly string[]): Promise<Map<string, SourceRead[]>> {
    const rows = responsibilityIds.length === 0 ? [] : await this.db.query("SELECT * FROM autonomy.source_reads WHERE account_id = $1 AND responsibility_id = ANY($2) ORDER BY source", [orbitId, responsibilityIds]);
    const out = new Map<string, SourceRead[]>(responsibilityIds.map((id) => [id, []]));
    for (const r of rows) out.get(s(r.responsibility_id))?.push(readOf(r));
    return out;
  }

  // It watches these from now on, and none of the others any more. Those it watched already keep their place, unless
  // everything is to begin anew (`anew`: it was off meanwhile).
  async watch(orbitId: string, responsibilityId: string, sources: readonly string[], now: WrittenAt, anew: boolean): Promise<void> {
    await this.db.query("DELETE FROM autonomy.source_reads WHERE account_id = $1 AND responsibility_id = $2 AND ($4::boolean OR NOT source = ANY($3))", [orbitId, responsibilityId, sources, anew]);
    await this.db.query(
      "INSERT INTO autonomy.source_reads (account_id, responsibility_id, source, read_from, read_until) SELECT $1, $2, x.source, x.now, x.now FROM unnest($3::text[], $4::timestamptz[]) AS x (source, now) ON CONFLICT (account_id, responsibility_id, source) DO NOTHING",
      [orbitId, responsibilityId, sources, sources.map((x) => writtenAt(x, now))],
    );
  }

  // It was read, to there -- and there was more (`cut`): that is read on from exactly there.
  async read(orbitId: string, responsibilityId: string, source: string, to: { until: string; cut: boolean; trueSince: string | null; missing: string | null }, at: string): Promise<void> {
    await this.db.query(
      `UPDATE autonomy.source_reads SET read_until = GREATEST(read_from, $4::timestamptz), cut = $7, read_at = $5, true_since = $6, missing = $8, failing_since = NULL, failures = 0, words = NULL, retry_at = NULL
        WHERE account_id = $1 AND responsibility_id = $2 AND source = $3`,
      [orbitId, responsibilityId, source, to.until, at, to.trueSince, to.cut, to.missing?.slice(0, 300) ?? null],
    );
  }

  // It could not be read.
  async failed(orbitId: string, responsibilityId: string, source: string, words: string, retryAt: string, at: string): Promise<void> {
    await this.db.query(
      "UPDATE autonomy.source_reads SET failing_since = COALESCE(failing_since, $6), failures = failures + 1, words = $4, retry_at = $5, missing = NULL WHERE account_id = $1 AND responsibility_id = $2 AND source = $3",
      [orbitId, responsibilityId, source, words.slice(0, 300), retryAt, at],
    );
  }

  // The employee was off: nothing that happened meanwhile is anything to it.
  async beginAnew(orbitId: string, employeeId: string, now: WrittenAt): Promise<void> {
    await this.db.query(
      `UPDATE autonomy.source_reads x SET read_from = n.now, read_until = n.now, cut = false, true_since = NULL, failing_since = NULL, failures = 0, words = NULL, retry_at = NULL, missing = NULL
         FROM autonomy.responsibilities r, (VALUES (true, $3::timestamptz), (false, $4::timestamptz)) AS n (by_the_clock, now)
        WHERE x.account_id = $1 AND r.account_id = $1 AND r.id = x.responsibility_id AND r.employee_id = $2 AND n.by_the_clock = (x.source = ANY($5))`,
      [orbitId, employeeId, now.clock, now.computer, BY_THE_CLOCK],
    );
  }
}
