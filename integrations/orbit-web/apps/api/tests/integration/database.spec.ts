// THE DATABASE LAYER against a real PostgreSQL with pgvector: an empty database is brought to the schema, a second start
// changes nothing, a transaction is all or nothing (a nested one rolls back alone), what runs after commit runs only
// after a commit, concurrent writers never share a number, and a database that cannot be reached is an error -- never a
// fallback.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Db, DatabaseUnavailable, jsonParam } from "../../src/infra/db/db.js";
import { MIGRATOR_SCHEMA, migrate, ownedSchemas, schemaState, SchemaError, verifySchema } from "../../src/infra/db/migrate.js";
import { MIGRATIONS, V090 } from "../../src/infra/db/migrations.js";
import { resetSchemas } from "../../src/infra/db/reset.js";
import { createTestDatabase, type TestDatabase } from "../../src/testing/database.js";

const SEARCH_PATH = ["app", "research", "governance", "workforce", "public"];
// The deployment's own records belong to this reserved account (it never signs in).
const SYSTEM_ACCOUNT = "00000000-0000-4000-8000-000000000001";
const open = (url: string): Db => new Db({ url, poolMax: 8, connectTimeoutMs: 5_000, statementTimeoutMs: 30_000, searchPath: SEARCH_PATH });

describe("an empty PostgreSQL database becomes Orbit Web's", () => {
  let t: TestDatabase;
  let db: Db;
  before(async () => {
    t = await createTestDatabase();
    db = open(t.url);
  });
  after(async () => {
    await db.close();
    await t.drop();
  });

  test("the migrations apply to an empty database, pgvector is enabled, and the schema is verified", async () => {
    const state = await migrate(db);
    assert.equal(state.version, MIGRATIONS.at(-1)?.version);
    assert.equal(state.latest, state.version);
    assert.match(state.vector ?? "", /^\d+\.\d+/);
    const tables = await db.query("SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema IN ('app', 'research', 'governance', 'workforce') ORDER BY 1");
    for (const name of ["app.accounts", "app.users", "app.account_sessions", "app.ai_connections", "app.sessions", "app.events", "research.research_chunks", "governance.audit_events", "governance.policy_revisions", "workforce.employees", "workforce.assignments", "workforce.reservations", "workforce.runs", "workforce.events"]) {
      assert.ok(tables.some((r) => r.t === name), name);
    }
    // Gone with 0.8.0: the account per Claude identity, and the one identity the CLI held for the whole deployment.
    for (const name of ["app.account_identities", "app.runtime_identity", "app.settings"]) assert.equal(tables.some((r) => r.t === name), false, name);
    assert.equal((await verifySchema(db)).version, state.version);
  });

  test("every table belongs to an Orbit account: account_id uuid NOT NULL, tied by a foreign key toward app.accounts", async () => {
    // Every schema Orbit Web owns (the migrator's own aside), so a schema a later release adds is held too.
    const schemas = ownedSchemas().filter((x) => x !== MIGRATOR_SCHEMA);
    assert.ok(["enterprise", "security", "automation", "email", "delivery", "intelligence", "objectives", "records", "factory", "today"].every((s) => schemas.includes(s)), schemas.join(", "));
    const tables = await db.query("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema = ANY($1::text[]) ORDER BY 1, 2", [schemas]);
    // The named exceptions: app.accounts (its id IS the OrbitId), orbit.schema_migrations (the migrator's), and
    // security.feed (the deployment's one stream of what its sensors saw, 0.8.1: not an account's).
    const problems: string[] = [];
    for (const { s: schema, t: table } of tables) {
      const name = `${String(schema)}.${String(table)}`;
      if (name === "app.accounts" || name === "security.feed") continue;
      const col = await db.one("SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'account_id'", [String(schema), String(table)]);
      if (col === null) {
        problems.push(`${name} has no account_id`);
        continue;
      }
      if (col.data_type !== "uuid" || col.is_nullable !== "NO") problems.push(`${name}.account_id is ${String(col.data_type)} ${col.is_nullable === "NO" ? "NOT NULL" : "nullable"}`);
      const fks = await db.query(
        `SELECT c.confrelid::regclass::text AS target,
                (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) AS first
         FROM pg_constraint c WHERE c.contype = 'f' AND c.conrelid = $1::regclass`,
        [name],
      );
      if (!fks.some((f) => f.first === "account_id")) problems.push(`${name} has no foreign key that starts with account_id`);
    }
    assert.deepEqual(problems, []);
  });

  test("what a record of automation, the Enterprise API, email, delivery, an employee's experience, objectives, Orbit Today or an employee's autonomy names of its account -- an approval, a department, a template revision, a connection, a destination's revision, a hand-in too -- is tied to it by a key that starts with account_id", async () => {
    // What names no row of Orbit Web's: a sender's own ids, a policy decision (kept in the audit chain), and a mail
    // provider's own ids for a message, a thread or a folder, or a Message-ID; a request's own correlation. And a mailbox
    // sign-in's browser session, which is never followed: the finish matches it to the caller's own session. And who decided
    // something about an occurrence, a person's sign-in or an employee.
    const NAMES_NO_ROW = new Set([
      "autonomy.decisions.by_id",
      "autonomy.occurrences.correlation_id",
      "automation.incoming_events.correlation_id",
      "automation.incoming_events.external_event_id",
      "automation.trigger_executions.decision_id",
      "enterprise.requests.decision_id",
      "email.sign_ins.session_id",
      "email.outbound.decision_id",
      "email.outbound.internet_message_id",
      "email.outbound.original_message_id",
      "email.outbound.provider_message_id",
      "email.outbound.provider_thread_id",
      "email.sync_state.folder_id",
      "email.watched_folders.folder_id",
      "delivery.deliveries.decision_id",
      "delivery.deliveries.message_id",
      "intelligence.experience_history.decision_id",
      "objectives.evaluations.decision_id",
      "objectives.proposals.decision_id",
      "teams.outbound.decision_id",
      "teams.outbound.remote_id",
      "today.sign_ins.session_id",
      "today.sync_runs.correlation_id",
    ]);
    const columns = await db.query(
      `SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS col FROM information_schema.columns c
         JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
        WHERE c.table_schema IN ('automation', 'enterprise', 'email', 'delivery', 'intelligence', 'objectives', 'records', 'factory', 'db_intelligence', 'today', 'pull_reviews', 'teams', 'autonomy') AND c.column_name LIKE '%\\_id' AND c.column_name <> 'account_id'
        ORDER BY 1, 2, 3`,
    );
    assert.ok(columns.length > 10, String(columns.length));
    const loose: string[] = [];
    for (const { s, t, col } of columns) {
      const name = `${String(s)}.${String(t)}.${String(col)}`;
      if (NAMES_NO_ROW.has(name)) continue;
      const keyed = await db.one(
        `SELECT 1 AS k FROM pg_constraint c
          WHERE c.contype = 'f' AND c.conrelid = $1::regclass
            AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) = 'account_id'
            AND EXISTS (SELECT 1 FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k WHERE a.attname = $2)
          LIMIT 1`,
        [`${String(s)}.${String(t)}`, String(col)],
      );
      if (keyed === null) loose.push(name);
    }
    assert.deepEqual(loose, []);
  });

  test("the deployment's own records belong to the reserved system account, which never signs in", async () => {
    const row = await db.one("SELECT kind, status FROM app.accounts WHERE id = $1", [SYSTEM_ACCOUNT]);
    assert.equal(row?.kind, "system");
    const users = await db.one("SELECT count(*) AS n FROM app.users WHERE account_id = $1", [SYSTEM_ACCOUNT]);
    assert.equal(Number(users?.n), 0);
  });

  test("running the migrations again changes nothing", async () => {
    const before = await db.query("SELECT version, checksum, applied_at FROM orbit.schema_migrations ORDER BY version");
    await migrate(db);
    await migrate(db);
    assert.deepEqual(await db.query("SELECT version, checksum, applied_at FROM orbit.schema_migrations ORDER BY version"), before);
  });

  test("a database another build made (an earlier build of 0.9.0) is refused, with the fresh start to run -- and so is one a newer build migrated", async () => {
    const changed = MIGRATIONS.map((m) => ({ ...m, sql: `${m.sql}\n-- edited` }));
    await assert.rejects(migrate(db, changed), (err: unknown) => err instanceof SchemaError && /earlier release or build of Orbit Web \(0\.8\.2 or before/.test(err.message) && /0\.8\.0-rcNN/.test(err.message) && /an earlier build of 0\.9\.0/.test(err.message) && /upgrades a database of Orbit Web 0\.9\.0 and migrates nothing made before it/.test(err.message) && /back up what you need/.test(err.message) && /db\.js reset --confirm=<database name> --with-data/.test(err.message));
    // A later migration an earlier build applied with other text -- one of 0.9.0's before it was released, or one of this
    // release's since: refused the same way, naming the fresh start.
    for (const [version, build] of [[V090, "0\\.9\\.0"], [MIGRATIONS.length, "this release"]] as const) {
      const later = MIGRATIONS.map((m) => (m.version === version ? { ...m, sql: `${m.sql}\n-- edited` } : m));
      await assert.rejects(migrate(db, later), (err: unknown) => err instanceof SchemaError && new RegExp(`its text changed after it was applied \\(an earlier build of ${build} made it\\)`).test(err.message) && /db\.js reset --confirm=<database name> --with-data/.test(err.message));
    }
    await assert.rejects(migrate(db, []), (err: unknown) => err instanceof SchemaError || err instanceof RangeError || err instanceof Error);
  });

  // 0.9.1 UPGRADES 0.9.0's database where it is, adding to it. Its migrations are held here to the byte: one edited after
  // it shipped would turn every database 0.9.0 made away at start.
  test("a database Orbit Web 0.9.0 made is upgraded in place at start: what it holds stays, and it becomes what a fresh install makes", async () => {
    const SUMS = "8d114dd7c879b9f4239942113c54f14cd7b40e8850e0a9e0eba8734b8f8957f2";
    const shipped = MIGRATIONS.filter((m) => m.version <= V090);
    assert.equal(createHash("sha256").update(shipped.map((m) => createHash("sha256").update(m.sql).digest("hex")).join("\n")).digest("hex"), SUMS, "0.9.0's migrations, to the byte");
    const old = await createTestDatabase();
    const at = open(old.url);
    try {
      assert.equal((await migrate(at, shipped)).version, V090);
      const account = randomUUID();
      await at.query("INSERT INTO app.accounts (id, kind, display_name, company_name, contact_email, timezone, locale, status, created_at, updated_at) VALUES ($1, 'customer', 'Kept', 'Kept Ltd', NULL, 'UTC', 'en', 'active', now(), now())", [account]);
      await at.query("INSERT INTO workforce.offices (id, account_id, name, defaults, created_by, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Kept Ltd', '{}', 'owner:x', now(), now())", [account]);
      const department = randomUUID();
      const people = ["CEO", "Manager", "Employee"].map((name) => ({ name, id: randomUUID() }));
      await at.query("INSERT INTO workforce.departments (id, account_id, name, position, created_at, updated_at) VALUES ($1, $2, 'Engineering', 0, now(), now())", [department, account]);
      for (const e of people) await at.query("INSERT INTO workforce.employees (id, account_id, name, kind, department_id, employment, profile_revision, resource_revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'permanent', $4, 'active', 1, 1, 'owner:x', now(), now())", [e.id, account, e.name, e.name === "CEO" ? null : department]);
      for (const [role, e] of [["ceo", people[0]], ["manager", people[1]]] as const) await at.query("INSERT INTO workforce.appointments (id, account_id, role, department_id, employee_id, state, slot_revision, appointed_by, appointed_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'active', 1, 'owner:x', now(), now())", [account, role, role === "ceo" ? null : department, e?.id ?? null]);
      const held = () => at.query("SELECT e.*, a.role, a.state AS appointed FROM workforce.employees e LEFT JOIN workforce.appointments a ON a.account_id = e.account_id AND a.employee_id = e.id WHERE e.account_id = $1 ORDER BY e.name", [account]);
      const before = await held();
      const applied = await at.query("SELECT * FROM orbit.schema_migrations ORDER BY version");
      assert.equal((await migrate(at)).version, MIGRATIONS.length);
      await verifySchema(at);
      assert.deepEqual((await at.query("SELECT * FROM orbit.schema_migrations ORDER BY version")).slice(0, V090), applied, "what was applied stays as it was recorded");
      assert.deepEqual(await at.one("SELECT a.display_name, o.name, o.deletion_id FROM app.accounts a JOIN workforce.offices o ON o.account_id = a.id WHERE a.id = $1", [account]), { display_name: "Kept", name: "Kept Ltd", deletion_id: null });
      // Whoever worked there works there as before, and nobody begins anything by themselves: there is no profile, no
      // responsibility and no yes to one.
      assert.deepEqual(await held(), before);
      assert.equal(before.length, 3);
      for (const t of ["profiles", "responsibilities", "authorizations", "occurrences"]) assert.equal(Number((await at.one(`SELECT count(*) AS n FROM autonomy.${t}`))?.n), 0, t);
      // The same database, whichever way it was come by: every column, constraint, index, trigger and function.
      const shape = async (d: Db) => ({
        columns: await d.query("SELECT table_schema AS s, table_name AS t, column_name AS c, data_type AS k, is_nullable AS n, column_default AS d FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2, 3"),
        constraints: await d.query("SELECT conrelid::regclass::text AS t, conname AS c, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace::regnamespace::text NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2"),
        indexes: await d.query("SELECT schemaname AS s, indexname AS i, indexdef AS d FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2"),
        triggers: await d.query("SELECT tgrelid::regclass::text AS t, tgname AS n, pg_get_triggerdef(oid) AS d FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2"),
        functions: await d.query("SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS b FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.objid = p.oid AND x.deptype = 'e') ORDER BY 1"),
      });
      assert.deepEqual(await shape(at), await shape(db));
    } finally {
      await at.close();
      await old.drop();
    }
  });

  // NOTHING MADE BEFORE 0.9.0 IS UPGRADED. The database below is 0.8.2's own: made by running the migrations 0.8.2 shipped, whose
  // initial one is this build's without its first line. Their checksums, as 0.8.2 recorded them, are held here: a change to
  // a table it shipped is a migration of its own, or a database it made would not be known for what it is.
  test("a database Orbit Web 0.8.2 made is refused at start and left exactly as it is", async () => {
    const V082 = "b9a8b51cd37f97abc5877ff448efbfbf875bfeb929832fdf98b5e86dfdd7c26e";
    const shipped = MIGRATIONS.filter((m) => m.version <= 22).map((m) => (m.version === 1 ? { ...m, sql: m.sql.replace(/^-- Orbit Web 0\.9\.0 starts from an empty database[^\n]*\n/m, "") } : m));
    const sums = shipped.map((m) => createHash("sha256").update(m.sql).digest("hex"));
    assert.equal(createHash("sha256").update(sums.join("\n")).digest("hex"), V082, "0.8.2's migrations, to the byte");
    const old = await createTestDatabase();
    const at = open(old.url);
    try {
      assert.equal((await migrate(at, shipped)).version, 22);
      await at.query("INSERT INTO app.accounts (id, kind, display_name, company_name, contact_email, timezone, locale, status, created_at, updated_at) VALUES (gen_random_uuid(), 'customer', 'Kept', '', NULL, 'UTC', 'en', 'active', now(), now())");
      const pictured = async () => ({
        tables: await at.query("SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"),
        columns: Number((await at.one("SELECT count(*) AS n FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema')"))?.n),
        accounts: await at.query("SELECT * FROM app.accounts ORDER BY id"),
        applied: await at.query("SELECT * FROM orbit.schema_migrations ORDER BY version"),
      });
      const before = await pictured();
      await assert.rejects(migrate(at), (err: unknown) => err instanceof SchemaError && /0\.8\.2 or before/.test(err.message) && /back up what you need/.test(err.message));
      await assert.rejects(verifySchema(at), SchemaError);
      assert.deepEqual(await pictured(), before, "nothing was added, changed or removed");
      assert.equal((await at.one("SELECT to_regclass('today.items') AS t"))?.t, null);
    } finally {
      await at.close();
      await old.drop();
    }
  });

  // What tells a database of an earlier build of 0.9.0 is that line alone: it names how many migrations 0.9.0 shipped.
  test("the line that refuses a database of an earlier build of 0.9.0 names as many migrations as 0.9.0 shipped", () => {
    assert.match(MIGRATIONS[0]?.sql.trimStart() ?? "", new RegExp(`^-- Orbit Web 0\\.9\\.0 starts from an empty database: [^\\n]*\\(before it had ${V090} migrations\\)`));
  });

  test("a record's files keep their bytes: the blob a record names cannot be deleted, and a record is never deleted or rewritten", async () => {
    const rule = await db.one(
      `SELECT c.confdeltype AS del FROM pg_constraint c WHERE c.conrelid = 'records.files'::regclass AND c.conname = 'record_file_blob'`,
    );
    assert.equal(rule?.del, "r", "ON DELETE RESTRICT");
    const triggers = await db.query("SELECT tgname FROM pg_trigger WHERE tgrelid = 'records.documents'::regclass AND NOT tgisinternal ORDER BY 1");
    assert.deepEqual(triggers.map((r) => String(r.tgname)), ["document_fixed", "document_kept", "documents_account_fixed"]);
  });

  test("pgvector answers: the vector type and cosine distance", async () => {
    const row = await db.one("SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector AS orthogonal, '[1,2,3]'::vector <=> '[2,4,6]'::vector AS same");
    assert.equal(row?.orthogonal, 1);
    assert.ok(Math.abs(Number(row?.same)) < 1e-9);
  });

  test("a transaction is all or nothing, and a nested one rolls back alone", async () => {
    await db.exec("CREATE TABLE app.tx_probe (k text PRIMARY KEY)");
    await assert.rejects(
      db.tx(async () => {
        await db.query("INSERT INTO tx_probe (k) VALUES ('a')");
        throw new Error("stop");
      }),
      /stop/,
    );
    assert.equal((await db.query("SELECT k FROM tx_probe")).length, 0, "the whole transaction was rolled back");
    await db.tx(async () => {
      await db.query("INSERT INTO tx_probe (k) VALUES ('outer')");
      await assert.rejects(
        db.tx(async () => {
          await db.query("INSERT INTO tx_probe (k) VALUES ('inner')");
          await db.query("INSERT INTO tx_probe (k) VALUES ('inner')");
        }),
      );
      await db.query("INSERT INTO tx_probe (k) VALUES ('after')");
    });
    assert.deepEqual((await db.query("SELECT k FROM tx_probe ORDER BY k")).map((r) => r.k), ["after", "outer"]);
  });

  test("what runs after commit runs only after the commit, and never for work rolled back", async () => {
    const said: string[] = [];
    await db.tx(async () => {
      db.afterCommit(() => said.push("committed"));
      await db.tx(async () => db.afterCommit(() => said.push("inner committed")));
      await assert.rejects(
        db.tx(async () => {
          db.afterCommit(() => said.push("never"));
          throw new Error("inner fails");
        }),
      );
      assert.deepEqual(said, [], "nothing is said before the commit");
    });
    assert.deepEqual(said, ["committed", "inner committed"]);
    await assert.rejects(db.tx(async () => (db.afterCommit(() => said.push("rolled back")), Promise.reject(new Error("no")))));
    assert.equal(said.includes("rolled back"), false);
    // A callback that throws after the commit changes nothing that was committed.
    await db.tx(async () => {
      await db.query("INSERT INTO tx_probe (k) VALUES ('kept')");
      db.afterCommit(() => {
        throw new Error("a subscriber failed");
      });
    });
    assert.equal((await db.query("SELECT k FROM tx_probe WHERE k = 'kept'")).length, 1);
  });

  test("what is kept whatever becomes of a transaction runs once the outermost one ends -- committed or rolled back -- outside it", async () => {
    await db.exec("CREATE TABLE app.end_probe (k text NOT NULL)");
    const said: string[] = [];
    await assert.rejects(
      db.tx(async () => {
        await db
          .tx(async () => {
            await db.afterEnd(async () => {
              said.push(db.inTransaction() ? "in a transaction of its own" : "bare");
              await db.query("INSERT INTO end_probe (k) VALUES ('kept after a rollback')");
            });
            throw new Error("the inner work is refused");
          })
          .catch(() => undefined);
        assert.deepEqual(said, [], "nothing before the outermost transaction ends");
        throw new Error("and the outer work with it");
      }),
      /outer work/,
    );
    assert.deepEqual(said, ["in a transaction of its own"], "it ran once, in a transaction of its own (what it wrote outlived the rollback)");
    await db.tx(async () => {
      await db.afterEnd(async () => void said.push("after a commit"));
    });
    // Outside a transaction it runs at once.
    await db.afterEnd(async () => void said.push("at once"));
    assert.deepEqual(said, ["in a transaction of its own", "after a commit", "at once"]);
    assert.deepEqual((await db.query("SELECT k FROM end_probe")).map((r) => r.k), ["kept after a rollback"]);
  });

  test("concurrent transactions each hold their own client: no statement goes to another's", async () => {
    await db.exec("CREATE TABLE app.counter_probe (id text PRIMARY KEY, n bigint NOT NULL)");
    await db.query("INSERT INTO counter_probe (id, n) VALUES ('c', 0)");
    const taken = await Promise.all(
      Array.from({ length: 40 }, () =>
        db.tx(async () => {
          const row = await db.one("UPDATE counter_probe SET n = n + 1 WHERE id = 'c' RETURNING n");
          await new Promise((r) => setTimeout(r, Math.random() * 5));
          return Number(row?.n);
        }),
      ),
    );
    assert.deepEqual([...taken].sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i + 1), "every number handed out once");
  });

  test("a snapshot read sees one state of the database, whatever commits while it reads, and writes nothing", async () => {
    await db.exec("CREATE TABLE app.snapshot_probe (k text PRIMARY KEY)");
    const other = open(t.url);
    try {
      const seen = await db.snapshot(async () => {
        const before = Number((await db.one("SELECT count(*) AS n FROM app.snapshot_probe"))?.n);
        await other.query("INSERT INTO app.snapshot_probe (k) VALUES ('committed meanwhile')");
        const after = Number((await db.one("SELECT count(*) AS n FROM app.snapshot_probe"))?.n);
        return { before, after };
      });
      assert.deepEqual(seen, { before: 0, after: 0 });
      assert.equal(Number((await db.one("SELECT count(*) AS n FROM app.snapshot_probe"))?.n), 1);
      await assert.rejects(db.snapshot(() => db.query("INSERT INTO app.snapshot_probe (k) VALUES ('x')")), /read-only/);
    } finally {
      await other.close();
    }
  });

  test("a NUL character in a value is stored as U+FFFD, never refused", async () => {
    await db.exec("CREATE TABLE app.nul_probe (t text, j jsonb)");
    await db.query("INSERT INTO nul_probe (t, j) VALUES ($1, $2::jsonb)", ["a\u0000b", jsonParam({ s: "c\u0000d" })]);
    const row = await db.one("SELECT t, j FROM nul_probe");
    assert.equal(row?.t, "a�b");
    assert.deepEqual(row?.j, { s: "c�d" });
  });

  test("half of a surrogate pair in a JSON value (what an outside system may send) is stored as U+FFFD, never refused", async () => {
    await db.exec("CREATE TABLE app.surrogate_probe (j jsonb)");
    const sent = JSON.parse(String.raw`{"high":"a\ud800b","low":"\udc00c","pair":"😀","list":["\ud800"]}`) as unknown;
    await db.query("INSERT INTO surrogate_probe (j) VALUES ($1::jsonb)", [jsonParam(sent)]);
    const row = await db.one("SELECT j FROM surrogate_probe");
    assert.deepEqual(row?.j, { high: "a�b", low: "�c", pair: "😀", list: ["�"] });
  });

  test("times come back as ISO strings and bigints as numbers", async () => {
    const at = "2026-11-21T03:35:00.288Z";
    const row = await db.one("SELECT $1::timestamptz AS at, 9007199254740::bigint AS big", [at]);
    assert.equal(row?.at, at);
    assert.equal(row?.big, 9007199254740);
  });
});

