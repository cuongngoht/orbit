// A DEPARTMENT'S MAILBOXES (0.8.2), end to end through HTTP on PostgreSQL with a fake Microsoft-like provider: a person
// lets a department's members read chosen folders of one of the account's mailboxes -- configured once, on the
// department, and read live: every member reads through the department's grant at once (a new one included), nothing
// is written for any employee, and nobody outside it reads anything. A member's own grant takes the department's place,
// folder for folder; its own mailbox rule only ever restricts (READ_ONLY reads, never replies); the company's ceiling
// caps every grant, and closed (No access) it is closed to everybody, whatever a grant says. A transfer takes the
// department's mailboxes away at once; another account reads and changes none of it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type Department, type DepartmentAccess, type EffectiveAccessView, type EmailConnectionView, type EmployeeAccess, type EmployeeDetail, type RuntimeConnection, type StartedEmailSignIn } from "@orbit-web/contracts";
import { EMAIL_PROVIDERS } from "../../src/contexts/email/application/email-provider.port.js";
import { ReadableMailboxes } from "../../src/contexts/email/application/readable-mailboxes.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { AccessHooks, type AccessChange } from "../../src/modules/governance/access-hooks.js";
import { FAKE_FOLDERS, FakeEmail, type FakeMailbox } from "../../src/testing/fake-email.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const MS = FAKE_FOLDERS.microsoft;
const CUSTOMERS = "AAMkAGCustomers=";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const mailbox = (subject: string, address: string): FakeMailbox => ({ subject, mailbox: address, displayName: null });
const ADA = mailbox("ms-ada", "ada@contoso.example");
// A mailbox whose sign-in sends too.
const IDA = mailbox("ms-ida", "ida@contoso.example");

