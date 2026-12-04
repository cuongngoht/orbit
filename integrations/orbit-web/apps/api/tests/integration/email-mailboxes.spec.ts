// WHAT AN EMPLOYEE MAY READ OF THE ACCOUNT'S MAILBOXES (0.8.2), end to end through HTTP on PostgreSQL with fake
// Microsoft- and Google-like providers: connecting a mailbox lets no employee read it; a person of the account lets one
// employee read chosen folders (Outlook) or labels (Gmail) -- as the provider lists them now, never junk or trash -- and
// their attachments, for a while or until it is taken back; a mailbox and an employee are only ever the account's own;
// each change is the account policy's to allow, written with its record naming the employee or not at all (with every
// other part of the change), and told once committed to whoever keeps live attempts honest; a change keeps the history
// of what was given; a provider's trouble refuses the change and writes nothing; an employee who left is let read
// nothing; one employee's changes are made one at a time; a disconnect under way refuses a change made meanwhile, and
// one done takes back every grant on its mailbox, each with its record; and no answer holds what a provider handed out.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type EmailConnectionView, type EmployeeAccess, type EmployeeDetail, type MailboxFoldersView, type MailboxGrantView, type RevisionView, type RuntimeConnection, type StartedEmailSignIn } from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { EMAIL_PROVIDERS, EmailProviderError } from "../../src/contexts/email/application/email-provider.port.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { AccessHooks, type AccessChange } from "../../src/modules/governance/access-hooks.js";
import { AuditService } from "../../src/modules/governance/audit.service.js";
import { FAKE_FOLDERS, FakeEmail, type FakeMailbox } from "../../src/testing/fake-email.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const DAY = 86_400_000;
const MINUTE = 60_000;
const MS = FAKE_FOLDERS.microsoft;
const GM = FAKE_FOLDERS.google;
// A folder of a person's own, inside the inbox.
const CUSTOMERS = "AAMkAGCustomers=";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const code = (r: Reply): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const details = (r: Reply): Record<string, unknown> => (r.body as { error?: { details?: Record<string, unknown> } }).error?.details ?? {};

const mailbox = (subject: string, address: string): FakeMailbox => ({ subject, mailbox: address, displayName: null });
const ADA = mailbox("ms-ada", "ada@contoso.example");
const LIN = mailbox("lin@gmail.example", "lin@gmail.example");
const GRACE = mailbox("ms-grace", "grace@contoso.example");
const KATHERINE = mailbox("ms-katherine", "katherine@contoso.example");
const ANNIE = mailbox("ms-annie", "annie@contoso.example");
const HEDY = mailbox("ms-hedy", "hedy@fabrikam.example");

// Until `done` holds (polled between turns of the event loop, so every continuation already due has run).
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done(), `never: ${what}`);
}

interface GrantRow {
  folder_ids: string[];
  attachments: boolean;
  expires_at: Date | null;
  revoked_at: Date | null;
  revoked_by: string | null;
  revoked_reason: string | null;
}

