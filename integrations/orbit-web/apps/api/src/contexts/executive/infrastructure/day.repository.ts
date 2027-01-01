// WHAT IS KEPT OF THE OWNER'S DAY AND THEIR CEO (Executive, infrastructure; 0.9.0, ADR 0067 F6): what the owner allows, the
// plans of the day the CEO wrote, and every run its AI made for one. Every method takes the account first. A plan keeps the
// CEO's checked words with the keys of what they speak of, never what those things are called.
import { Inject, Injectable } from "@nestjs/common";
import type { CeoDaySettings, CeoPlanEnding, RuntimeKind, TodayProvider } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { BriefingDocument } from "../../today/domain/briefing.js";
import type { DayPlanWords } from "../domain/day-plan.js";

const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface KeptDaySettings extends CeoDaySettings {
  // Since when plans are made by themselves (null: they are not).
  plansSince: string | null;
  updatedAt: string;
  version: number;
}

// What a plan was made from, by reference.
export interface DayPlanGiven {
  // The keys of what was given, W1 first; how many things waited; whose were kept back; what was not read as it should be.
  keys: string[];
  waited: number;
  withheld: TodayProvider[];
  sources: BriefingDocument["sources"];
  complete: boolean;
}

export interface DayPlanAuthor {
  employeeId: string;
  name: string;
  appointmentId: string;
  appointmentRevision: number;
}

export interface DayPlanRecord {
  id: string;
  period: string;
  timezone: string;
  briefingId: string | null;
  messageId: string | null;
  // The conversation it was asked for in.
  conversationId: string | null;
  words: DayPlanWords | null;
  given: DayPlanGiven | null;
  givenItems: string[];
  author: DayPlanAuthor | null;
  madeAt: string | null;
  settled: { how: CeoPlanEnding; at: string } | null;
  version: number;
}

// What a run wrote: kept as it is, over what an earlier run for the same briefing wrote.
export interface DayPlanMade {
  words: DayPlanWords;
  given: DayPlanGiven;
  digest: string;
  givenItems: readonly string[];
  author: DayPlanAuthor;
  at: string;
}

// What the records, missions and departments a plan names are called now: those that are still there.
export interface PlanNames {
  records: ReadonlyMap<string, string>;
  missions: ReadonlyMap<string, string>;
  departments: ReadonlyMap<string, string>;
}

// By itself once the day's briefing was made, because the owner asked, or by itself after a run that was cut off.
export type DayTryFor = "briefing" | "person" | "again";
export type DayTryOutcome = "made" | "failed" | "interrupted" | "cancelled";

export interface DayTry {
  id: string;
  planId: string;
  runId: string;
  askedFor: DayTryFor;
  settingsVersion: number;
  day: string;
  askedAt: string;
  beganAt: string | null;
  endedAt: string | null;
  outcome: DayTryOutcome | null;
  code: string | null;
  detail: string | null;
}

