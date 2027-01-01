// EMPLOYEES' OWN WORK, AS ROWS, for tests that ask the database alone: an account, its employees, what they look after, what
// was found and what was begun of it -- written through the repositories the application writes with, at instants a test
// names, without an application beside them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isHolding, noResources, usualAutonomySettings, type AssignmentState, type AutonomyAct, type AutonomySettings, type ResponsibilityDocument } from "@orbit-web/contracts";
import { digestOf } from "../contexts/autonomy/application/digest.js";
import type { Found, Occurrence } from "../contexts/autonomy/domain/occurrence.js";
import type { Responsibility } from "../contexts/autonomy/domain/responsibility.js";
import { ClaimsRepository } from "../contexts/autonomy/infrastructure/claims.repository.js";
import { OccurrencesRepository } from "../contexts/autonomy/infrastructure/occurrences.repository.js";
import { AutonomyProfilesRepository, type ProfileWrite } from "../contexts/autonomy/infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository, scopeOf } from "../contexts/autonomy/infrastructure/responsibilities.repository.js";
import { Db } from "../infra/db/db.js";
import { migrate } from "../infra/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "./database.js";

// Friday, 09:00 in Hanoi.
export const NOW = "2027-01-01T02:00:00.000Z";
export const at = (minutes: number): string => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
export const AN = "user:an";

export const document = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => ({
  name: "Look into new bugs", description: "", objective: "No bug waits a day.", kind: "investigate",
  trigger: { kind: "event", events: ["github.issue_assigned"] }, sources: [{ kind: "event_source", sourceId: randomUUID(), repositories: [] }], workTypes: ["issue"], conditions: { all: [] }, triage: { ai: false, question: "" },
  work: { instructions: "Find the cause.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["The cause is named"] },
  actions: ["workspace.execute"], resources: noResources(), verification: { by: "nobody", reviewerId: null, evidence: [] },
  limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 }, askBeforeStart: false, escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true },
  priority: 5, critical: false, independent: false, expiry: { at: null, afterStarts: null }, ...over,
});
export const finding = (n: number, over: Partial<Found> = {}): Found => ({ subject: `github:issue:7:${n}`, round: "1", what: "github.issue_assigned", workType: "issue", title: `Issue ${n}`, url: null, facts: { labels: ["bug"] }, source: "event_source:1", entry: null, correlationId: "c", causalDepth: 0, reference: `issue ${n}`, repositories: [], ...over });
export const act = (what: AutonomyAct, minutes = 0): { act: AutonomyAct; reason: string; by: string; at: string } => ({ act: what, reason: "", by: AN, at: at(minutes) });
export const write = (employeeId: string, over: Partial<ProfileWrite> = {}, settings: Partial<AutonomySettings> = {}): ProfileWrite => ({ employeeId, enabled: false, settings: { ...usualAutonomySettings("Asia/Ho_Chi_Minh"), ...settings }, pause: null, version: 0, ...over });

export class AutonomyRows {
  private t!: TestDatabase;
  db!: Db;
  profiles!: AutonomyProfilesRepository;
  responsibilities!: ResponsibilitiesRepository;
  occurrences!: OccurrencesRepository;
  claims!: ClaimsRepository;

  async open(): Promise<void> {
    this.t = await createTestDatabase();
    const db = new Db({ url: this.t.url, poolMax: 12, connectTimeoutMs: 5_000, statementTimeoutMs: 30_000, searchPath: ["app", "research", "governance", "workforce", "public"] });
    await migrate(db);
    this.on(db);
  }

  // Written into the database of an application that runs (whose it is to close).
  on(db: Db): this {
    this.db = db;
    this.profiles = new AutonomyProfilesRepository(db);
    this.responsibilities = new ResponsibilitiesRepository(db);
    this.occurrences = new OccurrencesRepository(db);
    this.claims = new ClaimsRepository(db);
    return this;
  }

  async shut(): Promise<void> {
    await this.db.close();
    await this.t.drop();
  }

  readonly account = async (): Promise<string> => {
    const id = randomUUID();
    await this.db.query("INSERT INTO app.accounts (id, kind, display_name, company_name, contact_email, timezone, locale, status, created_at, updated_at) VALUES ($1, 'customer', 'Somebody', '', NULL, 'UTC', 'en', 'active', $2, $2)", [id, NOW]);
    await this.db.query("INSERT INTO workforce.offices (id, account_id, name, created_by, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Octo', 'owner:x', $2, $2)", [id, NOW]);
    return id;
  };

