// WHEN SOMETHING HAPPENED TO THE THINGS OUTSIDE, BY THE ONE NAME IT HAS (0.9.1, ADR 0069; domain/moments.ts). What was told of
// it first is kept and never changes, and everybody who tells of the same afterwards -- another source, another responsibility,
// another server -- calls it by that: so what was made of it once is known again. Whoever only asks leaves nothing behind.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { known, type Moment } from "../domain/moments.js";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('autonomy.moments:' || $1, 0))";

@Injectable()
export class MomentsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async of(orbitId: string, subjects: readonly string[]): Promise<Moment[]> {
    const rows = subjects.length === 0 ? [] : await this.db.query("SELECT subject, what, after, at FROM autonomy.moments WHERE account_id = $1 AND subject = ANY($2) ORDER BY subject, what, at", [orbitId, subjects]);
    return rows.map((r) => ({ subject: String(r.subject), what: String(r.what), after: iso(r.after), at: iso(r.at) }));
  }

  // Everything known of these things, with what was told of them now by the name it has. `keeps`: what nobody told of before
  // is kept as it was told now.
  async named(orbitId: string, subjects: readonly string[], told: readonly Moment[], keeps: boolean): Promise<Moment[]> {
    const kept = await this.of(orbitId, subjects);
    const news = told.filter((m) => known(kept, m) === null);
    if (news.length === 0 || !keeps) return [...kept, ...news];
    await this.keep(orbitId, news);
    return this.of(orbitId, subjects);
  }

  // (One at a time in an account: two who tell of the same at once do not both tell of it first.)
  private async keep(orbitId: string, told: readonly Moment[]): Promise<void> {
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      await this.db.query(LOCK, [orbitId]);
      const all = await this.of(orbitId, [...new Set(told.map((m) => m.subject))]);
      const first = told.filter((m) => known(all, m) === null && all.push(m) > 0);
      if (first.length === 0) return;
      await this.db.query(
        "INSERT INTO autonomy.moments (account_id, subject, what, after, at, told_at) SELECT $1, x.subject, x.what, x.after, x.at, now() FROM unnest($2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[]) AS x (subject, what, after, at) ON CONFLICT DO NOTHING",
        [orbitId, first.map((m) => m.subject), first.map((m) => m.what), first.map((m) => m.after), first.map((m) => m.at)],
      );
    });
  }
}