describe("an employee is let read chosen folders of the account's mailboxes", () => {
  const fake = new FakeEmail();
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let stranger: Browser;
  let ada: EmailConnectionView;
  let lin: EmailConnectionView;
  let minh: EmployeeDetail;
  let an: EmployeeDetail;
  // What whoever keeps live attempts honest was told.
  const told: { accountId: string; change: AccessChange }[] = [];
  // Every answer Orbit Web gave in this suite, as text: none may hold what a provider handed out.
  const said: string[] = [];

  const send = async (as: Browser, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> => {
    const r = method === "GET" ? await as.get(path, headers) : await as.send(method, path, body, headers);
    said.push(JSON.stringify(r.body));
    return r;
  };
  const ok = <T>(r: Reply, status = 200): T => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  const connect = async (as: Browser, provider: "microsoft" | "google", who: FakeMailbox): Promise<EmailConnectionView> => {
    const s = ok<StartedEmailSignIn>(await send(as, "POST", "/api/email/sign-ins", { provider }), 201);
    return ok<EmailConnectionView>(await send(as, "POST", "/api/email/sign-ins/finish", fake[provider].signIn(s.authorizationUrl, who)));
  };
  const connectionOf = async (c: EmailConnectionView): Promise<EmailConnectionView> => ok<EmailConnectionView>(await send(b, "GET", `/api/email/connections/${c.id}`));
  const hire = async (as: Browser, name: string): Promise<EmployeeDetail> => {
    const connection = ((await as.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const hired = await as.send("POST", "/api/employees", {
      name,
      profile: { title: "Assistant", duties: "Read the mail it is let read.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "A summary.", reportingRule: "Say what was read.", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    return hired.body as EmployeeDetail;
  };
  const accessOf = async (e: EmployeeDetail, as: Browser = b): Promise<EmployeeAccess> => ok<EmployeeAccess>(await send(as, "GET", `/api/employees/${e.id}/access`));
  const viewOf = async (e: EmployeeDetail, c: EmailConnectionView): Promise<MailboxGrantView> => {
    const m = (await accessOf(e)).mailboxes.find((x) => x.connectionId === c.id);
    assert.ok(m !== undefined, `${c.mailbox} is not on ${e.name}'s Access page`);
    return m;
  };
  const change = (as: Browser, e: EmployeeDetail, body: unknown): Promise<Reply> => send(as, "PUT", `/api/employees/${e.id}/access`, body);
  const give = (e: EmployeeDetail, c: EmailConnectionView, folders: string[], more: Record<string, unknown> = {}): Promise<Reply> => change(b, e, { mailboxes: [{ connectionId: c.id, enabled: true, folders, ...more }] });
  const takeBack = (e: EmployeeDetail, c: EmailConnectionView): Promise<Reply> => change(b, e, { mailboxes: [{ connectionId: c.id, enabled: false }] });
  // Every grant an employee was given on a mailbox, the first first.
  const grantsOf = async (e: EmployeeDetail, c: EmailConnectionView): Promise<GrantRow[]> =>
    (await h.sql("SELECT folder_ids, attachments, expires_at, revoked_at, revoked_by, revoked_reason FROM email.mailbox_grants WHERE account_id = $1 AND employee_id = $2 AND connection_id = $3 ORDER BY created_at, id", [accountId, e.id, c.id])) as unknown as GrantRow[];
  const allGrants = async (): Promise<unknown[]> => h.sql("SELECT id, account_id, employee_id, connection_id, folder_ids, revoked_at, version FROM email.mailbox_grants ORDER BY id");
  // The records of what an employee may read of a mailbox, in the order they were written.
  const records = async (): Promise<[string, Record<string, unknown>][]> =>
    (await h.sql("SELECT outcome, data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'settings.privileged.changed' AND data->>'setting' LIKE 'employee_access.mailbox.%' ORDER BY recorded_at, seq", [accountId])).map((r) => [String(r.outcome), r.data as Record<string, unknown>]);
  // A revision drafted from the policy in effect, with connection.manage given `effect`, validated and published.
  const publish = async (as: Browser, effect: "allow" | "deny"): Promise<void> => {
    const drafted = await as.send("POST", "/api/governance/revisions", {});
    assert.ok(drafted.status === 200 || drafted.status === 201, JSON.stringify(drafted.body));
    const draft = drafted.body as RevisionView;
    const document = draft.document as Constitution;
    const edited: Constitution = { ...document, rules: document.rules.map((r) => (r.action === "connection.manage" ? { ...r, effect } : r)) };
    ok<RevisionView>(await as.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
    const read = ok<RevisionView>(await as.send("POST", `/api/governance/revisions/${draft.id}/validate`));
    ok<RevisionView>(await as.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
  };
  const office = async (as: Browser, name: string): Promise<void> => {
    assert.equal((await as.send("POST", "/api/office/setup", { name })).status, 200);
  };

  before(async () => {
    h = await startHarness({ overrides: [[EMAIL_PROVIDERS, fake], [SANDBOX_PROVIDER, new FakeSandboxProvider()]] });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    await office(b, "Mail office");
    stranger = await h.as("mailbox-stranger");
    await office(stranger, "Another office");
    ada = await connect(b, "microsoft", ADA);
    lin = await connect(b, "google", LIN);
    fake.microsoft.mailbox(ADA.subject).folders.push({ id: CUSTOMERS, name: "Inbox/Customers", kind: "other" });
    minh = await hire(b, "Minh");
    an = await hire(b, "An");
    h.app.get(AccessHooks).on((account, c) => void told.push({ accountId: account, change: c }));
  });
  after(async () => h?.close());

  test("connecting a mailbox lets no employee read it: each employee's Access page lists the account's mailboxes, each off", async () => {
    for (const e of [minh, an]) {
      const shown = (await accessOf(e)).mailboxes.sort((x, y) => x.mailbox.localeCompare(y.mailbox));
      assert.deepEqual(
        shown.map((m) => [m.connectionId, m.provider, m.mailbox, m.connectionState, m.canSend, m.enabled, m.folders, m.attachments, m.reply, m.send, m.recipients, m.expiresAt, m.grantedAt, m.grantedBy]),
        [
          [ada.id, "microsoft", ADA.mailbox, "connected", false, false, [], false, false, false, [], null, null, null],
          [lin.id, "google", LIN.mailbox, "connected", false, false, [], false, false, false, [], null, null, null],
        ],
      );
    }
    assert.deepEqual(await allGrants(), []);
  });

  test("a person looks into a mailbox's folders as its provider lists them now: junk and trash listed, never grantable", async () => {
    const asked = fake.microsoft.calls.folders;
    assert.deepEqual(ok<MailboxFoldersView>(await send(b, "GET", `/api/email/connections/${ada.id}/folders`)), {
      connectionId: ada.id,
      folders: [
        { id: MS.inbox, name: "Inbox", kind: "inbox", grantable: true },
        { id: MS.sent, name: "Sent Items", kind: "sent", grantable: true },
        { id: MS.drafts, name: "Drafts", kind: "drafts", grantable: true },
        { id: MS.junk, name: "Junk Email", kind: "junk", grantable: false },
        { id: MS.trash, name: "Deleted Items", kind: "trash", grantable: false },
        { id: CUSTOMERS, name: "Inbox/Customers", kind: "other", grantable: true },
      ],
      truncated: false,
    });
    assert.equal(fake.microsoft.calls.folders, asked + 1, "asked of the provider, once");
    const labels = ok<MailboxFoldersView>(await send(b, "GET", `/api/email/connections/${lin.id}/folders`));
    assert.deepEqual(
      labels.folders.map((f) => [f.id, f.kind, f.grantable]),
      [
        [GM.inbox, "inbox", true],
        [GM.sent, "sent", true],
        [GM.drafts, "drafts", true],
        [GM.junk, "junk", false],
        [GM.trash, "trash", false],
      ],
    );
    // Another account's mailbox is no mailbox of this one's; an id that is none is none; and no run's token looks.
    for (const r of [await send(stranger, "GET", `/api/email/connections/${ada.id}/folders`), await send(b, "GET", "/api/email/connections/not-an-id/folders")]) assert.deepEqual([r.status, code(r)], [404, "not_found"]);
    const run = await fetch(`${h.url}/api/email/connections/${ada.id}/folders`, { headers: { "x-orbit-run-token": "x".repeat(43), "x-orbit-web": "1" } });
    assert.notEqual(run.status, 200, "no run's token looks into a mailbox");
    assert.equal(fake.microsoft.calls.folders, asked + 1, "nothing refused asked the provider");
  });

  test("a mailbox and an employee are only ever the account's own: another account's are none, and nothing is written", async () => {
    const hedy = await connect(stranger, "microsoft", HEDY);
    const lan = await hire(stranger, "Lan");
    assert.deepEqual((await accessOf(lan, stranger)).mailboxes.map((m) => m.connectionId), [hedy.id], "an account's employees see only its own mailboxes");
    const tries: [Browser, EmployeeDetail, string][] = [
      [stranger, lan, ada.id],
      [b, minh, hedy.id],
      [stranger, minh, hedy.id],
    ];
    for (const [as, e, connectionId] of tries) {
      const r = await change(as, e, { mailboxes: [{ connectionId, enabled: true, folders: [MS.inbox] }] });
      assert.deepEqual([r.status, code(r)], [404, "not_found"], JSON.stringify(r.body));
    }
    assert.deepEqual(await allGrants(), []);
  });

  test("a person lets an employee read chosen folders and their attachments, for a while: written with its record naming the employee, shown on the Access page, and told once committed", async () => {
    const toldBefore = told.length;
    const recordsBefore = (await records()).length;
    const given = ok<EmployeeAccess>(await give(minh, ada, [MS.inbox, CUSTOMERS], { attachments: true, expiresInDays: 30 }));
    const view = given.mailboxes.find((m) => m.connectionId === ada.id) as MailboxGrantView;
    assert.deepEqual(
      [view.connectionState, view.enabled, view.folders, view.attachments, view.reply, view.send, view.recipients, view.grantedBy],
      ["connected", true, [{ id: MS.inbox, name: "Inbox" }, { id: CUSTOMERS, name: "Inbox/Customers" }], true, false, false, [], `owner:${accountId}`],
    );
    assert.ok(Math.abs(Date.parse(view.expiresAt ?? "") - (Date.now() + 30 * DAY)) < MINUTE, String(view.expiresAt));
    assert.ok(view.grantedAt !== null && Math.abs(Date.parse(view.grantedAt) - Date.now()) < MINUTE, String(view.grantedAt));
    assert.deepEqual(await viewOf(minh, ada), view, "what the change answered is what the page reads");
    // The other mailbox, and the other employee, are as they were.
    assert.equal(given.mailboxes.find((m) => m.connectionId === lin.id)?.enabled, false);
    assert.ok((await accessOf(an)).mailboxes.every((m) => !m.enabled));
    // One live grant, and its record: the employee, the mailbox, what it gives -- never what the mailbox calls a folder.
    assert.deepEqual(
      (await grantsOf(minh, ada)).map((g) => [g.folder_ids, g.attachments, g.revoked_at]),
      [[[MS.inbox, CUSTOMERS], true, null]],
    );
    assert.deepEqual((await records()).slice(recordsBefore), [["authorized", { setting: `employee_access.mailbox.${ada.id}`, value: `2 folders, attachments, until ${view.expiresAt}`, employeeId: minh.id }]]);
    await eventually(async () => told.length, (n) => n === toldBefore + 1);
    assert.deepEqual(told.slice(toldBefore), [{ accountId, change: { employeeId: minh.id, cause: "the employee's access changed" } }]);
  });

  test("junk, trash and a folder the mailbox does not have are refused -- and replying and sending are not offered yet: nothing is written, recorded or told", async () => {
    const grantsBefore = await allGrants();
    const recordsBefore = (await records()).length;
    const toldBefore = told.length;
    const inboxOf = (c: EmailConnectionView): string => (c.provider === "microsoft" ? MS.inbox : GM.inbox);
    const refusals: [EmailConnectionView, string, string][] = [
      [ada, MS.junk, "folder_not_grantable"],
      [ada, MS.trash, "folder_not_grantable"],
      [lin, GM.junk, "folder_not_grantable"],
      [lin, GM.trash, "folder_not_grantable"],
      [ada, "AAMkAGNone=", "folder_unknown"],
      [lin, "Label_404", "folder_unknown"],
    ];
    for (const [c, folder, why] of refusals) {
      const r = await give(an, c, [inboxOf(c), folder]);
      assert.deepEqual([r.status, code(r)], [422, why], JSON.stringify(r.body));
    }
    // What a change may say is the contract's: replying and sending are not offered yet, and a folder is the provider's id.
    for (const more of [{ reply: true, recipients: ["boss@contoso.example"] }, { send: true, recipients: ["@contoso.example"] }, { recipients: ["boss@contoso.example"] }]) {
      const r = await give(an, ada, [MS.inbox], more);
      assert.equal(r.status, 400, JSON.stringify(r.body));
    }
    for (const folders of [["../me/messages"], [], [MS.inbox, MS.inbox]]) assert.equal((await give(an, ada, folders)).status, 400, JSON.stringify(folders));
    assert.equal((await change(b, an, { mailboxes: [{ connectionId: ada.id, enabled: false, folders: [MS.inbox] }] })).status, 400, "a mailbox turned off takes no folders");
    assert.deepEqual(await allGrants(), grantsBefore, "nothing was written");
    assert.equal((await records()).length, recordsBefore, "nothing was recorded");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(told.length, toldBefore, "nothing was told");
  });

  test("a change keeps the history: the grant given is revoked and the next written; taken back, it is revoked with its record -- and taking back what was never given records nothing", async () => {
    const recordsBefore = (await records()).length;
    ok<EmployeeAccess>(await give(minh, ada, [MS.inbox]));
    assert.deepEqual(
      (await grantsOf(minh, ada)).map((g) => [g.folder_ids, g.revoked_at === null, g.revoked_by, g.revoked_reason]),
      [
        [[MS.inbox, CUSTOMERS], false, `owner:${accountId}`, "replaced by a change"],
        [[MS.inbox], true, null, null],
      ],
    );
    const narrowed = await viewOf(minh, ada);
    assert.deepEqual([narrowed.enabled, narrowed.folders, narrowed.attachments, narrowed.expiresAt], [true, [{ id: MS.inbox, name: "Inbox" }], false, null]);
    ok<EmployeeAccess>(await takeBack(minh, ada));
    assert.deepEqual(
      (await grantsOf(minh, ada)).map((g) => [g.revoked_at === null, g.revoked_reason]),
      [
        [false, "replaced by a change"],
        [false, "turned off"],
      ],
    );
    const off = await viewOf(minh, ada);
    assert.deepEqual([off.enabled, off.folders, off.grantedAt], [false, [], null]);
    // Taking back what was never given -- or what was already taken back -- changes and records nothing.
    ok<EmployeeAccess>(await takeBack(an, lin));
    ok<EmployeeAccess>(await takeBack(minh, ada));
    assert.deepEqual(await grantsOf(an, lin), []);
    assert.equal((await grantsOf(minh, ada)).length, 2);
    const setting = `employee_access.mailbox.${ada.id}`;
    assert.deepEqual((await records()).slice(recordsBefore), [
      ["authorized", { setting, value: "1 folder", employeeId: minh.id }],
      ["narrowed", { setting, value: "off", employeeId: minh.id }],
    ]);
  });

  test("a grant that expired gives nothing: shown off, as it was, with when it expired -- and given again, it is replaced", async () => {
    ok<EmployeeAccess>(await give(an, lin, [GM.inbox], { expiresInDays: 1 }));
    await h.sql("UPDATE email.mailbox_grants SET created_at = now() - interval '3 days', expires_at = now() - interval '1 day' WHERE account_id = $1 AND employee_id = $2 AND connection_id = $3 AND revoked_at IS NULL", [accountId, an.id, lin.id]);
    const expired = await viewOf(an, lin);
    assert.deepEqual([expired.enabled, expired.folders], [false, [{ id: GM.inbox, name: "Inbox" }]]);
    assert.ok(Date.parse(expired.expiresAt ?? "") < Date.now(), String(expired.expiresAt));
    ok<EmployeeAccess>(await give(an, lin, [GM.inbox, GM.sent]));
    assert.deepEqual(
      (await grantsOf(an, lin)).map((g) => [g.folder_ids, g.revoked_at === null, g.revoked_reason]),
      [
        [[GM.inbox], false, "replaced by a change"],
        [[GM.inbox, GM.sent], true, null],
      ],
    );
    const again = await viewOf(an, lin);
    assert.deepEqual([again.enabled, again.folders, again.expiresAt], [true, [{ id: GM.inbox, name: "Inbox" }, { id: GM.sent, name: "Sent" }], null]);
  });

  test("the account's policy decides each change: refused, nothing is written, and the refusal names its decision", async () => {
    await publish(b, "deny");
    try {
      const grantsBefore = await allGrants();
      const recordsBefore = (await records()).length;
      for (const r of [await give(minh, lin, [GM.inbox]), await takeBack(an, lin)]) {
        assert.deepEqual([r.status, code(r)], [403, "policy_denied"], JSON.stringify(r.body));
        const decisionId = String(details(r).decisionId ?? "");
        assert.ok(decisionId !== "", "the refusal names its decision");
        const [decided] = await h.sql("SELECT outcome FROM governance.audit_events WHERE account_id = $1 AND decision_id = $2 AND event_type = 'policy.decision'", [accountId, decisionId]);
        assert.ok(decided !== undefined, "the decision is on the chain");
      }
      assert.deepEqual(await allGrants(), grantsBefore);
      assert.equal((await records()).length, recordsBefore);
    } finally {
      await publish(b, "allow");
    }
  });

  test("a provider's trouble refuses the change and writes nothing: a busy provider says when to ask again; a token refused is renewed once and the folders asked again", async () => {
    const grantsBefore = await allGrants();
    fake.microsoft.next.folders = new EmailProviderError("throttled", "Reading the mailbox's folders: the provider is busy (429)", 7_000);
    const busy = await give(an, ada, [MS.inbox]);
    assert.deepEqual([busy.status, code(busy), busy.headers.get("retry-after")], [429, "provider_throttled", "7"]);
    fake.microsoft.next.folders = new EmailProviderError("refused", "Reading the mailbox's folders: the provider refused it (403)");
    const no = await give(an, ada, [MS.inbox]);
    assert.deepEqual([no.status, code(no)], [409, "provider_refused"]);
    fake.microsoft.next.folders = new EmailProviderError("unavailable", "Reading the mailbox's folders: the provider did not answer (503)");
    const down = await give(an, ada, [MS.inbox]);
    assert.deepEqual([down.status, code(down)], [503, "provider_unavailable"]);
    assert.deepEqual(await allGrants(), grantsBefore, "nothing was written");
    // The provider's answer to one look is no news about the sign-in: the connection works as it did.
    assert.deepEqual([(await connectionOf(ada)).state, (await connectionOf(ada)).lastError], ["connected", null]);
    // A token the provider refused while the sign-in still works (ended early): renewed once, and the folders asked again.
    const calls = { ...fake.microsoft.calls };
    fake.microsoft.next.folders = new EmailProviderError("auth", "Reading the mailbox: the provider no longer honours this sign-in (401)");
    ok<EmployeeAccess>(await give(an, ada, [MS.inbox]));
    assert.deepEqual([fake.microsoft.calls.folders - calls.folders, fake.microsoft.calls.refresh - calls.refresh], [2, 1]);
    assert.equal((await connectionOf(ada)).state, "connected");
    assert.equal((await viewOf(an, ada)).enabled, true);
    ok<EmployeeAccess>(await takeBack(an, ada));
  });

  test("a sign-in the provider no longer honours is lost: no employee is let read the mailbox until a person signs in again, and what was given may still be taken back", async () => {
    const grace = await connect(b, "microsoft", GRACE);
    ok<EmployeeAccess>(await give(an, grace, [MS.inbox]));
    fake.microsoft.endSignIns(GRACE.subject);
    const lost = await give(an, grace, [MS.inbox, MS.sent]);
    assert.deepEqual([lost.status, code(lost)], [409, "connection_not_connected"], JSON.stringify(lost.body));
    assert.equal((await connectionOf(grace)).state, "reauth_required");
    const shown = await viewOf(an, grace);
    assert.deepEqual([shown.connectionState, shown.folders], ["reauth_required", [{ id: MS.inbox, name: "Inbox" }]], "its page says the mailbox needs a sign-in again");
    // Until then nobody is let read it, and nobody looks into its folders: the provider is not asked.
    const asked = fake.microsoft.calls.folders;
    const again = await give(minh, grace, [MS.inbox]);
    assert.deepEqual([again.status, code(again)], [409, "connection_not_connected"]);
    const look = await send(b, "GET", `/api/email/connections/${grace.id}/folders`);
    assert.deepEqual([look.status, code(look)], [409, "connection_not_connected"]);
    assert.equal(fake.microsoft.calls.folders, asked);
    ok<EmployeeAccess>(await takeBack(an, grace));
    assert.deepEqual((await grantsOf(an, grace)).map((g) => g.revoked_reason), ["turned off"]);
  });

  test("an employee who left is let read nothing -- and what they were let read is still taken back", async () => {
    const bao = await hire(b, "Bao");
    ok<EmployeeAccess>(await give(bao, ada, [MS.inbox]));
    const detail = ok<EmployeeDetail>(await send(b, "GET", `/api/employees/${bao.id}`));
    ok<EmployeeDetail>(await send(b, "POST", `/api/employees/${bao.id}/employment`, { command: "archive", reason: "left the company" }, ifMatch(detail.version)));
    const r = await give(bao, ada, [MS.inbox, CUSTOMERS]);
    assert.deepEqual([r.status, code(r)], [409, "employee_not_employed"], JSON.stringify(r.body));
    assert.deepEqual((await grantsOf(bao, ada)).map((g) => [g.folder_ids, g.revoked_at === null]), [[[MS.inbox], true]], "the refused change wrote nothing");
    ok<EmployeeAccess>(await takeBack(bao, ada));
    assert.deepEqual((await grantsOf(bao, ada)).map((g) => g.revoked_reason), ["turned off"]);
  });

  test("a change is all or nothing: a mailbox's part that is refused, or whose record cannot be written, takes every other part with it", async () => {
    const azure = async () => (await accessOf(an)).connectors.find((c) => c.connector === "azure");
    const was = await azure();
    assert.equal(was?.enabled, false);
    const grantsBefore = await allGrants();
    const both = (folders: string[]) => ({ connectors: [{ connector: "azure", enabled: true, repositories: null }], mailboxes: [{ connectionId: ada.id, enabled: true, folders }] });
    const refusedPart = await change(b, an, both([MS.junk]));
    assert.deepEqual([refusedPart.status, code(refusedPart)], [422, "folder_not_grantable"]);
    assert.deepEqual(await azure(), was);
    // A mailbox's record that cannot be written takes the connector's part with it.
    const audit = h.app.get(AuditService);
    const record = audit.record.bind(audit);
    audit.record = async (ctx, input) => {
      const setting = String((input.data as { setting?: unknown } | undefined)?.setting ?? "");
      if (input.type === "settings.privileged.changed" && setting.startsWith("employee_access.mailbox.")) throw new Error("the audit chain cannot be written");
      return record(ctx, input);
    };
    try {
      const failed = await change(b, an, both([CUSTOMERS]));
      assert.equal(failed.status, 500, JSON.stringify(failed.body));
    } finally {
      audit.record = record;
    }
    assert.deepEqual(await azure(), was, "the connector's part went with it");
    assert.deepEqual(await allGrants(), grantsBefore, "and so did the mailbox's");
  });

  test("one employee's access changes one at a time: two changes of one mailbox at once both answer, and one grant is live", async () => {
    const release = fake.microsoft.hold("folders");
    const asked = fake.microsoft.calls.folders;
    const first = give(minh, ada, [MS.inbox]);
    const second = give(minh, ada, [MS.inbox, CUSTOMERS]);
    try {
      await until(() => fake.microsoft.calls.folders === asked + 2, "both changes ask the mailbox's folders");
    } finally {
      release();
    }
    const answers = await Promise.all([first, second]);
    assert.deepEqual(
      answers.map((r) => r.status),
      [200, 200],
      JSON.stringify(answers.map((r) => r.body)),
    );
    const live = (await grantsOf(minh, ada)).filter((g) => g.revoked_at === null);
    assert.equal(live.length, 1);
    ok<EmployeeAccess>(await takeBack(minh, ada));
  });

  test("a disconnect under way refuses a change made meanwhile: the mailbox is read again when the grant is written", async () => {
    const katherine = await connect(b, "microsoft", KATHERINE);
    const release = fake.microsoft.hold("folders");
    const asked = fake.microsoft.calls.folders;
    const pending = give(minh, katherine, [MS.inbox]);
    try {
      await until(() => fake.microsoft.calls.folders === asked + 1, "the change asks the mailbox's folders");
      const k = await connectionOf(katherine);
      ok<EmailConnectionView>(await send(b, "POST", `/api/email/connections/${katherine.id}/disconnect`, {}, ifMatch(k.version)));
    } finally {
      release();
    }
    const r = await pending;
    assert.deepEqual([r.status, code(r)], [409, "connection_not_connected"], JSON.stringify(r.body));
    assert.deepEqual(await grantsOf(minh, katherine), []);
  });

  test("a disconnect takes back every grant on its mailbox, each with its record, and each employee's live attempts are told; the mailbox leaves every Access page", async () => {
    const annie = await connect(b, "microsoft", ANNIE);
    ok<EmployeeAccess>(await give(minh, annie, [MS.inbox]));
    ok<EmployeeAccess>(await give(an, annie, [MS.sent]));
    const recordsBefore = (await records()).length;
    const toldBefore = told.length;
    const c = await connectionOf(annie);
    ok<EmailConnectionView>(await send(b, "POST", `/api/email/connections/${annie.id}/disconnect`, {}, ifMatch(c.version)));
    for (const e of [minh, an]) {
      assert.deepEqual((await grantsOf(e, annie)).map((g) => [g.revoked_at === null, g.revoked_reason]), [[false, "the mailbox was disconnected"]]);
      assert.equal((await accessOf(e)).mailboxes.some((m) => m.connectionId === annie.id), false);
    }
    const setting = `employee_access.mailbox.${annie.id}`;
    const byEmployee = (x: [string, Record<string, unknown>], y: [string, Record<string, unknown>]): number => String(x[1].employeeId).localeCompare(String(y[1].employeeId));
    const expected: [string, Record<string, unknown>][] = [minh, an].map((e) => ["narrowed", { setting, value: "off (the mailbox was disconnected)", employeeId: e.id }]);
    assert.deepEqual((await records()).slice(recordsBefore).sort(byEmployee), expected.sort(byEmployee));
    const [done] = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND data->>'command' = 'email.connection.disconnect' AND data->>'aggregateId' = $2", [accountId, annie.id]);
    assert.equal((done?.data as { detail?: string } | undefined)?.detail, "microsoft, 2 employees' grants taken back");
    await eventually(async () => told.length, (n) => n === toldBefore + 2);
    assert.deepEqual(told.slice(toldBefore).map((t) => t.change.employeeId).sort(), [minh.id, an.id].sort());
    assert.ok(told.slice(toldBefore).every((t) => t.accountId === accountId && t.change.cause === "a mailbox the employee could read was disconnected"));
    // A mailbox disconnected is no mailbox to give.
    const r = await give(minh, annie, [MS.inbox]);
    assert.deepEqual([r.status, code(r)], [409, "connection_not_connected"]);
  });

  test("no answer holds what a provider handed out or was handed: a code, a verifier, a token", () => {
    const secrets = [...fake.microsoft.secrets, ...fake.google.secrets];
    assert.ok(secrets.length > 0);
    for (const secret of secrets) assert.equal(said.some((s) => s.includes(secret)), false, "a secret in an answer");
  });
});
