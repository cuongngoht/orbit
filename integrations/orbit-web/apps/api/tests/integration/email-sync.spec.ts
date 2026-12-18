// A MAILBOX'S MAIL AS EVENTS (0.8.2, P4-3), end to end through HTTP on PostgreSQL with fake Microsoft- and Google-like
// providers: an email source watches one folder of a mailbox the account connected -- never its junk or its trash, and
// only while the mailbox works -- and Orbit Web's own sync reads what arrives there from the moment the source was made,
// nothing before. Each mail is ONE event of each source watching its folder, however often the provider tells of it or
// whatever id it gives it, and says what the mail is, never what it says. A mail the mailbox sent itself, one Orbit Web
// sent, a machine's, or one too deep in automation is kept ignored, so it is seen and starts nothing. A provider that lost
// its place is read again a bounded way, each mail still once; a provider that asks Orbit Web to wait is waited out; a
// folder is read by one sync at a time, once a minute. Work a rule of an email source starts goes to one employee by
// name who may read the folder -- held to it when the rule is written, when the work is started and when its approval
// is spent.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type ApprovalView,
  type AutomationGrantView,
  type Department,
  type EmailConnectionView,
  type EmployeeDetail,
  type EventSourceView,
  type EventSourceWithSecret,
  type IncomingEventPage,
  type IncomingEventView,
  type MissionDetail,
  type MissionTemplateView,
  type RevisionView,
  type RuleSimulation,
  type RuntimeConnection,
  type StartedEmailSignIn,
  type TriggerExecutionPage,
  type TriggerExecutionView,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { EMAIL_PROVIDERS, EmailProviderError } from "../../src/contexts/email/application/email-provider.port.js";
import { MailSync, SYNC_JOB, UNREADABLE_RUNS } from "../../src/contexts/email/application/mail-sync.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { FAKE_FOLDERS, FakeEmail, type FakeMailbox, type FakeMessage } from "../../src/testing/fake-email.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const MS = FAKE_FOLDERS.microsoft;
const GM = FAKE_FOLDERS.google;
const SOURCES = "/api/automation/sources";
const RULES = "/api/automation/rules";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const code = (r: Reply): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const message = (r: Reply): string => (r.body as { error?: { message?: string } }).error?.message ?? "";
const who = (address: string) => ({ name: null, address });

const mailbox = (subject: string, address: string): FakeMailbox => ({ subject, mailbox: address, displayName: null });
const ADA = mailbox("ms-ada", "ada@contoso.example");
const LIN = mailbox("lin@gmail.example", "lin@gmail.example");
const KAI = mailbox("kai@gmail.example", "kai@gmail.example");
const HEDY = mailbox("ms-hedy", "hedy@fabrikam.example");

// What only a mail's text says: never a word of an event.
const SECRET_TEXT = "Kestrel-Four 77 wire the deposit to the new account";
// The template's input: the mail's subject (required) and who sent it.
const MAIL_INPUT = {
  type: "object",
  properties: { subject: { type: "string", maxLength: 300 }, sender: { type: "string", maxLength: 320 } },
  required: ["subject"],
  additionalProperties: false,
};

