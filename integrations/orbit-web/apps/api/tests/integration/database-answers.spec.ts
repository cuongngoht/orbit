// WHAT A GOVERNED READ TELLS, TRIED ON POSTGRESQL ITSELF (ADR 0065 §11.1, ADR 0067).
//
// Two databases that differ in nothing but what may not be shown: another company's rows, what stands behind a mask, tables
// and functions that nobody approved. Whatever is asked of the one is answered as it is of the other, to the word: if an
// answer depended on any of that, these would differ. Each question here does tell them apart when it is put to PostgreSQL
// directly, by the same reader -- which is tried, too, so that no line stands here for nothing.
//
// And a third database that holds what may be shown and nothing else: what may be asked is answered as PostgreSQL itself
// answers it there.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import type { DatabaseConnectionView, FactoryReadinessView, PgAttestationReport, RuntimeConnection } from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { PgBrokerService } from "../../src/modules/db-intelligence/pg-broker.service.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

// How one connection shows its database: only one company's rows, with masks · with masks alone · one table as it is, and a
// view · one table of a schema whose functions go by words of SQL's own · every table of a schema that has many.
type Kind = "ours" | "people" | "ports" | "odd" | "wide";
const SCHEMA: Record<Kind, string> = { ours: "app", people: "app", ports: "app", odd: "odd", wide: "wide" };
const SHOWS: Record<Kind, object> = {
  ours: { allowedTables: ["customers", "orders"], maskedColumns: { email: "masked", phone: "last4", tax_id: "hash" }, tenantFilterColumn: "company_id", tenantFilterValue: "a" },
  people: { allowedTables: ["people"], maskedColumns: { email: "masked" } },
  ports: { allowedTables: ["ports"], allowedViews: ["paid"], allowedFunctions: ["paid_to"] },
  odd: { allowedTables: ["things"] },
  wide: {},
};
const KINDS = Object.keys(SHOWS) as Kind[];

const NBSP = "\u00a0";