const settingsOf = (r: Row): KeptDaySettings => ({
  readsToday: r.reads_today === true,
  providers: r.providers as TodayProvider[],
  receiver: r.receiver_runtime === null ? null : { runtime: String(r.receiver_runtime) as RuntimeKind, connectionId: String(r.receiver_connection) },
  plansDay: r.plans_day === true,
  planDays: (r.plan_days as number[]).map(Number),
  planAt: strOrNull(r.plan_at),
  runsADay: Number(r.runs_a_day),
  language: String(r.language),
  plansSince: strOrNull(r.plans_since),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

const planOf = (r: Row): DayPlanRecord => ({
  id: String(r.id),
  period: String(r.period),
  timezone: String(r.timezone),
  briefingId: strOrNull(r.briefing_id),
  messageId: strOrNull(r.message_id),
  conversationId: strOrNull(r.conversation_id),
  words: r.words as DayPlanWords | null,
  given: r.given as DayPlanGiven | null,
  givenItems: r.given_items as string[],
  author: r.employee_id === null ? null : { employeeId: String(r.employee_id), name: String(r.author_name), appointmentId: String(r.appointment_id), appointmentRevision: Number(r.appointment_revision) },
  madeAt: strOrNull(r.made_at),
  settled: r.settled === null ? null : { how: String(r.settled) as CeoPlanEnding, at: String(r.settled_at) },
  version: Number(r.version),
});

const tryOf = (r: Row): DayTry => ({
  id: String(r.id),
  planId: String(r.plan_id),
  runId: String(r.run_id),
  askedFor: String(r.asked_for) as DayTryFor,
  settingsVersion: Number(r.settings_version),
  day: String(r.day),
  askedAt: String(r.asked_at),
  beganAt: strOrNull(r.began_at),
  endedAt: strOrNull(r.ended_at),
  outcome: strOrNull(r.outcome) as DayTryOutcome | null,
  code: strOrNull(r.code),
  detail: strOrNull(r.detail),
});

const PLAN = "SELECT p.*, m.conversation_id FROM executive.day_plans p LEFT JOIN executive.messages m ON m.account_id = p.account_id AND m.id = p.message_id";

// The columns a save sets, in the order `values` gives them.
const SET = ["reads_today", "providers", "receiver_runtime", "receiver_connection", "plans_day", "plan_days", "plan_at", "runs_a_day", "language", "plans_since", "updated_at", "updated_by"] as const;
const values = (s: CeoDaySettings, plansSince: string | null, by: string, at: string) => [s.readsToday, s.providers, s.receiver?.runtime ?? null, s.receiver?.connectionId ?? null, s.plansDay, s.planDays, s.planAt, s.runsADay, s.language, plansSince, at, by];

@Injectable()
export class DayRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- what the owner allows --------------------------------------------------------------------------------------------

  async settings(orbitId: string, lock: "update" | "share" | null = null): Promise<KeptDaySettings | null> {
    const r = await this.db.one(`SELECT * FROM executive.day_settings WHERE account_id = $1${lock === null ? "" : lock === "update" ? " FOR NO KEY UPDATE" : " FOR SHARE"}`, [orbitId]);
    return r === null ? null : settingsOf(r);
  }

  // The first save (`expected` 0), or a later one against the version its owner read. False: it is another by now.
  async save(orbitId: string, expected: number, s: CeoDaySettings, plansSince: string | null, by: string, at: string): Promise<boolean> {
    if (expected === 0) {
      return (
        (await this.db.run(
          `INSERT INTO executive.day_settings (account_id, ${SET.join(", ")}, created_at, version) VALUES ($1, ${SET.map((_, i) => `$${i + 2}`).join(", ")}, $${SET.length + 2}, 1) ON CONFLICT (account_id) DO NOTHING`,
          [orbitId, ...values(s, plansSince, by, at), at],
        )) > 0
      );
    }
    return (await this.db.run(`UPDATE executive.day_settings SET ${SET.map((c, i) => `${c} = $${i + 3}`).join(", ")}, version = version + 1 WHERE account_id = $1 AND version = $2`, [orbitId, expected, ...values(s, plansSince, by, at)])) > 0;
  }

  // The accounts whose newest briefing may be owed a plan: it was made since plans are made by themselves, and no run for it
  // came to its own end yet.
  async owed(limit: number): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT s.account_id FROM executive.day_settings s JOIN app.accounts a ON a.id = s.account_id AND a.status = 'active'
         JOIN LATERAL (SELECT b.id, b.made_at FROM today.briefings b WHERE b.account_id = s.account_id ORDER BY b.period DESC LIMIT 1) b ON b.made_at >= s.plans_since
        WHERE s.plans_day AND ${notDeleting("s.account_id")}
          AND NOT EXISTS (SELECT 1 FROM executive.day_tries t WHERE t.account_id = s.account_id AND t.ended_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM executive.day_plans p JOIN executive.day_tries t ON t.account_id = p.account_id AND t.plan_id = p.id WHERE p.account_id = s.account_id AND p.briefing_id = b.id AND t.outcome <> 'interrupted')
        ORDER BY s.account_id LIMIT $1`,
      [limit],
    );
    return rows.map((r) => String(r.account_id));
  }

  // The accounts with a run asked for that has not begun: what allowed it may be gone.
  async waiting(): Promise<string[]> {
    return (await this.db.query(`SELECT account_id FROM executive.day_tries WHERE ended_at IS NULL AND ${notDeleting("day_tries.account_id")} ORDER BY account_id`)).map((r) => String(r.account_id));
  }

  // ---- the plans ----------------------------------------------------------------------------------------------------------

  async plan(orbitId: string, id: string): Promise<DayPlanRecord | null> {
    const r = await this.db.one(`${PLAN} WHERE p.account_id = $1 AND p.id = $2`, [orbitId, id]);
    return r === null ? null : planOf(r);
  }

  // One held to the end of the caller's transaction.
  async held(orbitId: string, id: string): Promise<DayPlanRecord | null> {
    const r = await this.db.one(`${PLAN} WHERE p.account_id = $1 AND p.id = $2 FOR NO KEY UPDATE OF p`, [orbitId, id]);
    return r === null ? null : planOf(r);
  }

  // What Orbit Today shows of a day: of the plans whose words are kept, the last its owner did not put away -- or, when they
  // put every one away, the last.
  async shown(orbitId: string, period: string): Promise<DayPlanRecord | null> {
    const r = await this.db.one(`${PLAN} WHERE p.account_id = $1 AND p.period = $2 AND p.words IS NOT NULL ORDER BY p.settled IS NOT DISTINCT FROM 'dismissed', p.made_at DESC, p.id DESC LIMIT 1`, [orbitId, period]);
    return r === null ? null : planOf(r);
  }

  // When one was last written for a day, whatever became of it -- or for any day, when none is named.
  async lastMade(orbitId: string, period: string | null = null): Promise<string | null> {
    return strOrNull((await this.db.one("SELECT max(made_at) AS made_at FROM executive.day_plans WHERE account_id = $1 AND ($2::text IS NULL OR period = $2)", [orbitId, period]))?.made_at);
  }

  // The plan that goes with a briefing, made once: its words come with the first run that writes them.
  async forBriefing(orbitId: string, b: { id: string; period: string; timezone: string }, at: string): Promise<string> {
    await this.db.run(
      "INSERT INTO executive.day_plans (id, account_id, period, timezone, briefing_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) ON CONFLICT (account_id, period) WHERE message_id IS NULL DO NOTHING",
      [randomUUID(), orbitId, b.period, b.timezone, b.id, at],
    );
    return String((await this.db.one("SELECT id FROM executive.day_plans WHERE account_id = $1 AND briefing_id = $2", [orbitId, b.id]))?.id);
  }

  // What a run wrote. Whatever the owner did with an earlier one of the same briefing was about that one.
  async write(orbitId: string, id: string, m: DayPlanMade): Promise<void> {
    await this.db.run(
      `UPDATE executive.day_plans SET words = $3::jsonb, given = $4::jsonb, digest = $5, given_items = $6, employee_id = $7, author_name = $8, appointment_id = $9, appointment_revision = $10, made_at = $11, emptied_at = NULL,
              settled = NULL, settled_at = NULL, settled_by = NULL, updated_at = $11, version = version + 1 WHERE account_id = $1 AND id = $2`,
      [orbitId, id, jsonParam(m.words), jsonParam(m.given), m.digest, m.givenItems, m.author.employeeId, m.author.name, m.author.appointmentId, m.author.appointmentRevision, m.at],
    );
  }

  // The plan an answer in CEO Chat wrote, kept with the answer.
  async ofAnswer(orbitId: string, p: { id: string; messageId: string; period: string; timezone: string }, m: DayPlanMade): Promise<void> {
    await this.db.run("INSERT INTO executive.day_plans (id, account_id, period, timezone, message_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)", [p.id, orbitId, p.period, p.timezone, p.messageId, m.at]);
    await this.write(orbitId, p.id, m);
  }

  async settle(orbitId: string, id: string, how: CeoPlanEnding, by: string, at: string): Promise<void> {
    await this.db.run("UPDATE executive.day_plans SET settled = $3, settled_at = $4, settled_by = $5, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, how, at, by]);
  }

  // The words of every plan that was made from one of these things go.
  async emptied(orbitId: string, itemIds: readonly string[], at: string): Promise<number> {
    return this.db.run("UPDATE executive.day_plans SET words = NULL, emptied_at = $3, updated_at = $3, version = version + 1 WHERE account_id = $1 AND words IS NOT NULL AND given_items && $2::uuid[]", [orbitId, itemIds, at]);
  }

  async names(orbitId: string, ids: { records: readonly string[]; missions: readonly string[]; departments: readonly string[] }): Promise<PlanNames> {
    const rows = await this.db.query(
      `SELECT 'records' AS kind, id, title AS name FROM records.documents WHERE account_id = $1 AND id = ANY($2::uuid[]) AND publication = 'published'
       UNION ALL SELECT 'missions', id, title FROM workforce.missions WHERE account_id = $1 AND id = ANY($3::uuid[])
       UNION ALL SELECT 'departments', id, name FROM workforce.departments WHERE account_id = $1 AND id = ANY($4::uuid[]) AND archived_at IS NULL`,
      [orbitId, ids.records, ids.missions, ids.departments],
    );
    const of = (kind: keyof PlanNames) => new Map(rows.filter((r) => r.kind === kind).map((r) => [String(r.id), String(r.name)]));
    return { records: of("records"), missions: of("missions"), departments: of("departments") };
  }

  // ---- the runs -------------------------------------------------------------------------------------------------------------

  async addTry(orbitId: string, t: Pick<DayTry, "planId" | "runId" | "askedFor" | "settingsVersion" | "day" | "askedAt">): Promise<void> {
    await this.db.run("INSERT INTO executive.day_tries (id, account_id, plan_id, run_id, asked_for, settings_version, day, asked_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [randomUUID(), orbitId, t.planId, t.runId, t.askedFor, t.settingsVersion, t.day, t.askedAt]);
  }

  async live(orbitId: string): Promise<DayTry | null> {
    const r = await this.db.one("SELECT * FROM executive.day_tries WHERE account_id = $1 AND ended_at IS NULL", [orbitId]);
    return r === null ? null : tryOf(r);
  }

  async tryOfRun(orbitId: string, runId: string): Promise<DayTry | null> {
    const r = await this.db.one("SELECT * FROM executive.day_tries WHERE account_id = $1 AND run_id = $2", [orbitId, runId]);
    return r === null ? null : tryOf(r);
  }

  // The last that was asked for on a day.
  async lastTry(orbitId: string, period: string): Promise<DayTry | null> {
    const r = await this.db.one("SELECT t.* FROM executive.day_tries t JOIN executive.day_plans p ON p.account_id = t.account_id AND p.id = t.plan_id WHERE t.account_id = $1 AND p.period = $2 ORDER BY t.asked_at DESC, t.id DESC LIMIT 1", [orbitId, period]);
    return r === null ? null : tryOf(r);
  }

  // How many runs a calendar day of the owner's had: those that began, and the one that may still.
  async used(orbitId: string, day: string): Promise<number> {
    return Number((await this.db.one("SELECT count(*)::int AS n FROM executive.day_tries WHERE account_id = $1 AND day = $2 AND (began_at IS NOT NULL OR ended_at IS NULL)", [orbitId, day]))?.n ?? 0);
  }

  // The CEO was given these: said before its AI is.
  async gave(orbitId: string, runId: string, itemIds: readonly string[]): Promise<void> {
    await this.db.run("UPDATE executive.day_tries SET given_items = $3 WHERE account_id = $1 AND run_id = $2 AND ended_at IS NULL", [orbitId, runId, itemIds]);
  }

  async began(orbitId: string, runId: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE executive.day_tries SET began_at = $3 WHERE account_id = $1 AND run_id = $2 AND ended_at IS NULL", [orbitId, runId, at])) > 0;
  }

  // False: it had ended.
  async ended(orbitId: string, runId: string, outcome: DayTryOutcome, code: string | null, detail: string | null, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE executive.day_tries SET ended_at = $3, outcome = $4, code = $5, detail = $6 WHERE account_id = $1 AND run_id = $2 AND ended_at IS NULL", [orbitId, runId, at, outcome, code, detail === null ? null : detail.slice(0, 1000)])) > 0;
  }

  // The runs under way that were given one of these things.
  async runsWith(orbitId: string, itemIds: readonly string[]): Promise<string[]> {
    return (await this.db.query("SELECT run_id FROM executive.day_tries WHERE account_id = $1 AND ended_at IS NULL AND given_items && $2::uuid[]", [orbitId, itemIds])).map((r) => String(r.run_id));
  }
}