describe("a mailbox's mail as events: Orbit Web's sync of the folders email sources watch, and the rules that start work from it", () => {
  const fake = new FakeEmail();
  const sandbox = new FakeSandboxProvider();
  let h: Harness;
  let b: Browser;
  let stranger: Browser;
  let accountId: string;
  let sync: MailSync;
  let jobs: JobQueue;
  let connection: RuntimeConnection;
  let ada: EmailConnectionView;
  let lin: EmailConnectionView;
  let kai: EmailConnectionView;
  let hedy: EmailConnectionView;
  let support: string;
  let minh: string;
  let an: string;

  const ok = <T>(r: Reply, status?: number): T => {
    assert.ok(status === undefined ? r.status === 200 || r.status === 201 : r.status === status, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body as T;
  };
  const office = async (as: Browser, name: string): Promise<void> => {
    assert.equal((await as.send("POST", "/api/office/setup", { name })).status, 200);
  };
  const connect = async (as: Browser, provider: "microsoft" | "google", m: FakeMailbox): Promise<EmailConnectionView> => {
    const s = ok<StartedEmailSignIn>(await as.send("POST", "/api/email/sign-ins", { provider, send: false }), 201);
    return ok<EmailConnectionView>(await as.send("POST", "/api/email/sign-ins/finish", fake[provider].signIn(s.authorizationUrl, m)));
  };
  const hire = async (name: string, departmentId: string): Promise<string> => {
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const r = await b.send("POST", "/api/employees", {
      name,
      profile: { title: "Assistant", duties: "Answers the mail it is given.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
      departmentId,
    });
    const id = ok<EmployeeDetail>(r, 201).id;
    await eventually(async () => (await b.get(`/api/employees/${id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY");
    return id;
  };
  const give = async (employeeId: string, c: EmailConnectionView, folders: string[]): Promise<void> => {
    ok(await b.send("PUT", `/api/employees/${employeeId}/access`, { mailboxes: [{ connectionId: c.id, enabled: true, folders }] }));
  };
  const takeBack = async (employeeId: string, c: EmailConnectionView): Promise<void> => {
    ok(await b.send("PUT", `/api/employees/${employeeId}/access`, { mailboxes: [{ connectionId: c.id, enabled: false }] }));
  };
  const watch = (name: string, c: EmailConnectionView, folderId: string, as: Browser = b): Promise<Reply> => as.send("POST", SOURCES, { name, kind: "email", mailbox: { connectionId: c.id, folderId } });
  const newSource = async (name: string, c: EmailConnectionView, folderId: string): Promise<EventSourceView> => ok<EventSourceWithSecret>(await watch(name, c, folderId), 201).source;
  const source = async (id: string): Promise<EventSourceView> => ok<EventSourceView>(await b.get(`${SOURCES}/${id}`));
  const sourceNamed = async (name: string): Promise<EventSourceView> => {
    const found = ok<EventSourceView[]>(await b.get(SOURCES)).find((x) => x.name === name);
    assert.ok(found !== undefined, `no source is named ${name}`);
    return found;
  };
  const patchSource = async (id: string, body: Record<string, unknown>): Promise<EventSourceView> => ok<EventSourceView>(await b.send("PATCH", `${SOURCES}/${id}`, body, ifMatch((await source(id)).version)));
  // Everything due in the background done: the syncs asked for, the events' evaluations and dispatches, and the office's
  // events handled.
  const settled = async (): Promise<void> => {
    await jobs.drained(30_000);
    await h.app.get(EventDispatcher).drained(20_000);
    await jobs.drained(30_000);
  };
  // A connection's watched folders read now, and what that started done.
  const synced = async (c: EmailConnectionView): Promise<void> => {
    await sync.syncConnection(accountId, c.id);
    await settled();
  };
  const eventsOf = async (sourceId: string): Promise<IncomingEventView[]> => ok<IncomingEventPage>(await b.get(`/api/automation/events?${new URLSearchParams({ sourceId, limit: "100" }).toString()}`)).items;
  const event = async (id: string): Promise<IncomingEventView> => ok<IncomingEventView>(await b.get(`/api/automation/events/${id}`));
  // The one event of a source for a message (by the provider's id for it).
  const eventOf = async (sourceId: string, messageId: string): Promise<IncomingEventView> => {
    const found = (await eventsOf(sourceId)).filter((e) => e.externalEventId === messageId);
    assert.equal(found.length, 1, `${messageId}: ${JSON.stringify(found)}`);
    return event((found[0] as IncomingEventView).id);
  };
  // A mail sent by Orbit Web from Ada's mailbox for Minh, written as a send that went out leaves it: its Message-ID.
  const sentMail = async (o: { depth: number; state?: string; thread?: string }): Promise<{ id: string; messageId: string }> => {
    const id = randomUUID();
    const messageId = `<${id}@contoso.example>`;
    const grantId = String((await h.sql("SELECT id FROM email.mailbox_grants WHERE account_id = $1 AND employee_id = $2 AND connection_id = $3 AND revoked_at IS NULL", [accountId, minh, ada.id]))[0]?.id);
    const state = o.state ?? "accepted_by_provider";
    const reply = o.thread !== undefined;
    await h.sql(
      `INSERT INTO email.outbound (id, account_id, connection_id, employee_id, grant_id, operation, original_message_id, in_reply_to, provider_thread_id, to_addresses, subject, body_text,
                                   content_digest, internet_message_id, causal_depth, state, accepted_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ARRAY['lin@fabrikam.example'], 'About the order', 'Thank you.', $10, $11, $12, $13, $14::timestamptz, now(), now())`,
      [id, accountId, ada.id, minh, grantId, reply ? "reply" : "send", reply ? "orig-1" : null, reply ? "<orig-1@fabrikam.example>" : null, o.thread ?? null, "a".repeat(64), messageId, o.depth, state, state === "accepted_by_provider" ? new Date().toISOString() : null],
    );
    return { id, messageId };
  };
  const syncState = async (c: EmailConnectionView, folderId: string): Promise<Record<string, unknown>> =>
    (await h.sql("SELECT cursor, wait_until, lease_until, lease_holder, failures, last_error, resyncs FROM email.sync_state WHERE account_id = $1 AND connection_id = $2 AND folder_id = $3", [accountId, c.id, folderId]))[0] as Record<string, unknown>;
  // Arrived in a mailbox's inbox now (Microsoft's or Gmail's), from a partner, with what its text says.
  const arrive = (provider: "microsoft" | "google", m: FakeMailbox, subject: string, more: Partial<FakeMessage> = {}): FakeMessage =>
    fake[provider].deliver(m.subject, { subject, from: { name: "Lin Partner", address: "lin@fabrikam.example" }, to: [who(m.mailbox)], body: { kind: "text", content: SECRET_TEXT }, ...more });

  before(async () => {
    h = await startHarness({ overrides: [[EMAIL_PROVIDERS, fake], [SANDBOX_PROVIDER, sandbox]], env: FAST });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    sync = h.app.get(MailSync);
    jobs = h.app.get(JobQueue);
    // The minute's tick is the test's to ask for: nothing reads a mailbox but what a test asks.
    await sync.onApplicationShutdown();
    connection = ok<{ connections: RuntimeConnection[] }>(await b.get("/api/connections")).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    await office(b, "Mail office");
    stranger = await h.as("mail-sync-stranger");
    await office(stranger, "Another office");
    hedy = await connect(stranger, "microsoft", HEDY);
    ada = await connect(b, "microsoft", ADA);
    lin = await connect(b, "google", LIN);
    kai = await connect(b, "google", KAI);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        await t.call("write_file", { path: "/output/report.md", content: "# Answered\n" });
        await t.call("submit_handoff", { summary: "Answered." });
      }),
    });
    support = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Support" }), 201).id;
    minh = await hire("Minh", support);
    an = await hire("An", support);
    await give(minh, ada, [MS.inbox]);
  });
  after(async () => h?.close());

  test("an email source watches one folder of a mailbox the account connected -- never its junk or its trash -- and takes what arrives from when it is made", async () => {
    const starts = fake.microsoft.calls.syncStart;
    // Another account's mailbox, a folder it does not have, its junk and its trash: refused, and nothing is made.
    const foreign = await watch("Hedy's inbox", hedy, MS.inbox);
    assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
    const unknown = await watch("Nowhere", ada, "AAMkAGNowhere=");
    assert.deepEqual([unknown.status, code(unknown)], [422, "folder_unknown"]);
    for (const folder of [MS.junk, MS.trash]) {
      const r = await watch("Set aside", ada, folder);
      assert.deepEqual([r.status, code(r)], [422, "folder_not_watchable"], folder);
    }
    const missing = await b.send("POST", SOURCES, { name: "No folder", kind: "email" });
    assert.equal(missing.status, 400, JSON.stringify(missing.body));
    const misplaced = await b.send("POST", SOURCES, { name: "A webhook", kind: "generic_webhook", mailbox: { connectionId: ada.id, folderId: MS.inbox } });
    assert.equal(misplaced.status, 400, JSON.stringify(misplaced.body));
    assert.equal(fake.microsoft.calls.syncStart, starts, "nothing refused asked where a sync would start");
    assert.equal(ok<EventSourceView[]>(await b.get(SOURCES)).filter((s) => s.kind === "email").length, 0);

    // A mail received a little before the source is made is not its own, nor one received long before.
    const earlier = arrive("microsoft", ADA, "Before the source", { receivedAt: new Date(Date.now() - 120_000).toISOString() });
    const made = ok<EventSourceWithSecret>(await watch("Ada's inbox", ada, MS.inbox), 201);
    assert.equal(made.secret, null, "an email source has no secret");
    const s = made.source;
    assert.deepEqual([s.kind, s.state, s.hookPath, s.settings.eventTypes], ["email", "active", null, ["MailReceived"]]);
    assert.deepEqual(s.mailbox, { connectionId: ada.id, provider: "microsoft", mailbox: ADA.mailbox, connectionState: "connected", folderId: MS.inbox, folderName: "Inbox", lastSyncedAt: null, failures: 0, lastError: null, resyncs: 0, passedOver: 0, lastPassedOver: null });
    const gmail = await newSource("Lin's inbox", lin, GM.inbox);
    // Gmail tells of a mail received an hour ago that comes into the folder now: received before the source was made.
    arrive("google", LIN, "Before Lin's source", { receivedAt: new Date(Date.now() - 3_600_000).toISOString() });
    await synced(ada);
    await synced(lin);
    assert.deepEqual(await eventsOf(s.id), [], "what arrived before the source was made is not its own");
    assert.deepEqual(await eventsOf(gmail.id), []);
    assert.ok((await source(s.id)).mailbox?.lastSyncedAt !== null, "read through");
    assert.ok(fake.microsoft.calls.arrival > 0 && earlier.id !== "", "Microsoft told of the mail received just before, and it was left");
    // The sources say where they stand to the owner, and to nobody else.
    assert.equal((await stranger.get(`${SOURCES}/${s.id}`)).status, 404);
  });

  test("a mail received while its source is being made is the source's: it takes mail from the moment its provider was asked where the folder's changes start", async () => {
    const ESCALATIONS = "AAMkAGEscalations=";
    fake.microsoft.mailbox(ADA.subject).folders.push({ id: ESCALATIONS, name: "Escalations", kind: "other" });
    const asked = fake.microsoft.calls.syncStart;
    const release = fake.microsoft.hold("syncStart");
    const making = watch("Ada's escalations", ada, ESCALATIONS);
    const during = await (async () => {
      try {
        await eventually(() => fake.microsoft.calls.syncStart, (n) => n > asked);
        // It arrives after the provider was asked where the folder's changes start, and before the source is written.
        return arrive("microsoft", ADA, "Arrived while the source was made", { folderIds: [ESCALATIONS], receivedAt: new Date().toISOString() });
      } finally {
        release();
      }
    })();
    const made = ok<EventSourceWithSecret>(await making, 201).source;
    await synced(ada);
    await eventOf(made.id, during.id);
    await patchSource(made.id, { state: "retired" });
  });

  test("a mail that arrives is one event of each source watching its folder -- what it is, never what it says -- however often its provider tells of it or whatever id it gives it", async () => {
    const inbox = await sourceNamed("Ada's inbox");
    const order = arrive("microsoft", ADA, "Order 42 is late", { to: [who(ADA.mailbox), who("kim@fabrikam.example")], cc: [who("bo@partners.example")], headers: { "in-reply-to": "<theirs@fabrikam.example>" } });
    const arrivals = fake.microsoft.calls.arrival;
    await synced(ada);
    const e = await eventOf(inbox.id, order.id);
    assert.deepEqual(
      [e.sourceKind, e.eventType, e.state, e.ignoredReason, e.causalDepth, e.occurredAt, e.correlationId],
      ["email", "MailReceived", "evaluated", null, 0, order.receivedAt, null],
    );
    const p = e.projection as Record<string, unknown>;
    assert.equal(p["message.id"], order.id);
    assert.equal(p["message.internetMessageId"], order.internetMessageId);
    assert.deepEqual([p.mailbox, p["folder.id"], p["folder.name"]], [ADA.mailbox, MS.inbox, "Inbox"]);
    assert.deepEqual([p["from.address"], p["from.name"], p["from.domain"]], ["lin@fabrikam.example", "Lin Partner", "fabrikam.example"]);
    assert.deepEqual(p["to.address"], [ADA.mailbox, "kim@fabrikam.example"]);
    assert.deepEqual(p["cc.address"], ["bo@partners.example"]);
    assert.deepEqual([p.subject, p.isReply, p.answersOwnMail, p.hasAttachments], ["Order 42 is late", true, false, false]);
    assert.equal(JSON.stringify(e).includes("Kestrel"), false, "nothing the mail's text says is a field of its event");
    assert.equal(fake.microsoft.calls.arrival - arrivals, 1, "one read of what the mail is");

    // A second source watching the same folder takes what arrives from when it is made: a mail then is each one's event.
    const also = await newSource("Ada's inbox, again", ada, MS.inbox);
    const second = arrive("microsoft", ADA, "Order 43 too");
    await synced(ada);
    const mine = await eventOf(inbox.id, second.id);
    const theirs = await eventOf(also.id, second.id);
    assert.notEqual(mine.id, theirs.id);
    assert.deepEqual((await eventsOf(also.id)).map((x) => x.externalEventId), [second.id], "nothing it was not made for");

    // Told of again, or given a new id with its Message-ID unchanged: the same mail, taken once.
    fake.microsoft.retell(ADA.subject, order.id);
    fake.microsoft.renumber(ADA.subject, second.id, "msg-renumbered-43");
    await synced(ada);
    assert.equal((await eventsOf(inbox.id)).length, 2);
    assert.equal((await eventsOf(also.id)).length, 1);
    // Moved out before Orbit Web read it, or gone: not the folder's mail.
    const moved = arrive("microsoft", ADA, "Filed away");
    fake.microsoft.move(ADA.subject, moved.id, ["AAMkAGArchive="]);
    const gone = arrive("microsoft", ADA, "Deleted at once");
    fake.microsoft.remove(ADA.subject, gone.id);
    await synced(ada);
    assert.equal((await eventsOf(inbox.id)).length, 2);
    await patchSource(also.id, { state: "retired" });
  });

  test("a mail starts nothing -- kept ignored, so it is seen -- when the mailbox or Orbit Web sent it, when a machine did, or when work it started would be too deep; one that answers Orbit Web's mail is one step deeper", async () => {
    const inbox = await sourceNamed("Ada's inbox");
    const shallow = await sentMail({ depth: 1 });
    const deep = await sentMail({ depth: 3 });
    await sentMail({ depth: 2, thread: "conv-7" });
    // A reply nobody handed over went into no thread: a mail in that thread answers nothing of Orbit Web's.
    await sentMail({ depth: 3, thread: "conv-8", state: "draft" });
    const mails = {
      self: arrive("microsoft", ADA, "Note to self", { from: who("ADA@contoso.example") }),
      ours: arrive("microsoft", ADA, "Copy of ours", { headers: { "x-orbit-web-outbound": shallow.id, "auto-submitted": "auto-generated" } }),
      another: arrive("microsoft", ADA, "Another installation's", { headers: { "x-orbit-web-outbound": randomUUID() } }),
      away: arrive("microsoft", ADA, "Out of office", { headers: { "auto-submitted": "auto-replied" } }),
      bulk: arrive("microsoft", ADA, "Newsletter", { headers: { precedence: "bulk" } }),
      answer: arrive("microsoft", ADA, "Re: About the order", { headers: { "in-reply-to": shallow.messageId } }),
      referenced: arrive("microsoft", ADA, "Re: Re: About the order", { headers: { "in-reply-to": "<theirs@fabrikam.example>", references: `${shallow.messageId} <theirs@fabrikam.example>` } }),
      tooDeep: arrive("microsoft", ADA, "Re: once more", { headers: { "in-reply-to": deep.messageId } }),
      inThread: arrive("microsoft", ADA, "Re: in the thread", { threadId: "conv-7" }),
      unsentThread: arrive("microsoft", ADA, "Re: a thread never sent", { threadId: "conv-8" }),
      person: arrive("microsoft", ADA, "A question", { headers: { "auto-submitted": "no" } }),
    };
    await synced(ada);
    const seen = async (m: FakeMessage): Promise<[string, string | null, number]> => {
      const e = await eventOf(inbox.id, m.id);
      return [e.state, e.ignoredReason, e.causalDepth];
    };
    assert.deepEqual(await seen(mails.self), ["ignored", "own_mail", 0]);
    assert.deepEqual(await seen(mails.ours), ["ignored", "own_mail", 0]);
    assert.deepEqual(await seen(mails.another), ["ignored", "auto_reply", 0]);
    assert.deepEqual(await seen(mails.away), ["ignored", "auto_reply", 0]);
    assert.deepEqual(await seen(mails.bulk), ["ignored", "auto_reply", 0]);
    assert.deepEqual(await seen(mails.answer), ["evaluated", null, 2]);
    assert.deepEqual(await seen(mails.referenced), ["evaluated", null, 2]);
    assert.deepEqual(await seen(mails.tooDeep), ["ignored", "too_deep", 4]);
    assert.deepEqual(await seen(mails.inThread), ["evaluated", null, 3]);
    assert.deepEqual(await seen(mails.unsentThread), ["evaluated", null, 0]);
    assert.deepEqual(await seen(mails.person), ["evaluated", null, 0]);
    assert.equal(((await eventOf(inbox.id, mails.answer.id)).projection as Record<string, unknown>).answersOwnMail, true);

    // A paused source keeps what arrives ignored; active again, it takes what arrives then.
    await patchSource(inbox.id, { state: "paused" });
    const paused = arrive("microsoft", ADA, "While paused");
    await synced(ada);
    assert.deepEqual(await seen(paused), ["ignored", "source_paused", 0]);
    await patchSource(inbox.id, { state: "active" });
    const resumed = arrive("microsoft", ADA, "After the pause");
    await synced(ada);
    assert.deepEqual(await seen(resumed), ["evaluated", null, 0]);
  });

  test("a provider that lost its place is read again from shortly before the last mail taken -- each mail still once, the folder counting it", async () => {
    const gmail = await sourceNamed("Lin's inbox");
    const first = arrive("google", LIN, "First");
    await synced(lin);
    assert.deepEqual((await eventsOf(gmail.id)).map((e) => e.externalEventId), [first.id]);

    fake.google.expireCursors(LIN.subject);
    const second = arrive("google", LIN, "Second");
    const third = arrive("google", LIN, "Third");
    const lists = fake.google.calls.list;
    await synced(lin);
    assert.ok(fake.google.calls.list > lists, "the folder's newest mail listed");
    assert.deepEqual((await eventsOf(gmail.id)).map((e) => e.externalEventId).sort(), [first.id, second.id, third.id].sort(), "each mail once");
    const view = (await source(gmail.id)).mailbox;
    assert.deepEqual([view?.resyncs, view?.failures, view?.lastError], [1, 0, null]);

    // From its new place on, what arrives is read as before.
    const fourth = arrive("google", LIN, "Fourth");
    await synced(lin);
    assert.equal((await eventsOf(gmail.id)).length, 4);
    await eventOf(gmail.id, fourth.id);
    assert.equal((await source(gmail.id)).mailbox?.resyncs, 1);

    // Microsoft's too: a delta link it no longer knows.
    const inbox = await sourceNamed("Ada's inbox");
    const had = (await eventsOf(inbox.id)).length;
    fake.microsoft.expireCursors(ADA.subject);
    const later = arrive("microsoft", ADA, "After Microsoft lost its place");
    await synced(ada);
    await eventOf(inbox.id, later.id);
    assert.equal((await eventsOf(inbox.id)).length, had + 1, "nothing taken twice");
    assert.equal((await source(inbox.id)).mailbox?.resyncs, 1);
  });

  test("a mail its provider will not give, or keeps failing to give, is passed over -- counted and said -- and never holds up the mail after it", async () => {
    const inbox = await sourceNamed("Ada's inbox");
    const view = async (id: string) => (await source(id)).mailbox;
    // Refused (its answer larger than Orbit Web reads, say): passed over at once, and the mail after it read.
    const huge = arrive("microsoft", ADA, "Headers nobody can read");
    fake.microsoft.unreadable.set(huge.id, new EmailProviderError("refused", "Reading the mail that arrived: Microsoft Graph's answer is larger than Orbit Web reads"));
    const following = arrive("microsoft", ADA, "The mail after it");
    await synced(ada);
    await eventOf(inbox.id, following.id);
    assert.deepEqual((await eventsOf(inbox.id)).filter((e) => e.externalEventId === huge.id), [], "a mail that could not be read is no event");
    const passed = await view(inbox.id);
    assert.deepEqual([passed?.failures, passed?.lastError, passed?.passedOver, passed?.lastPassedOver], [0, null, 1, "Reading the mail that arrived: Microsoft Graph's answer is larger than Orbit Web reads"]);

    // Failing on the provider's side, once: the folder waits for it (it may come back), and reads it the next time.
    const flaky = arrive("microsoft", ADA, "Failing once");
    const behindFlaky = arrive("microsoft", ADA, "Behind the one failing once");
    fake.microsoft.next.arrival = new EmailProviderError("unavailable", "Reading the mail that arrived: Microsoft Graph failed (502)");
    await synced(ada);
    assert.equal((await view(inbox.id))?.failures, 1);
    assert.deepEqual((await eventsOf(inbox.id)).filter((e) => e.externalEventId === behindFlaky.id), [], "nothing after it is taken before it");
    await synced(ada);
    await eventOf(inbox.id, flaky.id);
    await eventOf(inbox.id, behindFlaky.id);

    // ... and one that keeps failing is passed over after so many runs in a row: the mail behind it is not held up for ever.
    const broken = arrive("microsoft", ADA, "Failing for good");
    fake.microsoft.unreadable.set(broken.id, new EmailProviderError("unavailable", "Reading the mail that arrived: Microsoft Graph failed (500)"));
    const behind = arrive("microsoft", ADA, "Behind the broken one");
    for (let run = 1; run < UNREADABLE_RUNS; run += 1) {
      await synced(ada);
      assert.equal((await view(inbox.id))?.failures, run);
      assert.deepEqual((await eventsOf(inbox.id)).filter((e) => e.externalEventId === behind.id), [], `run ${run}`);
    }
    await synced(ada);
    await eventOf(inbox.id, behind.id);
    assert.deepEqual((await eventsOf(inbox.id)).filter((e) => e.externalEventId === broken.id), []);
    const over = await view(inbox.id);
    assert.deepEqual([over?.failures, over?.lastError, over?.passedOver, over?.lastPassedOver], [0, null, 2, "Reading the mail that arrived: Microsoft Graph failed (500)"]);
    // The one that failed once was read, not passed over.
    await eventOf(inbox.id, flaky.id);

    // After its provider lost its place, the mail read again: one it will not give is passed over there too.
    const gmail = await sourceNamed("Lin's inbox");
    const resyncs = (await view(gmail.id))?.resyncs ?? 0;
    fake.google.expireCursors(LIN.subject);
    const bad = arrive("google", LIN, "Unreadable after a resync");
    fake.google.unreadable.set(bad.id, new EmailProviderError("refused", "Reading the mail that arrived: Gmail refused it (400, invalidArgument)"));
    const good = arrive("google", LIN, "Readable after a resync");
    await synced(lin);
    await eventOf(gmail.id, good.id);
    const read = await view(gmail.id);
    assert.deepEqual([read?.resyncs, read?.failures, read?.passedOver], [resyncs + 1, 0, 1]);
    const next = arrive("google", LIN, "From its new place on");
    await synced(lin);
    await eventOf(gmail.id, next.id);
  });

  test("a provider that asks Orbit Web to wait is waited out; a failure is counted and said, and cleared by the next read; one sync reads a folder at a time", async () => {
    const kaiInbox = await newSource("Kai's inbox", kai, GM.inbox);
    const count = async (): Promise<number> => (await eventsOf(kaiInbox.id)).length;
    // Throttled: counted and said, and none of the mailbox's folders is read before the provider's time.
    fake.google.next.changes = new EmailProviderError("throttled", "Reading what arrived in the folder: the provider asked to wait (429)", 120_000);
    await synced(kai);
    let view = (await source(kaiInbox.id)).mailbox;
    assert.deepEqual([view?.failures, view?.lastError], [1, "Reading what arrived in the folder: the provider asked to wait (429)"]);
    const waitUntil = Date.parse(String((await syncState(kai, GM.inbox)).wait_until));
    assert.ok(waitUntil > Date.now() + 60_000, "waited out for as long as it asked");
    const waited = arrive("google", KAI, "While waiting");
    const asked = fake.google.calls.changes;
    await synced(kai);
    assert.equal(fake.google.calls.changes, asked, "nothing read while it waits");
    assert.equal(await count(), 0);
    await h.sql("UPDATE email.sync_state SET wait_until = now() - interval '1 second' WHERE account_id = $1 AND connection_id = $2", [accountId, kai.id]);
    await synced(kai);
    await eventOf(kaiInbox.id, waited.id);
    view = (await source(kaiInbox.id)).mailbox;
    assert.deepEqual([view?.failures, view?.lastError], [0, null], "read again, the trouble cleared");

    // Unavailable: counted, and read the next time.
    fake.google.next.changes = new EmailProviderError("unavailable", "Reading what arrived in the folder: the provider is unavailable (503)");
    const unavailable = arrive("google", KAI, "While unavailable");
    await synced(kai);
    assert.equal((await source(kaiInbox.id)).mailbox?.failures, 1);
    await synced(kai);
    await eventOf(kaiInbox.id, unavailable.id);
    assert.equal((await source(kaiInbox.id)).mailbox?.failures, 0);

    // Another sync holds the folder: this one reads nothing of it.
    await h.sql("UPDATE email.sync_state SET lease_until = now() + interval '1 minute', lease_holder = $3 WHERE account_id = $1 AND connection_id = $2", [accountId, kai.id, randomUUID()]);
    const held = arrive("google", KAI, "While another sync reads");
    const reads = fake.google.calls.changes;
    await synced(kai);
    assert.equal(fake.google.calls.changes, reads);
    assert.equal(await count(), 2);
    await h.sql("UPDATE email.sync_state SET lease_until = NULL, lease_holder = NULL WHERE account_id = $1 AND connection_id = $2", [accountId, kai.id]);
    // Two at once: one reads, each mail once.
    const twin = arrive("google", KAI, "Read by one of two");
    const arrivals = fake.google.calls.arrival;
    await Promise.all([sync.syncConnection(accountId, kai.id), sync.syncConnection(accountId, kai.id)]);
    await settled();
    assert.equal(fake.google.calls.arrival - arrivals, 2, "each mail read once");
    await eventOf(kaiInbox.id, held.id);
    await eventOf(kaiInbox.id, twin.id);
    assert.deepEqual([(await syncState(kai, GM.inbox)).lease_holder, (await syncState(kai, GM.inbox)).lease_until], [null, null], "nothing held once read");
  });

  test("a tick asks for one sync a minute of each connection whose folders sources watch, while its mailbox works -- and a disconnected mailbox is read no more", async () => {
      const keys = (at: string): string[] => [ada, lin, kai].map((c) => `${c.id}:${at}`);
    assert.equal(await sync.tick(new Date("2031-01-01T10:00:15Z")), 3, "Ada's, Lin's and Kai's -- another account's mailbox no source watches is not asked for");
    assert.deepEqual([...(await jobs.byKeys(accountId, SYNC_JOB, keys("2031-01-01T10:00"))).keys()].sort(), keys("2031-01-01T10:00").sort());
    assert.equal(await sync.tick(new Date("2031-01-01T10:00:45Z")), 0, "once a minute");
    assert.equal(await sync.tick(new Date("2031-01-01T10:01:05Z")), 3, "and again the next");
    await settled();

    // A mailbox whose every source is retired is not asked for; nor is one disconnected -- its sources say so, and
    // nothing reads it.
    const kaiInbox = await sourceNamed("Kai's inbox");
    await patchSource(kaiInbox.id, { state: "retired" });
    await sync.tick(new Date("2031-01-01T10:02:05Z"));
    assert.deepEqual([...(await jobs.byKeys(accountId, SYNC_JOB, [`${kai.id}:2031-01-01T10:02`])).keys()], []);
    const gmail = await sourceNamed("Lin's inbox");
    const current = ok<EmailConnectionView>(await b.get(`/api/email/connections/${lin.id}`));
    ok(await b.send("POST", `/api/email/connections/${lin.id}/disconnect`, {}, ifMatch(current.version)));
    await sync.tick(new Date("2031-01-01T10:03:05Z"));
    assert.deepEqual([...(await jobs.byKeys(accountId, SYNC_JOB, [`${lin.id}:2031-01-01T10:03`])).keys()], []);
    const calls = fake.google.calls.changes;
    arrive("google", LIN, "After the disconnect");
    await synced(lin);
    assert.equal(fake.google.calls.changes, calls, "a disconnected mailbox is read no more");
    assert.equal((await source(gmail.id)).mailbox?.connectionState, "disconnected");
    await settled();
  });

  test("work a rule of an email source starts goes to one employee by name who may read its folder -- held to it when the rule is written, when the work starts and when its approval is spent", async () => {
    const inbox = await sourceNamed("Ada's inbox");
    const template = async (name: string, target: Record<string, unknown>): Promise<MissionTemplateView> =>
      ok<MissionTemplateView>(
        await b.send("POST", "/api/automation/templates", { name, document: { title: `${name} (from mail)`, goal: "Answer the mail named in the request.", target, deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Answers it"], inputSchema: MAIL_INPUT } }),
        201,
      );
    const toMinh = await template("Mail for Minh", { kind: "employee", employeeId: minh });
    const toAn = await template("Mail for An", { kind: "employee", employeeId: an });
    const toSupport = await template("Mail for Support", { kind: "department", departmentId: support });
    const toCeo = await template("Mail for the CEO", { kind: "ceo" });
    const grant = ok<AutomationGrantView>(
      await b.send("POST", "/api/automation/grants", {
        name: "Mail intake",
        scope: { sourceIds: [inbox.id], templateIds: [toMinh.id, toAn.id, toSupport.id, toCeo.id], departmentIds: [support], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } },
        expiresInDays: null,
      }),
      201,
    );
    const document = (t: MissionTemplateView) => ({
      sourceId: inbox.id,
      eventTypes: ["MailReceived"],
      conditions: { all: [{ field: "from.domain", op: "eq", value: "fabrikam.example" }] },
      templateId: t.id,
      templateRevision: t.revision,
      input: { subject: { from: "subject" }, sender: { from: "from.address" } },
      grantId: grant.id,
      cooldownSeconds: 0,
    });
    const rule = (name: string, t: MissionTemplateView): Promise<Reply> => b.send("POST", RULES, { name, state: "enabled", document: document(t) });

    // Written: a department's work, the CEO's, and an employee who may not read the folder are refused -- each saying why.
    const department = await rule("To Support", toSupport);
    assert.deepEqual([department.status, code(department)], [422, "email_target_not_employee"]);
    assert.match(message(department), /goes to one employee by name/);
    const ceo = await rule("To the CEO", toCeo);
    assert.deepEqual([ceo.status, code(ceo)], [422, "department_not_granted"]);
    const ungranted = await rule("To An", toAn);
    assert.deepEqual([ungranted.status, code(ungranted)], [422, "mailbox_not_granted"]);
    assert.match(message(ungranted), /may not read "Inbox" of ada@contoso\.example/);
    const simulated = ok<RuleSimulation>(await b.send("POST", `${RULES}/simulate`, { document: document(toAn), event: { type: "MailReceived", payload: { from: { domain: "fabrikam.example", address: "lin@fabrikam.example" }, subject: "Hi" } } }));
    assert.ok(simulated.blockers.some((x) => x.includes('may not read "Inbox"')), JSON.stringify(simulated.blockers));
    assert.equal(ok<RuleSimulation>(await b.send("POST", `${RULES}/simulate`, { document: document(toMinh), event: { type: "MailReceived", payload: { from: { domain: "fabrikam.example", address: "lin@fabrikam.example" }, subject: "Hi" } } })).blockers.length, 0);
    const forMinh = ok<TriggerRuleView>(await rule("To Minh", toMinh), 201);

    const executionsOf = async (): Promise<TriggerExecutionView[]> => ok<TriggerExecutionPage>(await b.get(`/api/automation/executions?${new URLSearchParams({ ruleId: forMinh.id, limit: "100" }).toString()}`)).items;
    const executionOf = async (eventId: string): Promise<TriggerExecutionView> => {
      const found = (await executionsOf()).filter((x) => x.eventId === eventId);
      assert.equal(found.length, 1, JSON.stringify(found));
      return found[0] as TriggerExecutionView;
    };
    const mailFor = async (subject: string): Promise<TriggerExecutionView> => {
      const m = arrive("microsoft", ADA, subject);
      await synced(ada);
      return executionOf((await eventOf(inbox.id, m.id)).id);
    };

    // Started: the mission is Minh's, made by the automation under its grant, its input what the mail is.
    const started = await mailFor("Please call back");
    assert.deepEqual([started.state, started.departmentId], ["started", support]);
    const m = ok<MissionDetail>(await b.get(`/api/missions/${started.missionId}`));
    assert.deepEqual([m.title, m.createdBy, m.origin.kind, m.assignments.find((a) => a.parentId === null)?.employeeId], ["Mail for Minh (from mail)", `system:automation:${grant.id}`, "trigger", minh]);
    assert.equal(JSON.stringify(m).includes("Kestrel"), false, "nothing the mail's text says is a word of the mission");

    // Minh may no longer read the folder: what arrives then starts nothing, saying why; the rule is not taken up again
    // until Minh may.
    await takeBack(minh, ada);
    const refused = await mailFor("Please call back again");
    assert.deepEqual([refused.state, refused.reason?.code, refused.missionId], ["refused", "mailbox_not_granted", null]);
    assert.match(refused.reason?.message ?? "", /may not read "Inbox" of ada@contoso\.example/);
    const disabled = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${forMinh.id}`, { state: "disabled" }, ifMatch(forMinh.version)));
    const again = await b.send("PATCH", `${RULES}/${forMinh.id}`, { state: "enabled" }, ifMatch(disabled.version));
    assert.deepEqual([again.status, code(again)], [422, "mailbox_not_granted"]);
    await give(minh, ada, [MS.inbox]);
    const enabled = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${forMinh.id}`, { state: "enabled" }, ifMatch(disabled.version)));
    assert.equal(enabled.state, "enabled");

    // Asked of the owner: an approval spent only while Minh may still read the folder.
    const publish = async (effect: "allow" | "require_approval"): Promise<void> => {
      const drafted = await b.send("POST", "/api/governance/revisions", {});
      assert.ok(drafted.status === 200 || drafted.status === 201, JSON.stringify(drafted.body));
      const draft = drafted.body as RevisionView;
      const doc = draft.document as Constitution;
      const edited: Constitution = { ...doc, rules: doc.rules.map((r) => (r.action === "automation.execute" ? { ...r, effect } : r)) };
      ok<RevisionView>(await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
      const read = ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`));
      ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
    };
    await publish("require_approval");
    try {
      const waiting = await mailFor("Approve me");
      assert.equal(waiting.state, "awaiting_approval");
      const approval = ok<ApprovalView>(await b.get(`/api/governance/approvals/${waiting.approvalId}`));
      await takeBack(minh, ada);
      const notNow = await b.send("POST", `/api/governance/approvals/${waiting.approvalId}/grant`, { fingerprint: approval.fingerprint });
      assert.deepEqual([notNow.status, code(notNow)], [409, "action_not_current"]);
      assert.equal(ok<TriggerExecutionView>(await b.get(`/api/automation/executions/${waiting.id}`)).state, "awaiting_approval", "it waits, its approval unspent");
      await give(minh, ada, [MS.inbox]);
      ok(await b.send("POST", `/api/governance/approvals/${waiting.approvalId}/execute`));
      assert.equal(ok<TriggerExecutionView>(await b.get(`/api/automation/executions/${waiting.id}`)).state, "started");
    } finally {
      await publish("allow");
    }
    await settled();
    // Nothing of any of it is another account's.
    assert.equal((await stranger.get(`/api/automation/events/${started.eventId}`)).status, 404);
    assert.deepEqual((await executionsOf()).map((x) => x.state).sort(), ["refused", "started", "started"]);
  });
});