describe("a department's members read the account's mailboxes its grant names, unless their own grant says otherwise", () => {
  const fake = new FakeEmail();
  let h: Harness;
  let b: Browser;
  let stranger: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  let ada: EmailConnectionView;
  let ida: EmailConnectionView;
  const dept: Record<string, Department> = {};
  const ids: Record<string, string> = {};
  const told: AccessChange[] = [];

  const ok = <T>(r: Reply, status = 200): T => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  const connect = async (who: FakeMailbox, send: boolean): Promise<EmailConnectionView> => {
    const s = ok<StartedEmailSignIn>(await b.send("POST", "/api/email/sign-ins", { provider: "microsoft", ...(send ? { send: true } : {}) }), 201);
    return ok<EmailConnectionView>(await b.send("POST", "/api/email/sign-ins/finish", fake.microsoft.signIn(s.authorizationUrl, who)));
  };
  const hire = async (name: string, departmentId: string): Promise<string> => {
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const r = await b.send("POST", "/api/employees", {
      name,
      departmentId,
      profile: { title: "Assistant", duties: "Reads the mail it is let read.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    ids[name] = ok<EmployeeDetail>(r, 201).id;
    return ids[name] as string;
  };
  const accessOf = async (name: string): Promise<EmployeeAccess> => ok<EmployeeAccess>(await b.get(`/api/employees/${ids[name]}/access`));
  // What one employee holds of one mailbox: [mode, the layer that decided it].
  const held = async (name: string, c: EmailConnectionView): Promise<[string, string]> => {
    const e = (await accessOf(name)).effective.find((x) => x.kind === "mailbox" && x.resourceId === c.id) as EffectiveAccessView;
    assert.ok(e !== undefined, `${c.mailbox} is not among what ${name} may hold`);
    return [e.mode, e.decidedBy];
  };
  // What the mailbox tools read for an employee now: each mailbox, the folders, whether it may reply or send.
  const reads = async (name: string): Promise<[string, string[], boolean, boolean][]> =>
    (await h.app.get(ReadableMailboxes).readable(accountId, ids[name] as string)).map((g) => [g.connectionId, g.folders.map((f) => f.id).sort(), g.reply, g.send] as [string, string[], boolean, boolean]).sort((x, y) => x[0].localeCompare(y[0]));
  const letDepartment = (name: string, c: EmailConnectionView, folders: string[], more: Record<string, unknown> = {}) => b.send("PUT", `/api/departments/${dept[name]?.id}/access`, { mailboxes: [{ connectionId: c.id, enabled: true, folders, ...more }] });
  const ownGrants = async (): Promise<number> => Number((await h.sql("SELECT count(*)::int AS n FROM email.mailbox_grants WHERE account_id = $1 AND employee_id IS NOT NULL AND revoked_at IS NULL", [accountId]))[0]?.n ?? 0);

  before(async () => {
    h = await startHarness({ overrides: [[EMAIL_PROVIDERS, fake], [SANDBOX_PROVIDER, new FakeSandboxProvider()]] });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    ok(await b.send("POST", "/api/office/setup", { name: "Mailroom Co" }));
    stranger = await h.as("department-mailboxes-stranger");
    ok(await stranger.send("POST", "/api/office/setup", { name: "Another office" }));
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    ada = await connect(ADA, false);
    ida = await connect(IDA, true);
    fake.microsoft.mailbox(ADA.subject).folders.push({ id: CUSTOMERS, name: "Inbox/Customers", kind: "other" });
    for (const name of ["Support", "Sales"]) dept[name] = ok<Department>(await b.send("POST", "/api/office/departments", { name }), 201);
    await hire("Minh", dept.Support?.id as string);
    await hire("An", dept.Support?.id as string);
    await hire("Lan", dept.Sales?.id as string);
    h.app.get(AccessHooks).on((account, change) => void (account === accountId && told.push(change)));
  });
  after(async () => h?.close());

  test("a department's grant reaches every member at once -- a new one included -- writes nothing for any of them, and reaches nobody else", async () => {
    assert.deepEqual(await held("Minh", ada), ["NO_ACCESS", "company_default"], "connecting a mailbox lets nobody read it");
    const given = ok<DepartmentAccess>(await letDepartment("Support", ada, [MS.inbox]));
    const view = given.mailboxes.find((m) => m.connectionId === ada.id);
    assert.deepEqual([view?.enabled, view?.folders], [true, [{ id: MS.inbox, name: "Inbox" }]]);
    assert.deepEqual(await held("Minh", ada), ["READ_ONLY", "department"]);
    assert.deepEqual(await held("An", ada), ["READ_ONLY", "department"]);
    assert.deepEqual(await reads("Minh"), [[ada.id, [MS.inbox], false, false]]);
    assert.equal(await h.app.get(ReadableMailboxes).mayRead(accountId, ids.Minh as string, ada.id, CUSTOMERS), false, "only the folders the grant names");
    // Nothing is copied into the employees: the department's grant is read live.
    assert.equal(await ownGrants(), 0);
    // Sales is not Support.
    assert.deepEqual(await held("Lan", ada), ["NO_ACCESS", "company_default"]);
    assert.deepEqual(await reads("Lan"), []);
    await eventually(async () => told, (x) => x.some((c) => c.departmentId === dept.Support?.id));
    // A new member reads it at once.
    await hire("Vy", dept.Support?.id as string);
    assert.deepEqual(await held("Vy", ada), ["READ_ONLY", "department"]);
    assert.deepEqual(await reads("Vy"), [[ada.id, [MS.inbox], false, false]]);
  });

  test("a member's own grant takes the department's place, folder for folder -- and its own rule only ever restricts", async () => {
    // An reads its own folder instead of the department's.
    ok(await b.send("PUT", `/api/employees/${ids.An}/access`, { mailboxes: [{ connectionId: ada.id, enabled: true, folders: [CUSTOMERS] }] }));
    assert.deepEqual(await held("An", ada), ["READ_ONLY", "employee"]);
    assert.deepEqual(await reads("An"), [[ada.id, [CUSTOMERS], false, false]]);
    assert.equal(await h.app.get(ReadableMailboxes).mayRead(accountId, ids.An as string, ada.id, MS.inbox), false, "the department's folder is not An's now");
    assert.deepEqual(await reads("Minh"), [[ada.id, [MS.inbox], false, false]], "the other members are as they were");
    // On a mailbox whose sign-in sends: the department's grant lets its members reply, to the addresses it names.
    ok(await letDepartment("Support", ida, [MS.inbox], { reply: true, recipients: ["@contoso.example"] }));
    assert.deepEqual(await held("Minh", ida), ["READ_WRITE", "department"]);
    assert.deepEqual((await reads("Minh")).find((r) => r[0] === ida.id), [ida.id, [MS.inbox], true, false]);
    // Minh's own rule restricts it to reading: it reads, and never replies.
    ok(await b.send("PUT", `/api/employees/${ids.Minh}/access`, { rules: [{ kind: "mailbox", resourceId: ida.id, mode: "READ_ONLY" }] }));
    assert.deepEqual(await held("Minh", ida), ["READ_ONLY", "employee"]);
    assert.deepEqual((await reads("Minh")).find((r) => r[0] === ida.id), [ida.id, [MS.inbox], false, false]);
    // And No access takes the mailbox from it, whatever its department lets.
    ok(await b.send("PUT", `/api/employees/${ids.Minh}/access`, { rules: [{ kind: "mailbox", resourceId: ada.id, mode: "NO_ACCESS" }] }));
    assert.deepEqual(await held("Minh", ada), ["NO_ACCESS", "employee"]);
    assert.equal((await reads("Minh")).some((r) => r[0] === ada.id), false);
    assert.deepEqual(await held("Vy", ada), ["READ_ONLY", "department"], "a member's restriction is its own");
    // A mailbox rule of an employee never opens anything: only a grant lets a mailbox be read.
    const refused = await b.send("PUT", `/api/employees/${ids.Lan}/access`, { rules: [{ kind: "mailbox", resourceId: ada.id, mode: "READ_WRITE" }] });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.match(JSON.stringify(refused.body), /an employee sets a mailbox to INHERIT, NO_ACCESS, READ_ONLY/);
    assert.deepEqual(await held("Lan", ada), ["NO_ACCESS", "company_default"]);
  });

  test("the company's ceiling caps every grant, and closed it is closed to everybody -- opened again, the grants apply as they were", async () => {
    ok(await b.send("PUT", "/api/company/access", { rules: [{ kind: "mailbox", resourceId: ida.id, mode: "NO_ACCESS", ceiling: "READ_ONLY" }] }));
    assert.deepEqual(await held("Vy", ida), ["READ_ONLY", "company_ceiling"]);
    assert.deepEqual((await reads("Vy")).find((r) => r[0] === ida.id), [ida.id, [MS.inbox], false, false], "capped at reading: no reply");
    ok(await b.send("PUT", "/api/company/access", { rules: [{ kind: "mailbox", resourceId: ada.id, mode: "NO_ACCESS", ceiling: "NO_ACCESS" }] }));
    for (const name of ["An", "Vy"]) assert.deepEqual(await held(name, ada), ["NO_ACCESS", "company_mandatory"]);
    assert.equal((await reads("An")).some((r) => r[0] === ada.id), false, "An's own grant gives nothing either");
    // Nothing below opens it: a grant given meanwhile is kept, and reads nothing.
    ok(await letDepartment("Sales", ada, [MS.inbox]));
    assert.deepEqual(await held("Lan", ada), ["NO_ACCESS", "company_mandatory"]);
    // Opened again: the grants apply as they were, nothing having been rewritten.
    ok(await b.send("PUT", "/api/company/access", { rules: [{ kind: "mailbox", resourceId: ada.id, mode: "NO_ACCESS", ceiling: "READ_WRITE" }, { kind: "mailbox", resourceId: ida.id, mode: "NO_ACCESS", ceiling: "READ_WRITE" }] }));
    assert.deepEqual(await held("An", ada), ["READ_ONLY", "employee"]);
    assert.deepEqual(await held("Lan", ada), ["READ_ONLY", "department"]);
    assert.deepEqual(await held("Vy", ida), ["READ_WRITE", "department"]);
  });

  test("a transfer takes the department's mailboxes away at once, and its new department's apply", async () => {
    const vy = ok<EmployeeDetail>(await b.get(`/api/employees/${ids.Vy}`));
    ok(await b.send("POST", `/api/employees/${ids.Vy}/department`, { departmentId: dept.Sales?.id }, ifMatch(vy.version)));
    assert.deepEqual(await held("Vy", ida), ["NO_ACCESS", "company_default"], "Support's mailbox left with it");
    assert.deepEqual(await held("Vy", ada), ["READ_ONLY", "department"], "Sales' applies");
    assert.deepEqual(await reads("Vy"), [[ada.id, [MS.inbox], false, false]]);
    await eventually(async () => told, (x) => x.some((c) => c.employeeId === ids.Vy && c.cause === "the employee moved to another department"));
  });

  test("another account reads and changes none of it", async () => {
    const path = `/api/departments/${dept.Support?.id}/access`;
    assert.equal((await stranger.get(path)).status, 404);
    const before = await h.sql("SELECT id, revoked_at FROM email.mailbox_grants WHERE account_id = $1 ORDER BY id", [accountId]);
    assert.equal((await stranger.send("PUT", path, { mailboxes: [{ connectionId: ada.id, enabled: false }] })).status, 404);
    assert.deepEqual(await h.sql("SELECT id, revoked_at FROM email.mailbox_grants WHERE account_id = $1 ORDER BY id", [accountId]), before);
  });
});
