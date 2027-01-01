// WHAT EMPLOYEES' OWN WORK HOLDS, AND WHAT A COMPANY LEAVES IT (0.9.1, ADR 0069), on PostgreSQL: what it holds of a server and of
// an AI connection is read from the runs themselves, and nothing that somebody gave is counted as its; what a company keeps is
// kept in versions, and what cannot be read lets nobody have more; and what a provider said of its limit is remembered of the
// connection it said it of, until it is over.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { usualCompanyAutonomy, type CompanyAutonomySettings } from "@orbit-web/contracts";
import { CompanySettingsRepository } from "../../src/contexts/autonomy/infrastructure/company-settings.repository.js";
import type { Found } from "../../src/contexts/autonomy/domain/occurrence.js";
import { OwnWorkReader } from "../../src/contexts/execution/infrastructure/own-work.reader.js";
import { ConnectionStore } from "../../src/infra/connections/stores.js";
import { ProviderLimits } from "../../src/modules/connections/provider-limits.js";
import { at, AutonomyRows, finding, NOW } from "../../src/testing/autonomy-rows.js";
import { DomainError } from "../../src/contexts/shared/domain.js";

const MINUTE = 60_000;
const refusalOf = (work: Promise<unknown>): Promise<string> => work.then(() => "", (err: unknown) => (err instanceof DomainError ? err.code : String(err)));

