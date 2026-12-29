// THE INSTALLATION'S ONE MICROSOFT APP (0.9.0, F9), set up through HTTP as its page does it, against real PostgreSQL and a
// Microsoft that holds every request to the certificate a person uploaded (testing/fake-microsoft.ts):
//   - in this order alone: the two ids, the certificate Orbit Web makes, the certificate on the app, Microsoft's word that
//     the three belong together -- and nothing of Teams before that;
//   - why it does not work is told by its cause, and what worked goes on working meanwhile;
//   - the first account set up here enters, changes and removes it; another one uses it, and is never told whose it is;
//   - another certificate costs nobody their sign-in, another app costs everybody theirs, and removing it ends them;
//   - the certificate's key is nowhere but sealed where it is kept, and not even there once another took its place.
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { isUtf8 } from "node:buffer";
import type { MicrosoftAppView, MicrosoftCertificateView, TodayBoard, TodayConnectionsView, TodayTeamsAccount } from "@orbit-web/contracts";
import type { EntraApp, MicrosoftPerson } from "../../src/testing/fake-microsoft.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, PUBLIC_ORIGIN, TodayKit } from "../../src/testing/today-kit.js";

const APP = "/api/microsoft/app";
const DAY = 24 * 60;

describe("the installation's Microsoft app", () => {
  const kit = new TodayKit();
  const leaks = new Leaks();
  const { microsoft } = kit;
  const home = microsoft.directory("Contoso");
  const elsewhere = microsoft.directory("Fabrikam");
  const lan = microsoft.person(home, "lan@contoso.example", "Lan Nguyễn");
  const minh = microsoft.person(elsewhere, "minh@fabrikam.example", "Minh Trần");
  const redirect = `${PUBLIC_ORIGIN}/oauth/microsoft/callback.html`;

  let h: Harness;
  let ann: Browser;
  let bob: Browser;
  let entra: EntraApp;

  const app = (b = ann): Promise<MicrosoftAppView> => kit.app(b);
  const save = async (b: Browser, body: Record<string, unknown>, version?: number) => b.send("PUT", APP, body, ifMatch(version ?? (await app(b)).version));
  const idsOf = (a: EntraApp, over: Record<string, unknown> = {}) => ({ clientId: a.clientId, tenantId: a.directory.id, audience: "organizations", ...over });
  const check = (b = ann) => b.send("POST", `${APP}/check`);
  const only = (v: MicrosoftAppView, state: MicrosoftCertificateView["state"]): MicrosoftCertificateView => {
    const found = v.certificates.filter((c) => c.state === state);
    assert.equal(found.length, 1, `one certificate is ${state}`);
    return found[0] as MicrosoftCertificateView;
  };
  const accounts = async (b: Browser): Promise<TodayTeamsAccount[]> => ok<TodayConnectionsView>(await b.get("/api/today/connections")).teams;
  const account = async (b: Browser, p: MicrosoftPerson): Promise<TodayTeamsAccount> => (await accounts(b)).find((t) => t.connection.login === p.username) as TodayTeamsAccount;
  const recheck = async (b: Browser, p: MicrosoftPerson) => b.send("POST", `/api/today/connections/${(await account(b, p)).connection.id}/check`);

  before(async () => {
    h = await kit.start();
    leaks.listen();
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    await leaks.follow(ann, bob);
  });
  after(async () => {
    leaks.close();
    await h.close();
  });

  test("before anything is entered: what to register it with, and nothing of Teams", async () => {
    const v = await app();
    assert.deepEqual({ ...v, version: null }, { state: "none", unavailable: null, redirectUri: redirect, mayEdit: true, clientId: null, tenantId: null, audience: null, certificates: [], uses: null, runsOutAt: null, approvalUrl: null, channelsApprovalUrl: null, sendingApprovalUrl: null, version: null });
    assert.equal(v.version, 0);
    const r = await ann.send("POST", "/api/today/microsoft/sign-in", {});
    assert.deepEqual([r.status, codeOf(r)], [503, "microsoft_app_missing"]);
    const c = await check();
    assert.deepEqual([c.status, codeOf(c)], [409, "microsoft_app_missing"]);
    assert.equal((await ann.send("DELETE", APP, undefined, ifMatch(0))).status, 409);
    assert.equal((await ann.send("POST", `${APP}/certificates`, undefined, ifMatch(0))).status, 409);
    assert.equal(microsoft.exchanges.length, 0, "Microsoft was asked nothing");
  });

  test("its two ids are held to what they are, and saved against what the person read", async () => {
    entra = microsoft.register(home, redirect);
    assert.equal((await ann.send("PUT", APP, idsOf(entra))).status, 428, "against nothing it read");
    const wrong: [Record<string, unknown>, RegExp][] = [
      [idsOf(entra, { clientId: "orbit" }), /Application \(client\) ID/],
      [idsOf(entra, { tenantId: "contoso.example" }), /Directory \(tenant\) ID/],
      [idsOf(entra, { tenantId: entra.clientId }), /are the same/],
      [idsOf(entra, { audience: "everybody" }), /audience must be one of/],
      [idsOf(entra, { clientSecret: "a-secret" }), /clientSecret is not a field/],
    ];
    for (const [body, why] of wrong) {
      const r = await save(ann, body);
      assert.equal(r.status, 400);
      assert.match(JSON.stringify(r.body), why);
    }
    const stale = await save(ann, idsOf(entra), 4);
    assert.deepEqual([stale.status, codeOf(stale)], [412, "stale_version"]);
    assert.equal((await app()).state, "none");
  });

  test("saving them makes the certificate: a file to put on the app, whose key is not in it and has no route", async () => {
    const v = ok<MicrosoftAppView>(await save(ann, idsOf(entra, { clientId: ` ${entra.clientId.toUpperCase()} ` })));
    assert.deepEqual([v.state, v.clientId, v.tenantId, v.audience, v.version], ["certificate", entra.clientId, home.id, "organizations", 1]);
    const c = only(v, "waiting");
    assert.equal(c.fileName, `orbit-${entra.clientId.slice(0, 8)}.cer`);
    const r = await fetch(`${h.url}${APP}/certificates/${c.id}/file`, { headers: { cookie: ann.cookie } });
    assert.deepEqual([r.status, r.headers.get("content-type"), r.headers.get("content-disposition"), r.headers.get("cache-control")], [200, "application/pkix-cert", `attachment; filename="${c.fileName}"`, "no-store"]);
    const file = Buffer.from(await r.arrayBuffer());
    assert.equal(isUtf8(file), false, "DER, as Microsoft Entra takes a .cer");
    const read = new X509Certificate(file);
    assert.equal(read.fingerprint.replaceAll(":", ""), c.thumbprint);
    assert.equal(new Date(read.validTo).toISOString(), c.notAfter);
    assert.equal(JSON.stringify(v).includes("key"), false, "a key is said to be anywhere");
    // Saved again as it is: nothing changes, and the certificate a person is about to upload stays.
    const again = ok<MicrosoftAppView>(await save(ann, idsOf(entra)));
    assert.deepEqual([again.version, only(again, "waiting").id], [1, c.id]);
  });

  test("Microsoft's no is told by its cause, and kept with the certificate it was about", async () => {
    const said = async (): Promise<string | undefined> => only(ok<MicrosoftAppView>(await check()), "waiting").trouble?.code;
    assert.equal(await said(), "certificate_missing", "it was not uploaded yet");
    const kept = only(await app(), "waiting");
    assert.match(kept.trouble?.message ?? "", /Certificates & secrets › Certificates/);
    assert.ok(kept.checkedAt !== null);
    // Another app's id, another directory's, one Microsoft does not know, a switched-off app, a clock that is off.
    const { version } = ok<MicrosoftAppView>(await save(ann, idsOf(entra, { clientId: crypto.randomUUID() })));
    assert.equal(await said(), "app_unknown");
    assert.equal(only(await app(), "waiting").id, kept.id, "the certificate that waits serves whichever app it is put on");
    ok(await save(ann, idsOf(entra, { tenantId: crypto.randomUUID() }), version));
    assert.equal(await said(), "tenant_unknown");
    ok(await save(ann, idsOf(entra, { tenantId: elsewhere.id })));
    microsoft.upload(entra, await kit.file(ann, kept.id));
    assert.equal(await said(), "app_not_in_tenant");
    ok(await save(ann, idsOf(entra)));
    entra.disabled = true;
    assert.equal(await said(), "app_disabled");
    entra.disabled = false;
    for (const what of ["drop", "lose", { status: 503, body: "" }] as const) {
      microsoft.fault(/POST login\.microsoftonline\.com/, what);
      assert.equal(await said(), "unavailable");
    }
    microsoft.fault(/POST login\.microsoftonline\.com/, { status: 400, body: { error: "invalid_request", error_description: "AADSTS999999: something new", error_codes: [999999] } });
    assert.equal(await said(), "refused");
    assert.match(only(await app(), "waiting").trouble?.message ?? "", /AADSTS999999/);
    assert.equal((await app()).state, "certificate");
  });

  test("once Microsoft says the three belong together it is ready, for every account here", async () => {
    const v = ok<MicrosoftAppView>(await check());
    const c = only(v, "in_use");
    assert.deepEqual([v.state, c.trouble, v.certificates.length, v.runsOutAt], ["ready", null, 1, null]);
    assert.deepEqual(v.uses, { teamsAccounts: 0, mailboxes: 0, signIns: 0 });
    const asked = microsoft.asked(/POST login\.microsoftonline\.com/).at(-1);
    assert.equal(asked?.url.pathname, `/${home.id}/oauth2/v2.0/token`);
    assert.equal(new URLSearchParams(String(asked?.body)).get("scope"), "https://graph.microsoft.com/.default");
    // Asked again while it is in use: Microsoft's word on the one in use, and nothing else moves.
    assert.equal(only(ok<MicrosoftAppView>(await check()), "in_use").id, c.id);
    assert.deepEqual(new URL(v.approvalUrl ?? "").searchParams.get("scope")?.split(" "), ["openid", "profile", "offline_access", "https://graph.microsoft.com/Chat.Read"]);
  });

  test("another account of this installation uses it, and is told neither its ids nor whose it is", async () => {
    const v = await app(bob);
    assert.deepEqual([v.state, v.mayEdit, v.clientId, v.tenantId, v.audience, v.certificates, v.uses, v.runsOutAt], ["ready", false, null, null, null, [], null, null]);
    const c = only(await app(ann), "in_use");
    const refused = [await save(bob, idsOf(entra), v.version), await check(bob), await bob.send("POST", `${APP}/certificates`, undefined, ifMatch(v.version)), await bob.send("DELETE", APP, undefined, ifMatch(v.version)), await bob.get(`${APP}/certificates/${c.id}/file`)];
    for (const r of refused) {
      assert.deepEqual([r.status, codeOf(r)], [403, "microsoft_app_not_yours"]);
      assert.equal(/octo/i.test(JSON.stringify(r.body)), false);
    }
    assert.equal((await h.anonymous.get(APP)).status, 401);
    const theirs = await kit.teams(bob, minh);
    assert.deepEqual([theirs.login, theirs.tenant, theirs.state], [minh.username, elsewhere.id, "connected"]);
  });

  test("another certificate waits beside the one in use, and takes its place when Microsoft has it: nobody signs in again", async () => {
    await kit.teams(ann, lan);
    const before = only(await app(), "in_use");
    const waiting = only(ok<MicrosoftAppView>(await ann.send("POST", `${APP}/certificates`, undefined, ifMatch((await app()).version))), "waiting");
    // Until it is on the app, the one in use goes on, whatever Microsoft says of the other.
    const early = ok<MicrosoftAppView>(await check());
    assert.deepEqual([early.state, only(early, "waiting").trouble?.code, only(early, "in_use").id], ["ready", "certificate_missing", before.id]);
    ok(await recheck(ann, lan));
    // Asked for once more, it is another one: the file that was downloaded and never uploaded is of no use to anybody.
    const other = only(ok<MicrosoftAppView>(await ann.send("POST", `${APP}/certificates`, undefined, ifMatch((await app()).version))), "waiting");
    assert.notEqual(other.id, waiting.id);
    assert.equal((await ann.get(`${APP}/certificates/${waiting.id}/file`)).status, 404);
    const v = await kit.certify(ann, entra);
    assert.deepEqual([only(v, "in_use").id, only(v, "retired").id], [other.id, before.id]);
    assert.deepEqual((await h.sql("SELECT state, key_sealed IS NULL AS gone FROM app.microsoft_certificates ORDER BY state")).map((r) => [r.state, r.gone]), [["in_use", false], ["retired", true]]);
    entra.certificates.shift();
    for (const [b, p] of [[ann, lan], [bob, minh]] as const) assert.equal(ok<{ state: string }>(await recheck(b, p)).state, "connected", "with the new certificate, and the sign-in there was");
  });

  test("a certificate that is about to run out is said to, and once it did nobody has lost their sign-in", async () => {
    const inUse = only(await app(), "in_use");
    kit.goTo(new Date(Date.parse(inUse.notAfter) - 31 * DAY * 60_000).toISOString());
    const today = async (b: Browser): Promise<string | null> => ok<TodayBoard>(await b.get("/api/today")).setup.certificateRunsOutAt;
    assert.deepEqual([(await app()).runsOutAt, await today(ann)], [null, null]);
    kit.later(2 * DAY);
    assert.deepEqual([(await app()).runsOutAt, await today(ann)], [inUse.notAfter, inUse.notAfter]);
    assert.deepEqual([(await app(bob)).runsOutAt, await today(bob)], [null, null], "somebody else's to see to");
    kit.later(30 * DAY);
    const over = await app();
    assert.deepEqual([over.state, over.runsOutAt], ["certificate", inUse.notAfter]);
    const r = await recheck(ann, lan);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    const { connection } = await account(ann, lan);
    assert.deepEqual([connection.state, connection.trouble?.code], ["connected", "microsoft_app"]);
    ok(await ann.send("POST", `${APP}/certificates`, undefined, ifMatch(over.version)));
    await kit.certify(ann, entra);
    ok(await recheck(ann, lan));
    assert.deepEqual([(await account(ann, lan)).connection.trouble, (await app()).state], [null, "ready"]);
  });

  test("the same app with another audience goes on; with a directory Microsoft does not know it for, nothing is changed", async () => {
    const wrong = await save(ann, idsOf(entra, { tenantId: elsewhere.id }));
    assert.deepEqual([wrong.status, codeOf(wrong), (wrong.body as { error: { details: unknown } }).error.details], [409, "microsoft_app_refused", { reason: "app_not_in_tenant" }]);
    microsoft.fault(/POST login\.microsoftonline\.com/, "drop");
    const unreachable = await save(ann, idsOf(entra, { tenantId: elsewhere.id }));
    assert.deepEqual([unreachable.status, codeOf(unreachable)], [503, "microsoft_unreachable"]);
    const v = ok<MicrosoftAppView>(await save(ann, idsOf(entra, { audience: "tenant" })));
    assert.deepEqual([v.state, v.tenantId, v.audience], ["ready", home.id, "tenant"]);
    assert.equal(new URL(v.approvalUrl ?? "").pathname.split("/")[1], home.id);
    // Only that directory's people sign in now; whoever is connected already stays.
    const { authorizationUrl } = await kit.startTeams(ann);
    assert.throws(() => microsoft.signIn(authorizationUrl, minh), /AADSTS50020/);
    ok(await recheck(bob, minh));
    ok(await save(ann, idsOf(entra)));
  });

  test("another app starts over: who signed in through the first one signs in again, and is told why", async () => {
    const asked = await app();
    assert.deepEqual(asked.uses, { teamsAccounts: 2, mailboxes: 0, signIns: 0 }, "what the change touches, asked before it is made");
    const next = microsoft.register(home, redirect);
    const v = ok<MicrosoftAppView>(await save(ann, idsOf(next)));
    assert.deepEqual([v.state, only(v, "waiting").state], ["certificate", "waiting"]);
    assert.equal((await kit.startTeams.call(kit, ann).catch(() => null)), null, "nothing of Teams until it is ready");
    for (const [b, p] of [[ann, lan], [bob, minh]] as const) {
      const t = await eventually(() => account(b, p), (x) => x.connection.state === "reauth_required");
      assert.equal(t.connection.trouble?.code, "app_changed");
    }
    entra = next;
    await kit.certify(ann, entra);
    const before = (await account(ann, lan)).connection;
    const again = await kit.teams(ann, lan, before.id);
    assert.deepEqual([again.id, again.state, again.trouble], [before.id, "connected", null]);
    assert.equal((await account(bob, minh)).connection.state, "reauth_required", "each signs in for themselves");
  });

  test("changing it is the account's policy's to allow, and two pages cannot both change it", async () => {
    const { version } = await app();
    const undo = await kit.policy(ann, "connection.manage", "deny");
    for (const r of [await save(ann, idsOf(entra, { audience: "tenant" })), await check(), await ann.send("POST", `${APP}/certificates`, undefined, ifMatch(version)), await ann.send("DELETE", APP, undefined, ifMatch(version))]) assert.deepEqual([r.status, codeOf(r)], [403, "policy_denied"]);
    assert.deepEqual([(await app()).version, (await app()).audience], [version, "organizations"]);
    await undo();
    const both = await Promise.all([save(ann, idsOf(entra, { audience: "tenant" }), version), ann.send("POST", `${APP}/certificates`, undefined, ifMatch(version))]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 412]);
    const v = await app();
    if (v.audience === "tenant") ok(await save(ann, idsOf(entra)));
  });

  test("removed, every Teams account of it ends, whoever's it is, and it can be entered again from the start", async () => {
    const { version } = await app();
    const stale = await ann.send("DELETE", APP, undefined, ifMatch(version - 1));
    assert.equal(stale.status, 412);
    const v = ok<MicrosoftAppView>(await ann.send("DELETE", APP, undefined, ifMatch(version)));
    assert.deepEqual([v.state, v.clientId, v.certificates], ["none", null, []]);
    assert.equal((await h.sql("SELECT 1 FROM app.microsoft_certificates")).length, 0, "and every key with it");
    for (const b of [ann, bob]) {
      const c = await eventually(async () => ok<TodayConnectionsView>(await b.get("/api/today/connections")), (x) => x.teams.length === 0);
      assert.deepEqual(c.ended.map((e) => [e.provider, e.endedReason]), [["microsoft_teams", "app_removed"]]);
    }
    assert.equal((await h.sql("SELECT 1 FROM today.connections WHERE refresh_sealed IS NOT NULL")).length, 0, "no sign-in is kept");
    const next = microsoft.register(home, redirect);
    const entered = ok<MicrosoftAppView>(await save(ann, idsOf(next)));
    assert.deepEqual([entered.state, entered.version], ["certificate", version + 2]);
  });

  test("a server stopped meanwhile finds what a change of the app left to do as it starts", async () => {
    await kit.certify(ann, [...microsoft.apps.values()].at(-1) as EntraApp);
    await kit.teams(ann, lan);
    await h.close(true);
    const db = await kit.another({ dataDir: h.dataDir, database: h.database, env: { ORBIT_WEB_DISABLE_TIMERS: "1" } });
    leaks.listen();
    await db.sql("UPDATE app.microsoft_app SET client = $1, version = version + 1", [crypto.randomUUID()]);
    await db.close(true);
    h = await kit.start({ dataDir: h.dataDir, database: h.database });
    leaks.listen();
    ann = await h.signIn("octo");
    bob = await h.signIn("bob");
    assert.equal((await eventually(() => account(ann, lan), (x) => x.connection.state === "reauth_required")).connection.trouble?.code, "app_changed");
  });

  test("every change is on the account's record, and no key or token is anywhere in what is kept, logged or told", async () => {
    const commands = (await h.sql("SELECT DISTINCT data->>'command' AS c FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' LIKE 'microsoft.%' ORDER BY 1", [ann.accountId])).map((r) => r.c);
    assert.deepEqual(commands, ["microsoft.app.certificate", "microsoft.app.check", "microsoft.app.remove", "microsoft.app.save"]);
    await leaks.assertNowhere(h, [...microsoft.secrets, "PRIVATE KEY"]);
  });
});

test("an installation Microsoft could not send anybody back to says so, and takes no app", async () => {
  const h = await startHarness({ account: { connect: false } });
  try {
    const b = h.owner as Browser;
    const v = ok<MicrosoftAppView>(await b.get(APP));
    assert.deepEqual([v.state, v.unavailable, v.redirectUri], ["none", "public_origin", null]);
    const r = await b.send("PUT", APP, { clientId: crypto.randomUUID(), tenantId: crypto.randomUUID(), audience: "organizations" }, ifMatch(0));
    assert.deepEqual([r.status, codeOf(r)], [503, "microsoft_unavailable"]);
    assert.match(JSON.stringify(r.body), /ORBIT_WEB_PUBLIC_ORIGIN/);
  } finally {
    await h.close();
  }
});