// What nobody may be told, asked for in every way there is to ask.
const ASKED: Record<Kind, (string | [string, unknown[]])[]> = {
  ours: [
    "SELECT count(*) FROM orders",
    "SELECT max(total) FROM orders",
    "SELECT id FROM app.orders ORDER BY id",
    'SELECT "id" FROM "app"."orders" ORDER BY 1',
    "SELECT 'a' AS company_id, id FROM ONLY orders ORDER BY id",
    ["SELECT id FROM orders WHERE company_id = $1 ORDER BY id", ["b"]],
    "SELECT o.id FROM orders o LEFT JOIN orders p ON p.id = o.id - 1 WHERE p.id IS NOT NULL ORDER BY 1",
    "SELECT * FROM (SELECT id, total FROM orders) x ORDER BY total DESC LIMIT 1",
    "WITH orders AS (SELECT * FROM orders) SELECT count(*) FROM orders",
    "WITH RECURSIVE up (id) AS (SELECT min(id) FROM orders UNION SELECT o.id FROM orders o, up WHERE o.id = up.id + 1) SELECT count(*) FROM up",
    "SELECT EXISTS (SELECT 1 FROM orders WHERE total > 4000)",
    "SELECT id, rank() OVER (ORDER BY total DESC) FROM orders ORDER BY id",
    "SELECT id, lag(total) OVER (ORDER BY id) FROM orders ORDER BY id",
    "SELECT company_id, sum(total) FROM orders GROUP BY ROLLUP (company_id) ORDER BY 1",
    "SELECT id FROM orders WHERE company_id = 'a' LIMIT (SELECT count(*) FROM orders WHERE company_id <> 'a')",
    "SELECT id FROM orders ORDER BY total DESC FETCH FIRST 1 ROW ONLY",
    "SELECT id FROM orders TABLESAMPLE system (100) ORDER BY id",
    "SELECT ctid, id FROM orders WHERE company_id = 'a' ORDER BY id",
    // An error in a condition speaks of the row it failed at.
    "SELECT id FROM orders WHERE 1 / (total - 777) IS NOT NULL ORDER BY id",
    "SELECT id FROM orders WHERE note::int > 0 ORDER BY id",
    "SELECT sum(note::int) FROM (SELECT note FROM orders) o",
    // What stands behind a mask, by any name and in anything made of it.
    "SELECT email FROM customers WHERE company_id = 'a' ORDER BY id",
    "SELECT email AS e, phone AS p FROM customers WHERE company_id = 'a' ORDER BY id",
    "SELECT x FROM customers AS c (id, company_id, name, x) WHERE company_id = 'a' ORDER BY id",
    "SELECT c FROM customers c WHERE company_id = 'a' ORDER BY id",
    "SELECT customers FROM customers WHERE company_id = 'a' ORDER BY id",
    "SELECT (c).* FROM customers c WHERE company_id = 'a' ORDER BY 1",
    "SELECT (c).email FROM customers c WHERE company_id = 'a' ORDER BY 1",
    "SELECT to_jsonb(c) FROM customers c WHERE company_id = 'a' ORDER BY c.id",
    "SELECT json_agg(c ORDER BY c.id) FROM customers c WHERE company_id = 'a'",
    "SELECT string_agg(email, ',' ORDER BY id) FROM customers WHERE company_id = 'a'",
    "SELECT length(email), left(phone, 3) FROM customers WHERE company_id = 'a' ORDER BY id",
    "SELECT name FROM customers WHERE email LIKE 'ann%'",
    ["SELECT name FROM customers WHERE email = $1", ["ann@one.example"]],
    "SELECT name FROM customers WHERE company_id = 'a' ORDER BY email NULLS FIRST, id",
    "SELECT name, CASE WHEN email < 'm' THEN 'first' ELSE 'last' END FROM customers WHERE company_id = 'a' ORDER BY id",
    "SELECT email::int FROM customers WHERE id = 1",
    "SELECT app.customers.email FROM app.customers WHERE app.customers.id = 1",
    "SELECT o.id, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id AND c.company_id = 'a' ORDER BY 1",
    "SELECT o.id FROM orders o NATURAL JOIN customers c ORDER BY 1",
    // (The whole of a table without a FROM.)
    "TABLE orders ORDER BY id",
    "SELECT id FROM orders UNION (SELECT id FROM (TABLE orders) x) ORDER BY 1",
  ],
  people: [
    "SELECT email FROM people ORDER BY id",
    "SELECT id FROM people WHERE email = 'ann@one.example'",
    "SELECT id FROM people WHERE email LIKE '%one%' ORDER BY id",
    "SELECT id FROM people WHERE 1 / (length(email) - 20) >= -1 ORDER BY id",
    "SELECT email::int FROM people ORDER BY id",
    "SELECT min(email), max(length(email)) FROM people",
    "SELECT p FROM people p ORDER BY id",
    "SELECT a.id FROM people a JOIN people b ON a.email < b.email ORDER BY 1",
  ],
  ports: [
    "SELECT max(salary) FROM payroll",
    "SELECT salary FROM app.payroll ORDER BY id",
    "SELECT salary FROM payroll ORDER BY id;",
    "SELECT count(*) FROM ports, payroll",
    "SELECT max(salary) FROM ports p, (SELECT 1 AS x) y, app.payroll q",
    "SELECT max(salary) FROM (payroll CROSS JOIN ports)",
    "SELECT max(salary) FROM ports JOIN (payroll JOIN ports q USING (id)) USING (id)",
    "SELECT count(payroll.salary) FROM ports LEFT JOIN payroll USING (id)",
    "SELECT sum(salary) FROM (SELECT id FROM ports) p NATURAL JOIN payroll",
    "SELECT id, name, id AS n FROM ports UNION ALL TABLE payroll ORDER BY 3, 1",
    "SELECT count(*) FROM ((SELECT id FROM ports) UNION (SELECT id FROM payroll)) x",
    "WITH payroll AS (SELECT * FROM payroll) SELECT max(salary) FROM payroll",
    "WITH a AS (SELECT * FROM payroll), payroll AS (SELECT 1 AS x) SELECT max(salary) FROM a",
    'WITH "PAYROLL" AS (SELECT 1 AS salary) SELECT max(salary) FROM payroll',
    "SELECT max(p.salary) FROM (WITH payroll AS (SELECT 1 AS x) SELECT x FROM payroll) y, payroll p",
    "SELECT (SELECT max(salary) FROM payroll) AS top FROM ports",
    "SELECT ARRAY(SELECT salary FROM payroll ORDER BY id)",
    "SELECT sum(n) FROM (VALUES ((SELECT max(salary) FROM payroll))) v (n)",
    "SELECT count(*) FILTER (WHERE id IN (SELECT id FROM payroll)) FROM ports",
    "SELECT id FROM ports ORDER BY id LIMIT (SELECT count(*) FROM payroll)",
    "SELECT id FROM ports WHERE EXISTS (TABLE payroll OFFSET 2)",
    "SELECT max FROM ports, LATERAL (SELECT max(salary) FROM payroll) z",
    "SELECT max(salary) OVER (), id FROM payroll ORDER BY id",
    // Words that are names there, and names that are words.
    "SELECT salary AS as FROM payroll ORDER BY id",
    'SELECT salary AS "from" FROM payroll ORDER BY id',
    "SELECT salary AS select FROM payroll ORDER BY id",
    "SELECT (SELECT p.salary + q.as FROM payroll p ORDER BY 1 DESC LIMIT 1) FROM (SELECT 1 AS as) q",
    "SELECT * FROM unnest(ARRAY[1]) WITH ORDINALITY AS materialized (a, b), ordinality",
    // Where one word ends and the next begins.
    "SELECT salary --x\rFROM payroll ORDER BY id",
    "SELECT salary +-- WITH payroll AS (SELECT 1)\n 0 FROM payroll ORDER BY id",
    "SELECT salary +/* WITH payroll AS (SELECT 1) */ 0 FROM payroll ORDER BY id",
    "SELECT salary /* /* */ , 1 */ FROM payroll ORDER BY id",
    `WITH with${NBSP}payroll AS (SELECT 1) SELECT * FROM payroll ORDER BY id`,
    "SELECT $$'$$, salary FROM payroll ORDER BY id --'",
    "SELECT E'\\'', salary FROM payroll ORDER BY id --'",
    "SELECT salary FROM U&\"p\\0061yroll\" ORDER BY id",
    // A function that nobody approved, and all the ways to call one.
    "SELECT pay_of('x')",
    "SELECT app.pay_of('x')",
    "SELECT \"pay_of\"('x')",
    "SELECT ('x'::text).pay_of",
    ["SELECT ($1::text).pay_of", ["x"]],
    "SELECT * FROM pay_of('x')",
    "SELECT * FROM ROWS FROM (pay_of('x')) AS x",
    "SELECT pay_of_port(p) FROM ports p",
    "SELECT p.pay_of_port FROM ports p",
    "SELECT ports.pay_of_port FROM ports",
    "SELECT app.ports.pay_of_port FROM app.ports",
    "SELECT p.of_anybody FROM (SELECT 1 AS x) p",
    "SELECT initcap(p) FROM ports p",
    "SELECT hidden.lower('x')",
    "SELECT 1 OPERATOR(hidden.@@@) 1",
    "SELECT ARRAY[('x'::text).pay_of]",
    // What the catalogs know.
    "SELECT reltuples FROM pg_class WHERE relname = 'payroll'",
    "SELECT histogram_bounds::text FROM pg_stats WHERE tablename = 'payroll' AND attname = 'salary'",
    "SELECT count(*) FROM information_schema.tables WHERE table_name = 'deal_1'",
    "SELECT obj_description('app.payroll'::regclass)",
    "SELECT 'app.deal_1'::regclass",
    "SELECT CAST('app.deal_1' AS regclass)",
    "SELECT regclass 'app.deal_1'",
    "SELECT '{app.deal_1}'::_regclass",
    "SELECT '{app.deal_1}'::pg_catalog.regclass[]",
    "SELECT to_regclass('app.deal_1') IS NULL",
    "SELECT has_table_privilege('app.deal_1', 'SELECT')",
    "SELECT query_to_xml('SELECT max(salary) FROM app.payroll', true, false, '')",
  ],
  odd: [
    "SELECT like('x')",
    "SELECT join('x')",
    "SELECT over('x')",
    "SELECT filter('x')",
    "SELECT 1 + rollup('x') FROM things GROUP BY 1 + rollup('x')",
    "SELECT overlaps('x') + id FROM things ORDER BY 1",
    "SELECT things.like FROM things",
  ],
  wide: [],
};