describe("what own work holds", () => {
  const rows = new AutonomyRows();
  const { account, employee, mission, assignment, run, toolless, responsibility, yes, began } = rows;
  let own: OwnWorkReader;

  const holds = (orbitId: string, runId: string, cpu: number, memory: number, released = false) =>
    rows.db.query("INSERT INTO workforce.compute_reservations (account_id, run_id, cpu_millis, memory_mib, scratch_mib, model_plane, reserved_at, released_at) VALUES ($1, $2, $3, $4, 0, '{}', $5, $6)", [orbitId, runId, cpu, memory, NOW, released ? NOW : null]);
  const fills = (orbitId: string, assignmentId: string, mib: number) =>
    rows.db.query("INSERT INTO workforce.storage_usage (account_id, category, owner_ref, committed_mib) VALUES ($1, 'scratch', $2, $3)", [orbitId, assignmentId, mib]);
  const connection = async (orbitId: string, label: string, o: { runtime?: string; isDefault?: boolean } = {}): Promise<string> => {
    const id = randomUUID();
    await rows.db.query(
      "INSERT INTO app.ai_connections (id, account_id, runtime, label, is_default, method, home, auth_state, catalog, capabilities, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, 'subscription', $6, 'connected', '{}', '{}', 'owner:x', $7, $7)",
      [id, orbitId, o.runtime ?? "claude", label, o.isDefault ?? false, `${orbitId}/${id}`, NOW],
    );
    return id;
  };
  const byHand = (n: number): Found => finding(n, { subject: `run:${n}`, what: "manual", source: "person", workType: null });

  before(async () => {
    await rows.open();
    own = new OwnWorkReader(rows.db);
  });
  after(() => rows.shut());

  test("of a server: what nobody gave, a colleague's part of it too -- not what a person gave or had it run, nor what was handed over or given back", async () => {
    const a = await account();
    const [david, mai, tam] = [await employee(a), await employee(a, "Mai"), await employee(a, "Tam")];
    const r = await responsibility(a, david);
    const grant = await yes(a, r);
    const m = await mission(a);
    await began(a, r, grant, finding(1), -10, m);
    const root = await assignment(a, m, david, "WAITING_FOR_SUBORDINATES");
    await holds(a, await run(a, root, david, 1, -10, -5), 1000, 2048, true);
    await holds(a, await run(a, root, david, 2, -4, null), 1000, 2048);
    const part = await assignment(a, m, mai, "RUNNING", { parentId: root });
    await holds(a, await run(a, part, mai, 1, -3, null), 500, 1024);
    await fills(a, root, 300);
    await fills(a, part, 200);
    // A person's: one they gave, and one they had it run.
    const given = await mission(a);
    const work = await assignment(a, given, tam, "RUNNING");
    await holds(a, await run(a, work, tam, 1, -3, null), 4000, 8192);
    await fills(a, work, 9_000);
    const asked = await mission(a);
    await began(a, r, grant, byHand(2), -2, asked);
    const once = await assignment(a, asked, david, "RUNNING");
    await holds(a, await run(a, once, david, 1, -2, null), 4000, 8192);
    await fills(a, once, 9_000);
    assert.deepEqual((await own.held()).get(a), { cpuMillis: 1500, memoryMiB: 3072, running: 2, storageMiB: 0 });
    assert.deepEqual([...(await own.storage([a]))], [[a, 500]]);
    // What its AI is asked of what it found is its too; what the CEO answers is not.
    await toolless(a, david, "triage", -1, null);
    await toolless(a, mai, "answer", -1, null);
    await rows.db.query("UPDATE workforce.conversation_runs SET cpu_millis = 500, memory_mib = 1024, reserved_at = $2 WHERE account_id = $1", [a, NOW]);
    assert.deepEqual((await own.held()).get(a), { cpuMillis: 2000, memoryMiB: 4096, running: 3, storageMiB: 0 });
    // Handed over by a person: work like any other.
    await rows.db.tx(async () => {
      await rows.db.query("UPDATE workforce.assignments SET apart = false WHERE id = $1", [root]);
      await rows.db.query("INSERT INTO workforce.reservations (account_id, employee_id, assignment_id, reserved_at) VALUES ($1, $2, $3, $4)", [a, david, root, NOW]);
    });
    assert.deepEqual([(await own.held()).get(a)?.running, (await own.storage([a])).size], [1, 0]);
    assert.deepEqual([(await own.held()).get(await account()), (await own.storage([])).size], [undefined, 0]);
  });

  test("of an AI connection: everything that runs on it, whoever asked; what names none is its runtime's default one's", async () => {
    const [a, b] = [await account(), await account()];
    const [first, second, codex] = [await connection(a, "Team plan", { isDefault: true }), await connection(a, "API key"), await connection(a, "Codex", { runtime: "codex" })];
    const elsewhere = await connection(b, "Theirs", { isDefault: true });
    const [david, mai] = [await employee(a), await employee(a, "Mai")];
    const r = await responsibility(a, david);
    const m = await mission(a);
    await began(a, r, await yes(a, r), finding(1), -10, m);
    await run(a, await assignment(a, m, david, "RUNNING"), david, 1, -10, null, { connectionId: second });
    await run(a, await assignment(a, await mission(a), mai, "RUNNING"), mai, 1, -10, null, { connectionId: second });
    await toolless(a, david, "triage", -1, null);
    await toolless(a, mai, "answer", -1, null);
    await toolless(a, david, "triage", -5, -4);
    const chat = async (orbitId: string, id: string, connectionId: string | null, status: string): Promise<void> => {
      await rows.db.query("INSERT INTO app.sessions (id, account_id, owner_email, title, model, effort, mode, workspace_path, connection_id, claude_session_id, status, created_at, updated_at) VALUES ($1, $2, 'an@example.test', 'T', 'default', 'default', 'default', '/w', $3, 'c', 'idle', $4, $4)", [id, orbitId, connectionId, NOW]);
      await rows.db.query("INSERT INTO app.runs (id, account_id, session_id, status, model, resumed, started_at) VALUES ($1, $2, $3, $4, 'default', false, $5)", [`run-${id}`, orbitId, id, status, NOW]);
    };
    await chat(a, "chat-1", null, "running");
    await chat(a, "chat-2", second, "running");
    await chat(a, "chat-3", second, "completed");
    await chat(b, "chat-4", null, "running");
    await rows.db.query("INSERT INTO research.research_workspaces (id, account_id, owner_email, name, created_at, updated_at) VALUES ('ws-1', $1, 'an@example.test', 'W', $2, $2)", [a, NOW]);
    await rows.db.query("INSERT INTO research.research_sessions (id, account_id, workspace_id, title, model, effort, status, created_by, created_at, updated_at) VALUES ('rs-1', $1, 'ws-1', 'T', 'default', 'default', 'running', 'x', $2, $2)", [a, NOW]);
    await rows.db.query("INSERT INTO research.research_runs (id, account_id, session_id, workspace_id, status, model, effort, started_at) VALUES ('rr-1', $1, 'rs-1', 'ws-1', 'running', 'default', 'default', $2)", [a, NOW]);
    const used = (await own.connections([a, b])) as Map<string, { id: string; running: number; own: number; limitedUntil: string | null }[]>;
    assert.deepEqual(new Map(used.get(a)?.map((c) => [c.id, [c.running, c.own, c.limitedUntil]])), new Map([[first, [4, 1, null]], [second, [3, 1, null]], [codex, [0, 0, null]]]));
    assert.deepEqual(used.get(b)?.map((c) => [c.id, c.running]), [[elsewhere, 1]]);
    assert.equal((await own.connections([])).size, 0);
  });

  test("what a provider said of its limit is remembered of its connection, asked about ever later, and over with the first that is answered", async () => {
    const a = await account();
    const connections = new ConnectionStore(rows.db);
    const limits = new ProviderLimits(connections);
    const [id, other] = [await connection(a, "Team plan", { isDefault: true }), await connection(a, "API key")];
    const version = (await connections.get(a, id))?.version;
    const began = (minutes: number): string => new Date(Date.now() + minutes * MINUTE).toISOString();
    const fails = (when: string, said = "Claude AI usage limit reached", told: { until: number | null } | null = null) => limits.ran(a, id, { began: when, answered: false, said, told });
    const untilMinutes = async (): Promise<number | null> => {
      const it = (await connections.limited(a)).find((c) => c.id === id);
      return it === undefined ? null : Math.round((Date.parse(it.until) - Date.now()) / MINUTE);
    };
    assert.deepEqual(await connections.limited(a), []);
    await fails(began(-5), "the repository was not found");
    assert.equal(await untilMinutes(), null, "another failure is no limit");
    await fails(began(-5));
    assert.equal(await untilMinutes(), 15);
    // Two that ran beside it met the same one.
    await fails(began(-4));
    await fails(began(-3));
    assert.equal(await untilMinutes(), 15);
    // One that began before it and was answered since says nothing of now.
    await limits.ran(a, id, { began: began(-10), answered: true, said: "", told: null });
    assert.equal(await untilMinutes(), 15);
    // Met again by one that began after: twice as long, and so on. Where the provider says when, then.
    await fails(began(1));
    assert.equal(await untilMinutes(), 30);
    await rows.db.query("UPDATE app.ai_connections SET limited_since = now() - interval '1 hour' WHERE id = $1", [id]);
    await fails(began(-1));
    assert.equal(await untilMinutes(), 60);
    await rows.db.query("UPDATE app.ai_connections SET limited_since = now() - interval '1 hour' WHERE id = $1", [id]);
    await fails(began(-1), "", { until: Date.now() + 200 * MINUTE });
    assert.equal(await untilMinutes(), 200);
    assert.deepEqual([(await own.connections([a])).get(a)?.map((c) => [c.id, c.limitedUntil !== null])], [[[id, true], [other, false]]]);
    await limits.ran(a, id, { began: null, answered: false, said: "usage limit reached", told: null });
    await limits.ran(a, id, { began: began(1), answered: true, said: "", told: null });
    assert.equal(await untilMinutes(), null);
    await fails(began(2));
    assert.equal(await untilMinutes(), 15, "from the beginning again");
    // It is the same connection all the while, in the same version; and another company's is never touched.
    assert.equal((await connections.get(a, id))?.version, version);
    await limits.ran(await account(), id, { began: began(3), answered: true, said: "", told: null });
    assert.equal(await untilMinutes(), 15);
    // (None named: the default one's.)
    await limits.ran(a, null, { began: began(4), answered: true, said: "", told: null });
    assert.equal(await untilMinutes(), null);
    // A limit that is over is none, though nothing ran since; and another credential has one of its own.
    await fails(began(5));
    await rows.db.query("UPDATE app.ai_connections SET limited_since = now() - interval '2 hours', limited_until = now() - interval '1 minute' WHERE id = $1", [id]);
    assert.deepEqual([await connections.limited(a), (await own.connections([a])).get(a)?.find((c) => c.id === id)?.limitedUntil], [[], null]);
    await fails(began(6));
    assert.equal(await untilMinutes(), 30, "it was so again");
    await connections.setCredential(a, id, "ref", NOW);
    assert.equal(await untilMinutes(), null);
    await assert.rejects(rows.db.query("UPDATE app.ai_connections SET limited_until = now() WHERE id = $1", [id]), /connection_limited/);
  });

  test("what a company keeps is kept in versions; with none, what is usual holds, and what cannot be read lets nobody have more", async () => {
    const [a, b] = [await account(), await account()];
    const company = new CompanySettingsRepository(rows.db);
    const settings: CompanyAutonomySettings = { ...usualCompanyAutonomy(), kept: { people: 10, reviews: 30, factory: 5 }, limits: { concurrentRuns: 4, dailyRuns: null, dailyMinutes: 600 }, departments: [{ departmentId: randomUUID(), concurrentRuns: 1, dailyRuns: null, dailyMinutes: null }] };
    assert.deepEqual(await company.get(a), { settings: usualCompanyAutonomy(), problems: [], version: 0, updatedAt: null, updatedBy: null });
    const first = await company.save(a, settings, 0, "user:an", at(0));
    assert.deepEqual([first.settings, first.version, first.updatedAt, first.updatedBy], [settings, 1, at(0), "user:an"]);
    assert.equal(await refusalOf(company.save(a, settings, 0, "user:an", at(1))), "stale_version", "somebody was there first");
    assert.equal((await company.save(a, usualCompanyAutonomy(), 1, "user:bao", at(2))).version, 2);
    assert.equal(await refusalOf(company.save(a, settings, 1, "user:an", at(3))), "stale_version");
    assert.deepEqual(await company.of([a, b]), new Map([[a, usualCompanyAutonomy()], [b, usualCompanyAutonomy()]]));
    await rows.db.query("UPDATE autonomy.company_settings SET settings = '{\"kept\": {\"people\": -5}}' WHERE account_id = $1", [a]);
    const unread = await company.get(a);
    assert.ok(unread.problems.length > 0);
    assert.deepEqual([unread.settings.kept.people, unread.settings.perConnection, unread.settings.limits], [90, 1, { concurrentRuns: 1, dailyRuns: 1, dailyMinutes: 10 }]);
    assert.deepEqual((await company.of([a])).get(a), unread.settings);
  });
});