  readonly employee = async (orbitId: string, name = "David"): Promise<string> => {
    const id = randomUUID();
    await this.db.query("INSERT INTO workforce.employees (id, account_id, name, kind, employment, profile_revision, resource_revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'permanent', 'active', 1, 1, 'owner:x', $4, $4)", [id, orbitId, name, NOW]);
    return id;
  };

  // (`minutes`: how long each attempt of it may take.)
  readonly mission = async (orbitId: string, o: { state?: string; at?: string; minutes?: number } = {}): Promise<string> => {
    const id = randomUUID();
    await this.db.query("INSERT INTO workforce.missions (id, account_id, title, goal, state, created_by, acceptance_mode, acceptance_criteria, deliverables, source_revision_ids, created_at, updated_at, run_ceiling) VALUES ($1, $2, 'M', 'G', $4, 'owner:x', 'owner_review', '[]', '[]', '[]', $3, $3, $5::jsonb)", [id, orbitId, o.at ?? NOW, o.state ?? "open", o.minutes === undefined ? null : JSON.stringify({ timeoutMinutes: o.minutes })]);
    return id;
  };

  // Work of a mission: its root, or a part of one. (`letGo`: whoever handed it in is free for other work; `apart`: it holds
  // nobody from the start, as what somebody began by themselves does.)
  readonly assignment = async (orbitId: string, missionId: string, employeeId: string, state: AssignmentState, o: { parentId?: string; letGo?: boolean; apart?: boolean } = {}): Promise<string> => {
    const id = randomUUID();
    const [parent, letGo] = [o.parentId ?? null, o.letGo ?? false];
    await this.db.tx(async () => {
      const own = (await this.db.one("SELECT 1 AS x FROM workforce.missions WHERE account_id = $1 AND id = $2 AND origin_kind = 'responsibility'", [orbitId, missionId])) !== null;
      const apart = o.apart ?? (own && parent === null);
      await this.db.query(
        "INSERT INTO workforce.assignments (id, account_id, mission_id, parent_id, unit_key, employee_id, state, let_go, apart, brief, eligible_at, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '{}', $10, 'owner:x', $10, $10)",
        [id, orbitId, missionId, parent, parent === null ? null : id, employeeId, state, letGo, apart, NOW],
      );
      if (isHolding(state) && !letGo && !apart) await this.db.query("INSERT INTO workforce.reservations (account_id, employee_id, assignment_id, reserved_at) VALUES ($1, $2, $3, $4)", [orbitId, employeeId, id, NOW]);
    });
    return id;
  };

  // An attempt of it, from one minute (none: it waits for a place) to another (none: it goes on). `given`: the minutes it was
  // given when it started; `connectionId`: what its AI runs on; `usd`: what its CLI said it cost. Returns which it is.
  readonly run = async (orbitId: string, assignmentId: string, employeeId: string, no: number, from: number | null, until: number | null, o: { given?: number; connectionId?: string; usd?: number } = {}): Promise<string> => {
    const id = randomUUID();
    const state = from === null ? "requested" : until === null ? "running" : "succeeded";
    const requested = o.connectionId === undefined ? {} : { connectionId: o.connectionId };
    const resources = o.given === undefined ? null : JSON.stringify({ requested: { timeoutMinutes: o.given } });
    await this.db.query(
      `INSERT INTO workforce.runs (id, account_id, assignment_id, employee_id, attempt_no, state, dispatch_key, fence, requested, purpose, scheduling_class, started_at, ended_at, created_at, updated_at, resources, model_usage)
       VALUES ($1, $2, $3, $4, $5, $6, gen_random_uuid()::text, 1, $7::jsonb, 'work', 'NEW_WORK', $8, $9, $10, $10, $11::jsonb, $12::jsonb)`,
      [id, orbitId, assignmentId, employeeId, no, state, JSON.stringify(requested), from === null ? null : at(from), until === null ? null : at(until), at(from ?? 0), resources, o.usd === undefined ? null : JSON.stringify({ costUsd: o.usd })],
    );
    return id;
  };