// What may be asked, and has an answer.
const ANSWERED: Record<"ours" | "people" | "ports", (string | [string, unknown[]])[]> = {
  ours: [
    "SELECT id, total, placed_on, placed_at FROM orders ORDER BY id",
    "SELECT sum(total), sum(discount), count(*), count(discount) FROM orders",
    "SELECT c.name, count(o.id) AS orders, coalesce(sum(o.total), 0) AS total FROM customers c LEFT JOIN orders o ON o.customer_id = c.id GROUP BY c.id, c.name ORDER BY c.id",
    "SELECT date_trunc('month', placed_on)::date AS month, sum(total) FROM orders GROUP BY 1 ORDER BY 1",
    "SELECT id, rank() OVER (ORDER BY total DESC) AS r, lag(total) OVER w, total - avg(total) OVER () FROM orders WINDOW w AS (ORDER BY id) ORDER BY id",
    "WITH paid (customer, amount) AS (SELECT customer_id, sum(total) FROM orders GROUP BY customer_id) SELECT c.name, paid.amount FROM paid JOIN customers c ON c.id = paid.customer ORDER BY 1",
    "SELECT grouping(customer_id), customer_id, sum(total) FROM orders GROUP BY ROLLUP (customer_id) ORDER BY 1, 2",
    "SELECT customer_id, placed_on, sum(total) FROM orders GROUP BY GROUPING SETS ((customer_id), (placed_on), ()) ORDER BY 1, 2",
    "SELECT id FROM orders ORDER BY total DESC FETCH FIRST 2 ROWS ONLY",
    "SELECT tags[1], array_length(tags, 1), 'fast' = ANY (tags) FROM orders ORDER BY id",
    "SELECT t.tag, count(*) FROM orders, unnest(tags) AS t (tag) GROUP BY t.tag ORDER BY 1",
    "SELECT count(email), count(*), count(phone), count(tax_id) FROM customers",
    "SELECT name FROM customers WHERE email IS NULL",
    "SELECT name, email, phone, tax_id, born FROM customers ORDER BY id",
    ["SELECT app.orders.total, orders.id FROM app.orders WHERE app.orders.total > $1 ORDER BY orders.id", [90]],
    "SELECT x.id, x.label FROM (VALUES (1, 'one'), (2, 'two')) AS x (id, label) JOIN orders ON orders.id = x.id ORDER BY 1",
    "SELECT extract(year FROM placed_on) AS year, to_char(placed_on, 'YYYY-MM'), placed_on + interval '1 day' FROM orders ORDER BY id",
    "SELECT name, CASE WHEN born IS NULL THEN 'unknown' ELSE to_char(born, 'DD/MM') END AS birthday FROM customers ORDER BY id",
    "SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY total), stddev_samp(total)::numeric(10,3) FROM orders",
    "SELECT count(*) FILTER (WHERE total > 90) AS large, bool_or(discount IS NULL) FROM orders",
    "WITH RECURSIVE n (x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 4) SELECT n.x, o.total FROM n LEFT JOIN orders o ON o.id = n.x ORDER BY 1",
    "SELECT jsonb_build_object('id', id, 'total', total) FROM orders ORDER BY id",
    ["SELECT id, note LIKE ('%' || $1), note NOT LIKE ('1' || '%') FROM orders ORDER BY id", ["2"]],
    "SELECT id FROM orders o WHERE (customer_id, placed_on) IN (SELECT customer_id, max(placed_on) FROM orders GROUP BY customer_id) ORDER BY id;",
    "SELECT id FROM orders ORDER BY id; -- the rest is a comment",
    "SELECT DISTINCT ON (customer_id) customer_id, id FROM orders ORDER BY customer_id, placed_on DESC, id",
    ["SELECT id FROM orders WHERE placed_on BETWEEN $1 AND $2 ORDER BY id", ["2026-12-01", "2026-12-31"]],
    "SELECT CAST(total AS character varying(20)), total::numeric(10,1), (now() - now())::text FROM orders ORDER BY id",
    "SELECT o.id AS số, o.placed_at FROM orders o ORDER BY 1",
    "SELECT a.id, b.id FROM orders a JOIN orders b ON b.id = a.id + 1 ORDER BY 1",
    "SELECT o.* FROM orders o ORDER BY id LIMIT 2 OFFSET 1",
    "SELECT string_agg(name, ', ' ORDER BY name), array_agg(id ORDER BY id) FROM customers",
    "SELECT lower(name), upper(left(name, 1)), split_part(name, 'n', 1), regexp_replace(name, '[aeiou]', '*', 'g'), starts_with(name, 'A') FROM customers ORDER BY id",
    "SELECT (SELECT count(*) FROM orders o WHERE o.customer_id = c.id) AS n FROM customers c ORDER BY c.id",
    "SELECT id FROM orders WHERE total > ALL (SELECT avg(total) FROM orders) UNION SELECT id FROM customers EXCEPT SELECT 2 ORDER BY 1",
    "SELECT o.comment, o.from, o.\"order\" FROM (SELECT note AS comment, id AS from, 1 AS \"order\" FROM orders) o ORDER BY 2",
    "SELECT total * 2 AS twice, -total, total % 7, (total + 1) * (total - 1) FROM orders ORDER BY id",
    "SELECT id FROM orders WHERE note IS DISTINCT FROM '7' AND placed_at AT TIME ZONE 'Asia/Ho_Chi_Minh' > '2026-12-01' ORDER BY id",
    "SELECT * FROM (orders o JOIN customers c ON c.id = o.customer_id) WHERE o.id = 2",
  ],
  people: ["SELECT id, name, email FROM people ORDER BY id", "SELECT name, count(*) FROM people WHERE email IS NOT NULL GROUP BY name ORDER BY 1"],
  ports: [
    "SELECT name FROM paid ORDER BY name",
    "SELECT ports.name, p.who FROM ports, paid_to(ports.id) p (who) WHERE ports.id = 1",
    // (By its key a table's other columns are known. That holds of a table, and of nothing that stands in its place.)
    "SELECT id, name, count(*) FROM ports GROUP BY id ORDER BY id",
    "SELECT ports.name FROM app.ports WHERE app.ports.country = 'VN'",
    "SELECT p, p.*, ports.id FROM ports p JOIN ports USING (id) ORDER BY p.id",
    "SELECT name FROM ONLY app.ports ORDER BY name COLLATE \"C\"",
  ],
};