describe("a database that cannot be used is said, never replaced", () => {
  test("a server that does not answer is DatabaseUnavailable", async () => {
    const db = new Db({ url: "postgres://nobody:nothing@127.0.0.1:9/none", poolMax: 1, connectTimeoutMs: 1_000, statementTimeoutMs: 1_000, searchPath: SEARCH_PATH });
    await assert.rejects(db.query("SELECT 1"), (err: unknown) => err instanceof DatabaseUnavailable);
    await assert.rejects(db.tx(async () => undefined), (err: unknown) => err instanceof DatabaseUnavailable);
    await db.close();
  });

  test("an empty database that was never migrated is refused by the schema check", async () => {
    const t = await createTestDatabase();
    const db = open(t.url);
    try {
      assert.equal((await schemaState(db)).version, 0);
      await assert.rejects(verifySchema(db), SchemaError);
    } finally {
      await db.close();
      await t.drop();
    }
  });
});

describe("a fresh start: 0.8.0 is the initial schema, and a database is reset only when it is named", () => {
  test("reset refuses unless --confirm names this very database; named, every Orbit Web table goes and the schema is made again", async () => {
    const t = await createTestDatabase();
    const db = open(t.url);
    try {
      await migrate(db);
      await db.query("INSERT INTO app.accounts (id, kind, display_name, company_name, contact_email, timezone, locale, status, created_at, updated_at) VALUES (gen_random_uuid(), 'customer', 'Probe', '', NULL, 'UTC', 'en', 'active', now(), now())");
      await assert.rejects(resetSchemas(db, null), (err: unknown) => err instanceof SchemaError && err.message.includes(`--confirm=${t.name}`));
      await assert.rejects(resetSchemas(db, "another-database"), SchemaError);
      assert.equal(Number((await db.one("SELECT count(*) AS n FROM app.accounts WHERE kind = 'customer'"))?.n), 1, "a refusal changes nothing");
      assert.deepEqual(await resetSchemas(db, t.name), { database: t.name });
      assert.equal((await schemaState(db)).version, 0);
      const s = await migrate(db);
      assert.equal(s.version, MIGRATIONS.at(-1)?.version);
      assert.equal(Number((await db.one("SELECT count(*) AS n FROM app.accounts WHERE kind = 'customer'"))?.n), 0, "nothing of before is left");
      assert.equal((await db.one("SELECT kind FROM app.accounts WHERE id = $1", [SYSTEM_ACCOUNT]))?.kind, "system");
    } finally {
      await db.close();
      await t.drop();
    }
  });
});
