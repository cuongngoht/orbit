// WHAT A COMPANY IS, IN THE DATABASE (0.9.1, ADR 0068), held against PostgreSQL's own catalogue: every table is the
// company's or the account's and nobody forgot one; the company's go in an order its references allow; and what history
// never lets go of is let go of for a company being deleted, and for no other.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { COMPANY_TABLES, KEPT_TABLES } from "../../src/contexts/workforce/domain/company-tables.js";
import { CompanyDeletionRepository } from "../../src/contexts/workforce/infrastructure/company-deletion.repository.js";
import { Db } from "../../src/infra/db/db.js";
import { migrate, MIGRATOR_SCHEMA, ownedSchemas } from "../../src/infra/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "../../src/testing/database.js";

describe("a company's rows, and the account's", () => {
  let t: TestDatabase;
  let db: Db;
  let repo: CompanyDeletionRepository;
  const now = "2026-12-01T09:00:00.000Z";
  const account = async (): Promise<string> => {
    const id = randomUUID();
    await db.query("INSERT INTO app.accounts (id, kind, display_name, company_name, contact_email, timezone, locale, status, created_at, updated_at) VALUES ($1, 'customer', 'Somebody', '', NULL, 'UTC', 'en', 'active', $2, $2)", [id, now]);
    return id;
  };
  const office = async (orbitId: string, name = "Octo"): Promise<string> => {
    const id = randomUUID();
    await db.query("INSERT INTO workforce.offices (id, account_id, name, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'owner:x', $4, $4)", [id, orbitId, name, now]);
    return id;
  };
  const department = async (orbitId: string, systemKind: string | null = null): Promise<string> => {
    const id = randomUUID();
    await db.query("INSERT INTO workforce.departments (id, account_id, name, position, system_kind, created_at, updated_at) VALUES ($1, $2, $3, 0, $4, $5, $5)", [id, orbitId, `D ${id}`, systemKind, now]);
    return id;
  };
  before(async () => {
    t = await createTestDatabase();
    db = new Db({ url: t.url, poolMax: 8, connectTimeoutMs: 5_000, statementTimeoutMs: 30_000, searchPath: ["app", "research", "governance", "workforce", "public"] });
    await migrate(db);
    repo = new CompanyDeletionRepository(db);
  });
  after(async () => {
    await db.close();
    await t.drop();
  });

  const steps = COMPANY_TABLES.flatMap((s, step) => s.of.map((x) => ({ ...x, step, how: s.how })));

  test("every table Orbit Web keeps is in one of the two lists, once: a table a later release adds cannot be forgotten", async () => {
    const real = (await db.query("SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema = ANY($1::text[]) AND table_schema <> $2 ORDER BY 1", [ownedSchemas(), MIGRATOR_SCHEMA])).map((r) => String(r.t));
    const placed = [...steps.map((s) => s.table), ...KEPT_TABLES];
    assert.deepEqual([...placed].sort(), real, "place a new table in contexts/workforce/domain/company-tables.ts: the company's, or the account's");
    assert.equal(new Set(placed).size, placed.length, "each once");
  });

  // What refers to a row goes before it. Rows that refer to one another -- of one table, or of two -- go in one statement.
  test("the order is the references': nothing is removed while something still refers to it, and nothing that stays refers to what goes", async () => {
    const stepOf = new Map(steps.map((s) => [s.table, s]));
    const refs = (await db.query(
      `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, c.conname AS name
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = ANY($1::text[])`,
      [ownedSchemas()],
    )).map((r) => ({ name: String(r.name), child: whole(String(r.child)), parent: whole(String(r.parent)) }));
    assert.ok(refs.length > 300, String(refs.length));
    const wrong: string[] = [];
    for (const { name, child, parent } of refs) {
      const to = stepOf.get(parent);
      if (to === undefined) continue;
      const from = stepOf.get(child);
      if (from === undefined) wrong.push(`${name}: ${child} stays and refers to ${parent}, which goes`);
      else if (from.step > to.step) wrong.push(`${name}: ${child} goes after ${parent}`);
      else if (from.step === to.step && to.how !== "together") wrong.push(`${name}: ${child} and ${parent} refer to one another and go apart`);
    }
    assert.deepEqual(wrong, []);
  });
  // A name as the lists have it: PostgreSQL leaves out a schema the search path finds.
  const SHORT = new Map<string, string>();
  before(async () => {
    for (const r of await db.query("SELECT c.oid::regclass::text AS short, n.nspname || '.' || c.relname AS full FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname = ANY($1::text[])", [ownedSchemas()])) SHORT.set(String(r.short), String(r.full));
  });
  const whole = (name: string): string => SHORT.get(name) ?? name;

  test("each removal is a statement the database takes, a piece at a time; it removes this account's rows and nobody else's", async () => {
    const [a, b] = [await account(), await account()];
    for (const x of [a, b]) await office(x);
    await db.query("INSERT INTO workforce.departments (id, account_id, name, position, created_at, updated_at) SELECT gen_random_uuid(), $1, 'D' || i, i, $2, $2 FROM generate_series(1, 5003) i", [a, now]);
    const kept = await department(b);
    await repo.begin(a, randomUUID(), "owner:x", now, 1);
    assert.deepEqual(await repo.left(a, ["today.sync"]), ["workforce.departments"]);
    const went: number[] = [];
    for (const step of COMPANY_TABLES) {
      let n = await repo.removeSome(a, ["today.sync"], step);
      for (; n > 0; n = await repo.removeSome(a, ["today.sync"], step)) went.push(n);
    }
    assert.deepEqual(went, [5000, 3]);
    assert.deepEqual(await repo.left(a, ["today.sync"]), []);
    assert.deepEqual((await db.query("SELECT id FROM workforce.departments WHERE account_id = $1", [b])).map((r) => r.id), [kept]);
  });

  test("background work of the account's own stays: only the kinds that are the company's go", async () => {
    const a = await account();
    await office(a);
    for (const kind of ["today.sync", "desk.publish"]) await db.query("INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, max_attempts, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'k', 'ready', '{}', now(), 8, now(), now())", [a, kind]);
    const step = COMPANY_TABLES.find((s) => s.of.some((x) => x.table === "workforce.jobs")) as (typeof COMPANY_TABLES)[number];
    assert.equal(await repo.removeSome(a, ["today.sync"], step), 1);
    assert.deepEqual((await db.query("SELECT kind FROM workforce.jobs WHERE account_id = $1", [a])).map((r) => r.kind), ["today.sync"]);
  });

  // The tables whose rows PostgreSQL itself never lets go of or change, each asked of a row that exists.
  test("what history keeps is refused a removal until its company is being deleted -- its own, never another -- and a change always", async () => {
    const kept = (await db.query(
      `SELECT tgrelid::regclass::text AS t, pg_get_triggerdef(oid) AS d FROM pg_trigger WHERE NOT tgisinternal AND pg_get_triggerdef(oid) LIKE '%company_deleting%' ORDER BY 1`,
    )).map((r) => ({ table: whole(String(r.t)), def: String(r.d) }));
    assert.equal(kept.length, 21);
    const removable = new Set(steps.map((s) => s.table));
    // (Why an employee's own work began, or did not, is let go of with age too: autonomy-persistence.spec.ts.)
    const AGED = ["autonomy.decisions"];
    for (const k of kept) {
      assert.match(k.def, AGED.includes(k.table) ? /BEFORE DELETE ON .* FOR EACH ROW WHEN .* AND \(NOT (workforce\.)?company_deleting\(old\.account_id\)\)/ : /BEFORE DELETE ON .* FOR EACH ROW WHEN \(\(NOT (workforce\.)?company_deleting\(old\.account_id\)\)\)/, k.table);
      assert.ok(removable.has(k.table), `${k.table} is the company's`);
    }
    // No other table of the company's refuses a DELETE.
    const refusing = await db.query(
      `SELECT DISTINCT tgrelid::regclass::text AS t FROM pg_trigger WHERE NOT tgisinternal AND (tgtype & 8) <> 0 AND (tgtype & 2) <> 0 AND pg_get_triggerdef(oid) NOT LIKE '%company_deleting%' ORDER BY 1`,
    );
    assert.deepEqual(refusing.map((r) => whole(String(r.t))), ["governance.audit_events", "governance.policy_revisions"], "the account's own");

    const [a, b] = [await account(), await account()];
    for (const x of [a, b]) await office(x);
    const [mine, theirs] = [await department(a, "SOFTWARE_FACTORY"), await department(b, "SOFTWARE_FACTORY")];
    const remove = (orbitId: string, id: string) => db.run("DELETE FROM workforce.departments WHERE account_id = $1 AND id = $2", [orbitId, id]);
    await assert.rejects(remove(a, mine), /built-in department .* cannot be deleted/);
    await repo.begin(a, randomUUID(), "owner:x", now, 1);
    await assert.rejects(remove(b, theirs), /built-in department .* cannot be deleted/, "another company's stays");
    await assert.rejects(db.run("UPDATE workforce.departments SET system_kind = NULL WHERE account_id = $1", [a]), /system_kind is immutable/, "a change is refused even now");
    assert.equal(await remove(a, mine), 1);
  });

  test("a deletion begins against the version its owner read, once, and is never taken back; how far it is can be said", async () => {
    const a = await account();
    await office(a, "Công ty");
    const before = await repo.company(a);
    assert.deepEqual([before?.name, before?.version, before?.deletion], ["Công ty", 1, null]);
    await assert.rejects(repo.begin(a, randomUUID(), "owner:x", now, 2), /read it again/);
    const id = randomUUID();
    const begun = await repo.begin(a, id, "owner:x", now, 1);
    assert.deepEqual(begun.deletion, { id, step: "stopping", requestedAt: now, requestedBy: "owner:x", waiting: null });
    assert.equal(begun.version, 2);
    await assert.rejects(repo.begin(a, randomUUID(), "owner:y", now, 2), /read it again/, "one deletion");
    assert.deepEqual(await repo.going().then((g) => g.filter((x) => x.orbitId === a)), [{ orbitId: a, deletionId: id }]);
    assert.equal(await repo.at(a, id, "volumes", "the allocator did not answer"), true);
    assert.equal(await repo.at(a, id, "volumes", "the allocator did not answer"), false, "said already");
    assert.equal(await repo.at(a, randomUUID(), "records", null), false, "another deletion's");
    assert.deepEqual((await repo.company(a))?.deletion?.waiting, "the allocator did not answer");
    for (const change of ["deletion_id = NULL, deletion_requested_at = NULL, deletion_requested_by = NULL, deletion_step = NULL, deletion_waiting = NULL", "deletion_id = gen_random_uuid()", "deletion_requested_by = 'owner:z'"]) await assert.rejects(db.run(`UPDATE workforce.offices SET ${change} WHERE account_id = $1`, [a]), /never taken back/, change);
  });

  test("who stops a company knows when nothing that began before is still at work: a command holds the company until it ends, and one that begins after is told", async () => {
    const a = await account();
    await office(a);
    const entered = async () => (await db.one("SELECT workforce.company_entered($1) AS ok", [a]))?.ok;
    const alone = () => db.tx(async () => (await db.one("SELECT pg_try_advisory_xact_lock(hashtextextended('company:' || $1, 0)) AS ok", [a]))?.ok);
    let end = () => {};
    const over = new Promise<void>((r) => (end = r));
    let began = () => {};
    const inside = new Promise<void>((r) => (began = r));
    const command = db.tx(async () => {
      assert.equal(await entered(), true);
      began();
      await over;
    });
    await inside;
    await db.tx(async () => assert.equal(await entered(), true, "commands never wait for one another"));
    await repo.begin(a, randomUUID(), "owner:x", now, 1);
    assert.equal(await alone(), false, "the one that began before is still at work");
    await db.tx(async () => assert.equal(await entered(), false));
    end();
    await command;
    assert.equal(await alone(), true);
  });
});