  // What its AI was asked, or its CEO: a run without tools.
  readonly toolless = async (orbitId: string, employeeId: string, purpose: "answer" | "day_plan" | "triage", from: number | null, until: number | null, usd: number | null = null): Promise<void> => {
    const state = from === null ? "waiting" : until === null ? "running" : "succeeded";
    await this.db.query(
      `INSERT INTO workforce.conversation_runs (id, account_id, employee_id, state, requested, purpose, priority, waiting_since, started_at, ended_at, created_at, updated_at, model_usage)
       VALUES (gen_random_uuid(), $1, $2, $3, '{}', $4, 5, $5, $6, $7, $5, $5, $8::jsonb)`,
      [orbitId, employeeId, state, purpose, at(from ?? 0), from === null ? null : at(from), until === null ? null : at(until), usd === null ? null : JSON.stringify({ costUsd: usd })],
    );
  };

  readonly responsibility = async (orbitId: string, employeeId: string, over: Partial<Responsibility> = {}, d = document()): Promise<Responsibility> => {
    const r: Responsibility = { id: randomUUID(), employeeId, state: "draft", pause: null, revision: 1, document: d, problems: [], digest: digestOf(employeeId, d), copiedFrom: null, template: null, nextLookAt: null, lookedAt: null, createdBy: AN, createdAt: NOW, updatedBy: AN, updatedAt: NOW, retiredAt: null, since: null, version: 1, ...over };
    await this.responsibilities.insert(orbitId, { ...r, state: "draft" });
    return r.state === "draft" ? r : this.responsibilities.save(orbitId, r);
  };

  // Somebody's yes to it as it is now. Returns which yes that is.
  readonly yes = async (orbitId: string, r: Responsibility, over: { expiresAt?: string | null; id?: string; once?: boolean } = {}): Promise<string> => {
    const id = over.id ?? randomUUID();
    await this.responsibilities.authorize(orbitId, { id, once: over.once ?? false, responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision, digest: r.digest, actions: r.document.actions, scope: scopeOf(r.document), grantedBy: AN, grantedAt: NOW, expiresAt: over.expiresAt ?? null });
    return id;
  };

  readonly found = async (orbitId: string, r: Responsibility, f: Found, minutes = 0): Promise<Occurrence> => {
    const o = await this.occurrences.found(orbitId, { responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision }, f, at(minutes));
    assert.ok(o !== null);
    return o;
  };

  // Found, and a mission begun for it at that minute.
  readonly began = async (orbitId: string, r: Responsibility, authorizationId: string, f: Found, minutes: number, missionId: string): Promise<Occurrence> => this.begun(orbitId, await this.found(orbitId, r, f, minutes), authorizationId, minutes, missionId);

  // A mission begun for something that was found: as the application makes it, it is of the responsibility that found that, and
  // its root holds nobody.
  readonly begun = async (orbitId: string, { id }: Pick<Occurrence, "id">, authorizationId: string, minutes: number, missionId: string): Promise<Occurrence> => {
    const [hand, until] = [randomUUID(), at(minutes + 1)];
    const o = await this.occurrences.take(orbitId, id, "EVALUATING", hand, at(minutes), until);
    assert.ok(o !== null);
    await this.ownWork(orbitId, missionId, o);
    const ready = await this.occurrences.step(orbitId, o, "READY", "sweep", { decision: "CREATE_NEW_WORK", authorizationId }, at(minutes));
    const dispatching = await this.occurrences.take(orbitId, ready.id, "DISPATCHING", hand, at(minutes), until);
    assert.ok(dispatching !== null);
    return this.occurrences.step(orbitId, dispatching, "LINKED", "sweep", { decision: "CREATE_NEW_WORK", reason: { code: "started", words: "Work was begun." }, missionId, began: true }, at(minutes));
  };

  private async ownWork(orbitId: string, missionId: string, o: Occurrence): Promise<void> {
    await this.db.tx(async () => {
      const made = await this.db.run("UPDATE workforce.missions SET origin_kind = 'responsibility', origin_ref = $3, external_ref = $4 WHERE account_id = $1 AND id = $2 AND origin_kind IS NULL", [orbitId, missionId, o.responsibilityId, o.id]);
      if (made === 0) return;
      await this.db.query("DELETE FROM workforce.reservations WHERE account_id = $1 AND assignment_id IN (SELECT id FROM workforce.assignments WHERE account_id = $1 AND mission_id = $2 AND parent_id IS NULL)", [orbitId, missionId]);
      await this.db.query("UPDATE workforce.assignments SET apart = true WHERE account_id = $1 AND mission_id = $2 AND parent_id IS NULL", [orbitId, missionId]);
    });
  }
}
