// THE BRIEFINGS THAT WERE MADE (today.briefings): one per account and local day, for ever -- its row, not a job, is what
// says that the day has had its briefing. The newest is kept for as long as the account is: the next is counted from it.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayBriefingSummary } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { BriefingDocument } from "../domain/briefing.js";

export interface KeptBriefing {
  id: string;
  period: string;
  timezone: string;
  dueAt: string;
  madeAt: string;
  readAt: string | null;
  first: boolean;
  document: BriefingDocument;
}

export interface NewBriefing {
  period: string;
  timezone: string;
  dueAt: string;
  madeAt: string;
  first: boolean;
  document: BriefingDocument;
  upTo: number;
}

const briefingOf = (r: Row): KeptBriefing => ({
  id: String(r.id),
  period: String(r.period),
  timezone: String(r.timezone),
  dueAt: String(r.due_at),
  madeAt: String(r.made_at),
  readAt: r.read_at === null ? null : String(r.read_at),
  first: r.first === true,
  document: r.document as BriefingDocument,
});

export const summaryOf = ({ document: d, ...b }: KeptBriefing): TodayBriefingSummary => ({ ...b, since: d.since, needsYou: d.needsYou, pressing: d.pressing, news: d.news, complete: d.complete });

@Injectable()
export class TodayBriefingRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async newest(orbitId: string): Promise<KeptBriefing | null> {
    const r = await this.db.one("SELECT * FROM today.briefings WHERE account_id = $1 ORDER BY period DESC LIMIT 1", [orbitId]);
    return r === null ? null : briefingOf(r);
  }

  async get(orbitId: string, period: string): Promise<KeptBriefing | null> {
    const r = await this.db.one("SELECT * FROM today.briefings WHERE account_id = $1 AND period = $2", [orbitId, period]);
    return r === null ? null : briefingOf(r);
  }

  // The last first, from before a day on.
  async before(orbitId: string, period: string | null, limit: number): Promise<KeptBriefing[]> {
    return (await this.db.query("SELECT * FROM today.briefings WHERE account_id = $1 AND ($2::text IS NULL OR period < $2) ORDER BY period DESC LIMIT $3", [orbitId, period, limit])).map(briefingOf);
  }

  // Keeps it. Null: that day has one already.
  async insert(orbitId: string, b: NewBriefing): Promise<string | null> {
    const id = randomUUID();
    const n = await this.db.run(
      `INSERT INTO today.briefings (id, account_id, period, due_at, timezone, first, document, read_upto, made_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
       ON CONFLICT (account_id, period) DO NOTHING`,
      [id, orbitId, b.period, b.dueAt, b.timezone, b.first, jsonParam(b.document), b.upTo, b.madeAt],
    );
    return n > 0 ? id : null;
  }

  // The person has read it. False: they had already.
  async read(orbitId: string, period: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE today.briefings SET read_at = $3 WHERE account_id = $1 AND period = $2 AND read_at IS NULL", [orbitId, period, at])) > 0;
  }
}
