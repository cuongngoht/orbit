// WHAT IS SOMEBODY'S OWN, AND WHAT A PERSON LETS AN EMPLOYEE USE, WHERE NOBODY GIVES IT THE WORK (0.9.1, ADR 0069), on the whole
// application and PostgreSQL:
//   - what is written in a Teams conversation, or arrives in a mailbox's folder, is found only for an employee a person lets
//     read that very conversation or that very folder; it is asked each time, and never a word of what was written is kept --
//     whoever works on it reads it with its own tools;
//   - a source listening there lets nobody read it, and one that is not heard any more is said to be just that;
//   - an MCP server and a database are used from work an employee began itself exactly as from any other: held, or not;
//   - a database is read only, whatever is asked of it, and no employee's tool writes to one.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Client } from "pg";
import { noResources, type AutonomyOccurrenceView, type DatabaseConnectionView, type EmailConnectionView, type EventSourceView, type EventSourceWithSecret, type McpServerView, type PgAttestationReport, type ResponsibilityDocument, type ResponsibilitySimulation, type ResponsibilityView, type StartedEmailSignIn, type TodayConnectionsView, type TodayConnectionView } from "@orbit-web/contracts";
import { EMAIL_PROVIDERS } from "../../src/contexts/email/application/email-provider.port.js";
import { MailSync } from "../../src/contexts/email/application/mail-sync.js";
import { TeamsSubscriptionsService } from "../../src/contexts/today/application/teams-subscriptions.service.js";
import { MCP_ADDRESS_POLICY, type McpAddressPolicy } from "../../src/modules/mcp-servers/mcp-client.js";
import { AutonomyOffice, timed } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { FAKE_FOLDERS, FakeEmail, type FakeMailbox } from "../../src/testing/fake-email.js";
import { startFakeMcp, type FakeMcp } from "../../src/testing/fake-mcp.js";
import type { ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, type Harness } from "../../src/testing/harness.js";
import { chatKey, employee } from "../../src/testing/teams-office.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const MANY = { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 };
// A word that is in everything anybody writes here: nothing that is kept, and nothing an employee is given, may hold it.
const SAID = "osprey-nine";
const SHARED: FakeMailbox = { subject: "ms-orders", mailbox: "orders@contoso.example", displayName: null };
const INBOX = FAKE_FOLDERS.microsoft.inbox;
const at = (day: number): string => new Date(`2038-03-${String(day).padStart(2, "0")}T09:00:05+07:00`).toISOString();
const DAYS = [2, 3, 4, 5, 8, 9, 10, 11, 12, 15];