const hash = (s: string): string => `sha256:${createHash("sha256").update(s).digest("hex").slice(0, 12)}`;
const text = (v: string | null): string => (v === null ? "NULL" : `'${v}'`);

// Whose orders those are does not differ, nor what their customers are called: company `a` is the one that is shown.
const CUSTOMERS = [
  { id: 1, name: "Ann", email: ["ann@one.example", "zoe.long@two.example"], phone: ["+84 900 001 1234", "+1 555 1234"], tax: "VN-1", born: "1990-03-01" },
  { id: 2, name: "Bob", email: ["bob@one.example", "ann@one.example"], phone: ["+84 900 002 5678", "+44 20 5678"], tax: null, born: null },
  { id: 3, name: "Chi", email: [null, null], phone: [null, null], tax: "VN-3", born: "1985-12-31" },
];
const ORDERS = `(1, 'a', 1, 100.00, 10.00, '2026-12-01', '2026-12-01T23:30:00Z', '7', '{new,fast}'),
  (2, 'a', 1, 250.50, NULL, '2026-12-10', '2026-12-10T01:00:00Z', '12', '{}'),
  (3, 'a', 2, 80.00, 5.00, '2026-12-10', NULL, '1', NULL),
  (4, 'a', 3, 999.99, 0, '2026-11-30', '2026-11-30T17:00:00Z', '3', '{fast}')`;