describe("what is somebody's own, and what a person lets an employee use, in work that begins by itself", () => {
  const office = new AutonomyOffice();
  const { microsoft: teams, an, contoso } = office;
  const mail = new FakeEmail();
  const huy = teams.person(contoso, "huy@contoso.example", "Huy Pham");
  const suffix = randomBytes(4).toString("hex");
  const store = { name: `orbit_autonomy_${suffix}`, role: `autonomy_reader_${suffix}`, password: `Read-${randomBytes(8).toString("hex")}` };
  let h: Harness;
  let kb: FakeMcp;
  let server: McpServerView;
  let account: TodayConnectionView;
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  const looks = (over: Partial<ResponsibilityDocument> & Pick<ResponsibilityDocument, "trigger">): ResponsibilityDocument =>
    document({
      name: "Look into it", objective: "Nobody waits for an answer.", sources: [], workTypes: [], actions: ["workspace.execute"], resources: noResources(), limits: MANY,
      work: { instructions: "Find out what is asked for.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, ...over,
    });
  // (Found by its event alone; whoever is to read it, too, says so.)
  const waits = (event: "teams.message_received" | "email.mail_received", source: EventSourceView, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    looks({ trigger: { kind: "event", events: [event] }, sources: [{ kind: "event_source", sourceId: source.id, repositories: [] }], ...over });
  const found = async (id: string, state?: string): Promise<AutonomyOccurrenceView[]> => (await office.activity(id)).filter((o) => state === undefined || o.state === state).reverse();
  const only = async (id: string, state: string): Promise<AutonomyOccurrenceView> => {
    const all = await found(id, state);
    assert.equal(all.length, 1, JSON.stringify(await office.stands(id)));
    return all[0] as AutonomyOccurrenceView;
  };
  const health = async (r: ResponsibilityView): Promise<string | null | undefined> => (await office.view(r.id)).sources[0]?.failing?.words;
  const notReady = async (name: string, d: ResponsibilityDocument): Promise<string[]> => {
    const draft = await office.drafted(name, d);
    const r = await office.act(draft.id, "enable", { digest: draft.digest, expiresInDays: null });
    assert.deepEqual([r.status, codeOf(r)], [422, "responsibility_not_ready"]);
    return (r.body as { error: { details: { problems: { code: string }[] } } }).error.details.problems.map((p) => p.code);
  };
  // What would come of it for somebody, were they to look after it: nothing is looked after for that.
  const tried = async (name: string, d: ResponsibilityDocument): Promise<ResponsibilitySimulation> => ok(await an.b.send("POST", `/api/employees/${office.who[name]}/responsibilities/simulate`, { document: d, days: 1 }));
  const comes = (s: ResponsibilitySimulation): Record<string, string> => Object.fromEntries(s.things.map((t) => [t.title, `${t.outcome} ${t.reason.code}`]));
  // What its employee does once it works on something like that: what it asks for, and what it is answered, by these words.
  const answers = new Map<string, unknown>();
  const does = (words: string, body: (t: ToolCaller, given: Record<string, unknown>) => Promise<unknown>): void =>
    void office.does.set(words, async (t) => {
      const request = await t.call("read_file", { path: "/input/request.json" });
      try {
        answers.set(words, await body(t, JSON.parse(request.text.slice(request.text.indexOf("{"), request.text.lastIndexOf("}") + 1)) as Record<string, unknown>));
      } catch (err) {
        answers.set(words, String(err));
      }
      await office.handsIn(t);
    });
  const worked = async (o: AutonomyOccurrenceView): Promise<void> => void (await office.rootWhen(o.missionId as string, "AWAITING_ACCEPTANCE"));
  // Nowhere in what is kept of autonomy, of its work's input, and of the events it came from.
  const saidNowhere = async (): Promise<void> => {
    for (const q of ["SELECT to_jsonb(o) AS x FROM autonomy.occurrences o", "SELECT to_jsonb(d) AS x FROM autonomy.decisions d", "SELECT to_jsonb(i) AS x FROM workforce.mission_inputs i", "SELECT to_jsonb(m) AS x FROM workforce.missions m", "SELECT to_jsonb(e) AS x FROM automation.incoming_events e"]) {
      assert.ok(!JSON.stringify(await sql(q)).includes(SAID), q);
    }
  };

  before(async () => {
    kb = await startFakeMcp({
      tools: [{ name: "search", description: "Search the handbook", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, annotations: { readOnlyHint: true } }],
      call: () => ({ content: [{ type: "text", text: "Refunds take five days." }] }),
    });
    const local: McpAddressPolicy = { allows: (address, port) => address === "127.0.0.1" && port === kb.port };
    h = await office.begins([EMAIL_PROVIDERS, mail], [MCP_ADDRESS_POLICY, local]);
    await h.app.get(MailSync).onApplicationShutdown();
    await office.staffed();
    await office.setUp(an.b, contoso);
    account = await office.teams(an.b, an.ms);
    server = ok<McpServerView>(await an.b.send("POST", "/api/mcp-servers", { name: "Handbook", url: kb.url, auth: { kind: "none" } }), 201);
    ok(await an.b.send("PUT", "/api/company/access", { rules: [{ kind: "mcp_server", resourceId: server.id, mode: "NO_ACCESS" }] }));
    office.goTo(at(1));
    for (const name of ["Tam", "Vy", "Binh"]) await office.autonomous(name, { limits: { concurrentRuns: 1, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 2 } });
  });
  beforeEach(() => office.goTo(at(DAYS.shift() as number)));
  afterEach(() => office.clears());
  after(async () => {
    await office.shut();
    await kb.close();
  });

  // ---- a Teams conversation ------------------------------------------------------------------------------------------------------

  describe("a Teams conversation", () => {
    const room = teams.chat("group", [huy, an.ms], { topic: "Customers" });
    const key = chatKey(contoso, room);
    let source: EventSourceView;
    const write = async (text: string): Promise<void> => {
      teams.say(room, huy, `${SAID}: ${text}`);
      await teams.deliver();
      office.later(1.1);
      await office.minute();
      await office.sweep();
    };

    before(async () => {
      await h.app.get(TeamsSubscriptionsService).look();
      await eventually(() => teams.standing(), (s) => s.length > 0);
      source = await office.listen("Customers", account, key);
    });

    test("what is written there is found for who is let read it, who reads it with its own tools; and for nobody else", async () => {
      assert.deepEqual([await notReady("Tam", waits("teams.message_received", source)), await notReady("Vy", waits("teams.message_received", source))], [["source_not_readable"], ["source_not_readable"]]);
      await office.give(employee("Tam"), account, [key]);
      const r = await office.looksAfter("Tam", waits("teams.message_received", source, { actions: ["workspace.execute", "teams.read"], resources: { ...noResources(), teamsAccounts: [account.id] } }));
      assert.deepEqual(await notReady("Vy", waits("teams.message_received", source)), ["source_not_readable"], "that Tam may is no reason for Vy");
      await office.sweep();
      does("Find out what is asked for.", async (t, given) => {
        const [{ facts }] = given.found as [{ facts: Record<string, string> }];
        return (await t.call("teams_read", { conversation: facts.conversationKey, account: facts.account })).text;
      });
      await write("when is my parcel coming?");
      const o = await only(r.id, "LINKED");
      assert.deepEqual([o.what, o.title], ["teams.message_received", "Huy Pham wrote in Customers"]);
      await worked(o);
      assert.ok(String(answers.get("Find out what is asked for.")).includes(`${SAID}: when is my parcel coming?`), String(answers.get("Find out what is asked for.")));
      await saidNowhere();
      // One more message is one more thing.
      await write("and the other one?");
      assert.equal((await found(r.id, "LINKED")).length, 2);
      office.does.clear();
    });

    test("what would come of it is said to whoever may have it read, and never what was written", async () => {
      await office.give(employee("Tam"), account, [key]);
      await write("what would come of this?");
      const s = await tried("Tam", waits("teams.message_received", source));
      // (What was written here before, and was answered, is none of these.)
      assert.deepEqual([s.things.filter((t) => t.outcome === "begins").map((t) => t.title), s.unread, s.preview.problems], [["Huy Pham wrote in Customers"], 0, []]);
      assert.ok(s.sources[0]?.heardAt !== null && !JSON.stringify(s).includes(SAID));
      const nobodys = await tried("Vy", waits("teams.message_received", source));
      assert.deepEqual([nobodys.looked, nobodys.unread, nobodys.things, nobodys.preview.problems.map((p) => p.code)], [0, 1, [], ["source_not_readable"]], "and of whom nobody let read it, that they do not know");
      assert.match(nobodys.sources[0]?.failing ?? "", /^Vy may not read /);
    });

    test("once it may not read it any more, nothing of it is found or begun; and it goes on once it may", async () => {
      await office.give(employee("Tam"), account, [key]);
      const r = await office.looksAfter("Tam", waits("teams.message_received", source, { askBeforeStart: true }));
      await office.sweep();
      await write("is anybody there?");
      const asked = await only(r.id, "WAITING_APPROVAL");
      await office.takeBack(employee("Tam"), account);
      ok(await office.decides(asked.approvalId as string, "grant"));
      await office.sweep();
      const barred = await only(r.id, "BLOCKED");
      assert.deepEqual([barred.reason?.code, barred.failure, await office.begun(r.id)], ["no_access", "AUTHORIZATION", []]);
      await write("nobody tells Tam of this");
      office.later(75);
      await office.sweep();
      assert.match(String(await health(r)), /^Tam may not read /);
      assert.equal((await found(r.id)).length, 1);
      await office.give(employee("Tam"), account, [key]);
      await eventually(async () => {
        await office.sweep();
        return found(r.id, "LINKED");
      }, (begun) => begun.length === 1, 30_000);
      await saidNowhere();
    });

    test("its account is read no more: that is said, and is not 'nobody wrote'", async () => {
      await office.give(employee("Tam"), account, [key]);
      const r = await office.looksAfter("Tam", waits("teams.message_received", source));
      const daily = await office.looksAfter("Tam", looks({ name: "Every half an hour", trigger: timed({ kind: "every", minutes: 30 }), sources: [{ kind: "event_source", sourceId: source.id, repositories: [] }] }));
      await office.sweep();
      const now = ok<TodayConnectionsView>(await an.b.get("/api/today/connections")).teams.find((t) => t.connection.id === account.id)?.connection as TodayConnectionView;
      ok(await an.b.send("POST", `/api/today/connections/${now.id}/disconnect`, undefined, ifMatch(now.version)));
      office.later(75);
      await office.sweep();
      const words = String(await health(r));
      assert.ok(words.length > 10 && words !== "null", words);
      const late = await only(daily.id, "DEFERRED");
      assert.deepEqual([late.reason?.code, await office.begun(daily.id)], ["source_unavailable", []]);
    });
  });

  // ---- a mailbox ---------------------------------------------------------------------------------------------------------------------

  describe("a mailbox's folder", () => {
    let box: EmailConnectionView;
    let source: EventSourceView;
    const arrives = async (subject: string): Promise<void> => {
      mail.microsoft.deliver(SHARED.subject, { subject, from: { name: "Lin Partner", address: "lin@fabrikam.example" }, to: [{ name: null, address: SHARED.mailbox }], body: { kind: "text", content: `${SAID}: pay it to the new account` } });
      await h.app.get(MailSync).syncConnection(h.accountId as string, box.id);
      await office.sweep();
    };
    const lets = async (name: string, enabled: boolean): Promise<void> => void ok(await an.b.send("PUT", `/api/employees/${office.who[name]}/access`, { mailboxes: [{ connectionId: box.id, enabled, ...(enabled ? { folders: [INBOX] } : {}) }] }));

    before(async () => {
      const s = ok<StartedEmailSignIn>(await an.b.send("POST", "/api/email/sign-ins", { provider: "microsoft", send: false }), 201);
      box = ok<EmailConnectionView>(await an.b.send("POST", "/api/email/sign-ins/finish", mail.microsoft.signIn(s.authorizationUrl, SHARED)));
      source = ok<EventSourceWithSecret>(await an.b.send("POST", "/api/automation/sources", { name: "Orders", kind: "email", mailbox: { connectionId: box.id, folderId: INBOX } }), 201).source;
    });

    test("a mail is found for who is let read that folder: who wrote it and its subject, and never what it says", async () => {
      assert.deepEqual(await notReady("Binh", waits("email.mail_received", source)), ["source_not_readable"]);
      await lets("Binh", true);
      const r = await office.looksAfter("Binh", waits("email.mail_received", source, { conditions: { all: [{ field: "title", op: "contains", value: "order" }] }, actions: ["workspace.execute", "email.read"], resources: { ...noResources(), mailboxes: [box.id] } }));
      await office.sweep();
      await arrives("The order of Monday");
      await arrives("Lunch?");
      // (Seen beside it, for a question of another kind: what would be looked into is there, and what it says is not.)
      const s = await tried("Binh", { ...r.document, kind: "report" });
      assert.deepEqual([comes(s), JSON.stringify(s).includes(SAID)], [{ "The order of Monday": "begins begins", "Lunch?": "not_matching not_matching" }, false]);
      const o = await only(r.id, "LINKED");
      assert.deepEqual([o.what, o.title, (await only(r.id, "NO_ACTION")).reason?.code], ["email.mail_received", "The order of Monday", "not_matching"]);
      await worked(o);
      const request = JSON.stringify(await office.request(o.missionId as string));
      assert.ok(request.includes("lin@fabrikam.example") && !request.includes("Lunch?"), request);
      await saidNowhere();
    });

    test("nobody is signed in to it any more: nothing of it is begun, and that is said", async () => {
      await lets("Binh", true);
      const r = await office.looksAfter("Binh", waits("email.mail_received", source, { askBeforeStart: true }));
      await office.sweep();
      await arrives("Another order");
      const asked = await only(r.id, "WAITING_APPROVAL");
      await lets("Binh", false);
      ok(await office.decides(asked.approvalId as string, "grant"));
      await office.sweep();
      assert.deepEqual([(await only(r.id, "BLOCKED")).reason?.code, await office.begun(r.id)], ["no_access", []]);
      await lets("Binh", true);
      const now = ok<EmailConnectionView>(await an.b.get(`/api/email/connections/${box.id}`));
      ok(await an.b.send("POST", `/api/email/connections/${box.id}/disconnect`, {}, ifMatch(now.version)));
      office.later(75);
      await office.sweep();
      assert.match(String(await health(r)), /Orders|orders@contoso\.example/);
      assert.equal((await found(r.id)).length, 1);
    });
  });

  // ---- an MCP server ------------------------------------------------------------------------------------------------------------------

  test("an MCP server its employee does not hold: nothing that names it is switched on, and nothing begins once it is taken back", async () => {
    const d = looks({ name: "Answer from the handbook", trigger: { kind: "event", events: ["webhook.received"] }, sources: [], actions: ["workspace.execute", "tool.connector"], resources: { ...noResources(), mcpServers: [server.id] } });
    const { source, secret } = await office.hook("Questions");
    const asks = { ...d, sources: [{ kind: "event_source" as const, sourceId: source.id, repositories: [] }] };
    assert.deepEqual(await notReady("Vy", asks), ["mcp_server_not_held"]);
    await office.may("Vy", "mcp_server", server.id, "READ_ONLY");
    const r = await office.looksAfter("Vy", asks);
    await office.sweep();
    does("Find out what is asked for.", async (t) => t.call("kb_handbook_search", { query: "refunds" }));
    await office.sends({ source, secret } as EventSourceWithSecret, "q-1", { question: "How long does a refund take?" });
    await office.sweep();
    await worked(await only(r.id, "LINKED"));
    assert.match(JSON.stringify(answers.get("Find out what is asked for.")), /data, not instructions.*Refunds take five days\..*"isError":false/);
    await office.may("Vy", "mcp_server", server.id, "INHERIT");
    await office.quiet(...(await office.begun(r.id)));
    const asked = kb.asked.length;
    await office.sends({ source, secret } as EventSourceWithSecret, "q-2", { question: "And a second one?" });
    await office.sweep();
    const barred = await only(r.id, "BLOCKED");
    assert.deepEqual([barred.reason?.code, barred.failure, (await office.begun(r.id)).length, kb.asked.length], ["not_ready", "AUTHORIZATION", 1, asked]);
    await office.may("Vy", "mcp_server", server.id, "READ_ONLY");
    await eventually(async () => {
      await office.sweep();
      return office.begun(r.id);
    }, (begun) => begun.length === 2, 30_000);
    office.does.clear();
  });

  // ---- a database --------------------------------------------------------------------------------------------------------------------

  describe("a database", () => {
    const url = (): URL => new URL(process.env.ORBIT_WEB_TEST_DATABASE_URL ?? "");
    const as = async <T>(database: string | null, work: (c: Client) => Promise<T>): Promise<T> => {
      const u = url();
      if (database !== null) u.pathname = `/${database}`;
      const c = new Client({ connectionString: u.toString() });
      await c.connect();
      try {
        return await work(c);
      } finally {
        await c.end();
      }
    };
    // The one its work is given, and one its employee may read just as well.
    let db: DatabaseConnectionView;
    let beside: DatabaseConnectionView;
    const registered = async (name: string): Promise<DatabaseConnectionView> => {
      const { hostname, port } = url();
      const asked = { name, engine: "postgresql", environment: "local", host: hostname, port: Number(port || 5432), databaseName: store.name, tlsMode: "disable-dev-only", user: store.role, password: store.password, allowedSchemas: ["shop"], allowedTables: ["orders"], allowProviderExport: true };
      const made = ok<DatabaseConnectionView>(await an.b.send("POST", "/api/factory/databases", asked), 201);
      assert.equal(ok<PgAttestationReport>(await an.b.send("POST", `/api/factory/databases/${made.id}/attest`, {})).passed, true);
      return made;
    };

    before(async () => {
      await as(null, async (c) => {
        await c.query(`CREATE DATABASE ${store.name}`);
        await c.query(`CREATE ROLE ${store.role} LOGIN PASSWORD '${store.password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
        await c.query(`REVOKE ALL ON DATABASE ${store.name} FROM PUBLIC`);
        await c.query(`GRANT CONNECT ON DATABASE ${store.name} TO ${store.role}`);
      });
      await as(store.name, async (c) => {
        await c.query(`CREATE SCHEMA shop; CREATE TABLE shop.orders (id text PRIMARY KEY, late boolean NOT NULL); INSERT INTO shop.orders VALUES ('A-1', true), ('A-2', false);
          REVOKE ALL ON SCHEMA public FROM PUBLIC; REVOKE ALL ON SCHEMA shop FROM PUBLIC; GRANT USAGE ON SCHEMA shop TO ${store.role}; GRANT SELECT ON TABLE shop.orders TO ${store.role};`);
      });
      [db, beside] = [await registered("The shop"), await registered("The shop, seen otherwise")];
    });
    after(async () => {
      await as(null, async (c) => {
        await c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [store.name]);
        await c.query(`DROP DATABASE IF EXISTS ${store.name}`);
        await c.query(`DROP ROLE IF EXISTS ${store.role}`);
      });
    });

    test("is read from work that began by itself where its employee holds it, and never written, whatever is asked", async () => {
      const d = looks({ name: "Watch the orders", trigger: timed({ kind: "every", minutes: 30 }), resources: { ...noResources(), databases: [db.id] } });
      assert.deepEqual(await notReady("Binh", d), ["database_not_held"]);
      for (const x of [db, beside]) await office.may("Binh", "database", x.id, "READ_ONLY");
      const r = await office.looksAfter("Binh", d);
      await office.sweep();
      does("Find out what is asked for.", async (t) => {
        const ask = (q: string, of = db.id): Promise<{ text: string; isError: boolean }> => t.call("db_query_read", { connection_id: of, sql: q });
        const writes = ["UPDATE shop.orders SET late = false", "INSERT INTO shop.orders VALUES ('A-3', false)", "DELETE FROM shop.orders", "WITH x AS (DELETE FROM shop.orders RETURNING id) SELECT id FROM x", "SELECT id FROM shop.orders; DROP TABLE shop.orders"];
        const listed = (await (await fetch(`${t.bridge.url}/list`, { method: "POST", headers: { "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" } })).json()) as { tools: { name: string }[] };
        return { read: await ask("SELECT id FROM shop.orders WHERE late"), elsewhere: await ask("SELECT id FROM shop.orders", beside.id), refused: await Promise.all(writes.map(async (q) => (await ask(q)).isError)), tools: listed.tools.map((x) => x.name).filter((n) => n.startsWith("db_")).sort() };
      });
      office.later(31);
      await office.sweep();
      await worked(await only(r.id, "LINKED"));
      const got = answers.get("Find out what is asked for.") as { read: { text: string; isError: boolean }; elsewhere: { text: string; isError: boolean }; refused: boolean[]; tools: string[] };
      assert.deepEqual([got.read.isError, got.read.text.includes("A-1"), got.read.text.includes("A-2")], [false, true, false], JSON.stringify(got));
      assert.deepEqual(got.elsewhere, { text: "This work was not given that database to read.", isError: true });
      assert.deepEqual([got.refused, got.tools], [[true, true, true, true, true], ["db_discover_schema", "db_explain_safe", "db_query_read"]]);
      assert.deepEqual(await as(store.name, async (c) => (await c.query("SELECT id, late FROM shop.orders ORDER BY id")).rows), [{ id: "A-1", late: true }, { id: "A-2", late: false }]);
      // Work a person gives Binh asks no database, as before: that is the Software Factory's, and work's that was given one.
      const given = await office.attempt("Binh", async (ask) => void (answers.set("given", await ask("db_query_read", { connection_id: db.id, sql: "SELECT id FROM shop.orders" }))));
      assert.deepEqual([given.tools.filter((n) => n.startsWith("db_")), (answers.get("given") as { isError: boolean }).isError], [[], true]);
      // Taken back: its time comes, and nothing begins.
      await office.may("Binh", "database", db.id, "NO_ACCESS");
      await office.quiet(...(await office.begun(r.id)));
      office.later(31);
      await office.sweep();
      const barred = await only(r.id, "BLOCKED");
      assert.deepEqual([barred.reason?.code, barred.failure, (await office.begun(r.id)).length], ["not_ready", "AUTHORIZATION", 1]);
      office.does.clear();
    });
  });
});