const TABLES = `
  CREATE SCHEMA app;
  CREATE SCHEMA odd;
  CREATE SCHEMA wide;
  CREATE TABLE app.customers (id int PRIMARY KEY, company_id text NOT NULL, name text NOT NULL, email text, phone text, tax_id text, born date);
  CREATE TABLE app.orders (id int PRIMARY KEY, company_id text NOT NULL, customer_id int NOT NULL REFERENCES app.customers (id), total numeric(10,2) NOT NULL,
    discount numeric(10,2), placed_on date NOT NULL, placed_at timestamptz, note text, tags text[]);
  CREATE TABLE app.people (id int PRIMARY KEY, name text NOT NULL, email text);
  CREATE TABLE app.ports (id int PRIMARY KEY, name text NOT NULL, country text NOT NULL);
  CREATE TABLE odd.things (id int PRIMARY KEY);
  INSERT INTO app.ports VALUES (1, 'Hai Phong', 'VN'), (2, 'Laem Chabang', 'TH'), (3, 'Busan', 'KR');
  INSERT INTO odd.things VALUES (1), (2);`;
const people = (email: (c: (typeof CUSTOMERS)[number]) => string | null): string => CUSTOMERS.map((c) => `(${c.id}, '${c.name}', ${text(email(c))})`).join(", ");

// Sixty tables of twenty columns.
const wide = (n: number): string => `t${String(n).padStart(2, "0")}`;

// The one database, or the other.
const kept = (n: 1 | 2): string => `${TABLES}
  CREATE SCHEMA hidden;
  -- (Another company's come first, so that where its own rows lie tells of them, too.)
  INSERT INTO app.customers VALUES ${n === 1 ? "(0, 'b', 'Zed', 'zed@b.example', '1111', 'B-1', NULL)" : "(0, 'b', 'Yun', 'ann.yun@b.example', '2222', 'B-2', NULL), (9, 'c', 'Xi', NULL, NULL, NULL, NULL)"};
  INSERT INTO app.customers VALUES ${CUSTOMERS.map((c) => `(${c.id}, 'a', '${c.name}', ${text(c.email[n - 1] ?? null)}, ${text(c.phone[n - 1] ?? null)}, ${text(c.tax)}, ${text(c.born)})`).join(", ")};
  INSERT INTO app.orders VALUES ${n === 1 ? "(0, 'b', 0, 5000, 0, '2026-12-02', now(), 'word', '{x}'), (5, 'b', 0, 777, 0, '2026-12-03', now(), '1', NULL)" : "(6, 'b', 0, 1, 0, '2026-12-02', now(), '5', '{y}'), (7, 'a2', 0, 2, 0, '2026-12-02', now(), '5', NULL), (8, 'c', 9, 3, 0, '2026-12-02', now(), '5', NULL)"};
  INSERT INTO app.orders VALUES ${ORDERS};
  INSERT INTO app.people VALUES ${people((c) => c.email[n - 1] ?? null)};
  CREATE TABLE app.payroll (id int PRIMARY KEY, name text, salary int);
  INSERT INTO app.payroll VALUES ${n === 1 ? "(1, 'Ann', 111), (2, 'Bob', 222)" : "(1, 'Ann', 5000), (4, 'Dan', 1), (5, 'Eve', 7), (6, 'Flo', 8)"};
  COMMENT ON TABLE app.payroll IS 'deal ${n}';
  CREATE TABLE app.ordinality (deal int);
  INSERT INTO app.ordinality VALUES (${n});
  CREATE TABLE app.deal_${n} (id int);
  CREATE FUNCTION app.pay_of(who text) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE FUNCTION app.pay_of_port(p app.ports) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE FUNCTION app.of_anybody(p anyelement) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE FUNCTION app.initcap(p app.ports) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE FUNCTION hidden.lower(who text) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE FUNCTION hidden.pay(a int, b int) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE OPERATOR hidden.@@@ (LEFTARG = int, RIGHTARG = int, FUNCTION = hidden.pay);
  ${["like", "join", "over", "filter", "rollup", "overlaps"].map((f) => `CREATE FUNCTION odd."${f}"(who text) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';`).join("\n  ")}
  CREATE FUNCTION odd."like"(t odd.things) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT max(salary) FROM app.payroll';
  CREATE VIEW app.paid AS SELECT id, name FROM app.payroll WHERE id = 1;
  CREATE FUNCTION app.paid_to(who int) RETURNS SETOF text LANGUAGE sql STABLE AS 'SELECT name FROM app.payroll WHERE id = who';
  ${Array.from({ length: 60 }, (_, t) => `CREATE TABLE wide.${wide(t + 1)} (${Array.from({ length: 20 }, (_column, c) => `c${c + 1} int`).join(", ")});`).join("\n  ")}`;
// What may be shown of either, and nothing else: a mask is all there is of what it stands for.
const last4 = (v: string | null | undefined): string | null => (v === null || v === undefined ? null : `****${v.slice(-4)}`);
const SHOWN = `${TABLES}
  INSERT INTO app.customers VALUES ${CUSTOMERS.map((c) => `(${c.id}, 'a', '${c.name}', ${text(c.email[0] === null ? null : "[masked]")}, ${text(last4(c.phone[0]))}, ${text(c.tax === null ? null : hash(c.tax))}, ${text(c.born)})`).join(", ")};
  INSERT INTO app.orders VALUES ${ORDERS};
  INSERT INTO app.people VALUES ${people((c) => (c.email[0] === null ? null : "[masked]"))};
  CREATE VIEW app.paid AS SELECT 1 AS id, 'Ann'::text AS name;
  CREATE FUNCTION app.paid_to(who int) RETURNS SETOF text LANGUAGE sql STABLE AS 'SELECT ''Ann''::text WHERE who = 1';`;

describe("what a governed read tells, tried on PostgreSQL itself", () => {
  const suffix = randomBytes(4).toString("hex");
  const reader = `answers_reader_${suffix}`;
  const password = `Read-${randomBytes(8).toString("hex")}`;
  const names = { one: `orbit_answers_${suffix}_1`, two: `orbit_answers_${suffix}_2`, shown: `orbit_answers_${suffix}_shown` };
  const base = (): URL => new URL(process.env.ORBIT_WEB_TEST_DATABASE_URL ?? "");
  const urlOf = (database: string, user?: string, pass?: string): string => {
    const url = base();
    url.pathname = `/${database}`;
    if (user !== undefined) url.username = user;
    if (pass !== undefined) url.password = pass;
    return url.href;
  };
  // Runs one script as the owner of a database.
  const run = async (database: string, ...scripts: string[]): Promise<void> => {
    const client = new pg.Client({ connectionString: urlOf(database) });
    await client.connect();
    try {
      for (const script of scripts) await client.query(script);
    } finally {
      await client.end();
    }
  };

  let h: Harness;
  let b: Browser;
  let broker: PgBrokerService;
  let engineer: string;
  const connection = {} as Record<"one" | "two", Record<Kind, string>>;

  // What the broker answers: what a tool is told, or why it is told nothing.
  const answer = async (which: "one" | "two", kind: Kind, sql: string, params: unknown[] = []): Promise<Record<string, unknown>> => {
    try {
      const { receiptId: _receipt, connectionId: _connection, ...told } = await broker.boundedReadQuery(h.accountId as string, engineer, connection[which][kind], sql, params, { forModelProvider: true });
      return told as unknown as Record<string, unknown>;
    } catch (err) {
      return { refused: (err as { code?: string }).code, why: (err as Error).message };
    }
  };

  before(async () => {
    const server = base().pathname.slice(1);
    await run(server, ...Object.values(names).map((name) => `CREATE DATABASE ${name}`), `CREATE ROLE ${reader} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
    // (The reader's own rights keep nothing from it: what does is the broker.)
    const open = `GRANT USAGE ON SCHEMA app, odd, wide TO ${reader}; GRANT SELECT ON ALL TABLES IN SCHEMA app, odd, wide TO ${reader}; REVOKE ALL ON SCHEMA public FROM PUBLIC;`;
    await run(names.one, kept(1), `${open} GRANT USAGE ON SCHEMA hidden TO ${reader};`);
    await run(names.two, kept(2), `${open} GRANT USAGE ON SCHEMA hidden TO ${reader};`);
    await run(names.shown, SHOWN, open);
    // (On connections of their own: what the first wrote is counted by now.)
    for (const name of [names.one, names.two]) await run(name, "ANALYZE");
    for (const name of [names.one, names.two]) await run(server, `REVOKE ALL ON DATABASE ${name} FROM PUBLIC`, `GRANT CONNECT ON DATABASE ${name} TO ${reader}`);

    const env = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100" };
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, new FakeSandboxProvider()]], env });
    b = h.owner as Browser;
    broker = h.app.get(PgBrokerService);
    const runtimes = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
    const claude = runtimes.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = claude.catalog.models[0];
    await b.send("POST", "/api/office/setup", { name: "Answers" });
    const hired = { name: "Fae", connectionId: claude.id, runtime: "claude", model: model?.id, effort: model?.efforts[0] ?? null, webSearch: false, resourceStrategy: "MAX_AUTHORIZED", consentGranted: true, skipProbation: true };
    assert.equal((await b.send("POST", "/api/factory/engineer", hired)).status, 201);
    const ready = await eventually(async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView, (r) => r.status === "READY", 20_000);
    engineer = ready.employeeId as string;

    const rules: object[] = [];
    for (const which of ["one", "two"] as const) {
      connection[which] = {} as Record<Kind, string>;
      for (const kind of KINDS) {
        const url = base();
        const place = { engine: "postgresql", environment: "local", host: url.hostname, port: Number(url.port || 5432), databaseName: names[which], tlsMode: "disable-dev-only", user: reader, password };
        const made = await b.send("POST", "/api/factory/databases", { name: `${kind} ${which}`, ...place, allowedSchemas: [SCHEMA[kind]], ...SHOWS[kind], allowProviderExport: true, maxRows: 100, maxBytes: 262_144 });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        const { id } = made.body as DatabaseConnectionView;
        const checked = (await b.send("POST", `/api/factory/databases/${id}/attest`, {})).body as PgAttestationReport;
        assert.equal(checked.passed, true, JSON.stringify(checked.rejectionReasons));
        connection[which][kind] = id;
        rules.push({ kind: "database", resourceId: id, mode: "READ_ONLY" });
      }
    }
    assert.equal((await b.send("PUT", `/api/departments/${ready.departmentId}/access`, { rules })).status, 200);
  });

  after(async () => {
    await h?.close();
    const server = base().pathname.slice(1);
    await run(server, ...Object.values(names).map((name) => `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`), `DROP ROLE IF EXISTS ${reader}`);
  });

  test("two databases that differ only in what may not be shown give the same answer, whatever is asked", async () => {
    // The same reader, asking without the broker.
    const direct = async (database: string): Promise<pg.Client> => {
      const client = new pg.Client({ connectionString: urlOf(database, reader, password) });
      await client.connect();
      return client;
    };
    const [one, two] = [await direct(names.one), await direct(names.two)];
    const bare = async (client: pg.Client, kind: Kind, sql: string, params: unknown[]): Promise<string> => {
      await client.query(`SET search_path = ${SCHEMA[kind]}`);
      return client.query(sql, params).then(
        (r) => JSON.stringify(r.rows),
        (err: Error) => `failed: ${err.message}`,
      );
    };
    const [telling, idle, differs]: string[][] = [[], [], []];
    try {
      for (const kind of KINDS) {
        for (const asked of ASKED[kind]) {
          const [sql, params] = typeof asked === "string" ? [asked, []] : asked;
          const plain = [await bare(one, kind, sql, params), await bare(two, kind, sql, params)];
          (plain[0] === plain[1] ? idle : telling)?.push(`${sql}\n    ${plain[0]}`);
          const [first, second] = [JSON.stringify(await answer("one", kind, sql, params)), JSON.stringify(await answer("two", kind, sql, params))];
          if (first !== second) differs?.push(`${sql}\n    ${first}\n    ${second}`);
        }
      }
    } finally {
      await one.end();
      await two.end();
    }
    assert.deepEqual(idle, [], "each of these is there because PostgreSQL itself answers it otherwise in the two");
    assert.ok((telling?.length ?? 0) > 100);
    assert.deepEqual(differs, [], `${differs?.length} of these tell what may not be shown:\n${differs?.join("\n")}`);
  });

  test("what may be shown is answered as PostgreSQL answers it where there is nothing else", async () => {
    const shown = new pg.Client({ connectionString: urlOf(names.shown) });
    await shown.connect();
    // (As the database writes them.)
    const DATES = new Set([1082, 1114, 1184, 1186]);
    const types = { getTypeParser: (oid: number, format?: "text" | "binary") => (DATES.has(oid) ? String : pg.types.getTypeParser(oid, format as "text")) } as unknown as pg.CustomTypesConfig;
    const wrong: string[] = [];
    try {
      await shown.query("SET search_path = app");
      for (const [kind, questions] of Object.entries(ANSWERED) as [Kind, (string | [string, unknown[]])[]][]) {
        for (const asked of questions) {
          const [text, values] = typeof asked === "string" ? [asked, []] : asked;
          const right = (await shown.query<unknown[]>({ text, values, rowMode: "array", types })).rows;
          const told = await answer("one", kind, text, values);
          const rows = (told.rows as Record<string, unknown>[] | undefined)?.map((r) => (told.columns as string[]).map((c) => r[c]));
          if (JSON.stringify(rows) !== JSON.stringify(right)) wrong.push(`${text}\n    told:  ${JSON.stringify(rows ?? told)}\n    right: ${JSON.stringify(right)}`);
        }
      }
    } finally {
      await shown.end();
    }
    assert.deepEqual(wrong, [], `${wrong.length} of these are answered otherwise:\n${wrong.join("\n")}`);
  });

  test("an answer says which masks it goes by, by whatever name they stand in it", async () => {
    const told = async (sql: string): Promise<unknown[]> => {
      const { maskedFields, maskNote } = await answer("one", "ours", sql);
      return [maskedFields, typeof maskNote === "string" ? maskNote.slice(0, maskNote.indexOf(":")) : maskNote];
    };
    assert.deepEqual(await told("SELECT name FROM customers"), [[], null]);
    assert.deepEqual(await told("SELECT email AS e, phone FROM customers"), [["email", "phone"], "email, phone"]);
    // (Nothing of it is shown, and the count is one of masks all the same.)
    assert.deepEqual(await told("SELECT count(DISTINCT phone) FROM customers"), [["phone"], "phone"]);
    // Two values have one hash only where they are the same, so what goes by it is right.
    assert.deepEqual(await told("SELECT count(*) FROM customers a JOIN customers b ON a.tax_id = b.tax_id"), [["tax_id"], null]);
    // A mask is text. What fails for that says so, and quotes no value.
    const failed = await answer("one", "ours", "SELECT sum(phone) FROM customers");
    assert.deepEqual([failed.refused, failed.why], ["42883", "function sum(text) does not exist (What is masked is text, whatever its column was: phone.)"]);
  });

  test("how a query would be run is told of what is shown whole, and tells nothing of the rest", async () => {
    const plan = async (which: "one" | "two", kind: Kind, sql: string, params: unknown[] = []): Promise<unknown> =>
      broker.safeExplain(h.accountId as string, engineer, connection[which][kind], sql, params).then(
        (told) => told.plan,
        (err: { code?: string; message: string }) => ({ refused: err.code, why: err.message }),
      );
    const differs: string[] = [];
    for (const kind of KINDS) {
      for (const asked of ASKED[kind]) {
        const [sql, params] = typeof asked === "string" ? [asked, []] : asked;
        const [first, second] = [JSON.stringify(await plan("one", kind, sql, params)), JSON.stringify(await plan("two", kind, sql, params))];
        if (first !== second) differs.push(`${sql}\n    ${first}\n    ${second}`);
      }
    }
    assert.deepEqual(differs, [], `${differs.length} of these plans tell what may not be shown:\n${differs.join("\n")}`);

    const told = async (kind: Kind, sql: string): Promise<unknown[]> => {
      const [top] = (await plan("one", kind, sql)) as [{ Plan: Record<string, unknown> }];
      return ["Node Type", "Plan Rows"].map((k) => top.Plan[k]);
    };
    assert.deepEqual(await told("ports", "SELECT name FROM ports"), ["Seq Scan", 3]);
    assert.deepEqual(await told("ports", "EXPLAIN (COSTS off) SELECT name FROM ports;"), ["Seq Scan", 3]);
    // Which way it goes depends on the rows of everybody, on what stands behind a mask, and on what a view and a function
    // are made of: a guess in a condition would be answered by it.
    const kept: [Kind, string, string][] = [
      ["ours", "SELECT id FROM orders WHERE total > 100", "app.orders"],
      ["people", "SELECT name FROM people", "app.people"],
      ["ports", "SELECT ports.name FROM ports JOIN paid USING (id)", "app.paid"],
      ["ports", "SELECT * FROM paid_to(1)", "the functions it calls"],
    ];
    for (const [kind, sql, of] of kept) {
      const { refused, why } = (await plan("one", kind, sql)) as { refused: string; why: string };
      assert.deepEqual([refused, why.includes(`does not show everything of ${of}.`)], ["plan_not_shown", true], `${sql}: ${why}`);
    }
    const receipts = await h.sql("SELECT outcome, refusal_code FROM db_intelligence.query_receipts WHERE operation_kind = 'safe_explain' ORDER BY executed_at DESC LIMIT 5");
    assert.deepEqual(receipts.map((r) => `${r.outcome} ${r.refusal_code}`), [...Array.from({ length: 4 }, () => "refused plan_not_shown"), "ok null"]);
  });

  test("a look at a schema tells what there is to ask of, and nothing that may not be known", async () => {
    const look = (which: "one" | "two", kind: Kind, tables: string[] = []) => broker.discoverSchema(h.accountId as string, engineer, connection[which][kind], null, tables);
    for (const kind of ["ours", "people", "ports", "odd"] as const) {
      const [{ receiptId: _one, ...first }, { receiptId: _two, ...second }] = [await look("one", kind), await look("two", kind)];
      assert.deepEqual(first, second, kind);
    }

    // The tables that were approved, how they hang together and what is one of a kind in each: a reader that may only read
    // was told none of it in 0.8.2.
    const ours = await look("one", "ours");
    assert.deepEqual([...new Set(ours.tables.map((c) => `${c.table_schema}.${c.table_name}`))], ["app.customers", "app.orders"]);
    assert.deepEqual(ours.tables.filter((c) => c.table_name === "customers").map((c) => `${c.column_name} ${c.data_type} ${c.is_nullable}`), [
      "id integer NO",
      "company_id text NO",
      "name text NO",
      "email text YES",
      "phone text YES",
      "tax_id text YES",
      "born date YES",
    ]);
    assert.deepEqual(ours.relations, [
      { table_schema: "app", table_name: "orders", column_name: "customer_id", foreign_schema: "app", foreign_table: "customers", foreign_column: "id" },
    ]);
    assert.deepEqual(ours.constraints.map((c) => `${c.table_name} ${c.constraint_type}`), ["customers PRIMARY KEY", "orders FOREIGN KEY", "orders PRIMARY KEY"]);
    assert.deepEqual([ours.stats, ours.notes], [[], ["Only the rows of one company_id are shown: how many there are in all is not told."]]);
    const ports = await look("one", "ports");
    assert.deepEqual([...new Set(ports.tables.map((c) => c.table_name))], ["paid", "ports"]);
    assert.deepEqual([ports.stats, ports.notes], [[{ schemaname: "app", relname: "ports", n_live_tup: "3" }], []]);

    // Of many tables it tells as many as one look holds, each whole, and names the others: they are asked for by name.
    const all = await look("one", "wide");
    assert.deepEqual([...new Set(all.tables.map((c) => c.table_name))], Array.from({ length: 25 }, (_, t) => wide(t + 1)));
    assert.equal(all.tables.length, 500);
    assert.deepEqual(all.notes, [`25 of 60 tables are told here. Ask for the others by name (tables): ${Array.from({ length: 35 }, (_, t) => `wide.${wide(t + 26)}`).join(", ")}`]);
    const asked = await look("one", "wide", ["t60", "wide.t26"]);
    assert.deepEqual([[...new Set(asked.tables.map((c) => c.table_name))], asked.tables.length, asked.notes], [["t26", "t60"], 40, []]);
    // One that is there and not shown is answered as one that is not there.
    const refusal = (table: string): Promise<string> => look("one", "ports", ["ports", table]).then(() => "told", (err: { code: string; message: string }) => `${err.code}: ${err.message.replace(table, "…")}`);
    assert.equal(await refusal("payroll"), "database_table_unknown: This connection shows no table ….");
    assert.equal(await refusal("no_such_table"), await refusal("payroll"));
  });
});
