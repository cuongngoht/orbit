// SIGNING IN TO ORBIT WEB WITH MICROSOFT (0.9.0, F9), through HTTP, against real PostgreSQL and a Microsoft that says who
// signed in (testing/fake-microsoft.ts):
//   - off until a person allows it, with their Orbit Web password, for a Teams account they connected; then that account
//     signs in to that user and to nobody else, whatever address it goes by;
//   - a stranger gets no account, and is told the same whether or not the address they show is somebody's here;
//   - what a sign-in is finished with stays in the browser that started it, where no page can read it;
//   - the password goes on working, and stopping it -- the switch, Settings › Account, removing the Teams account or the app
//     -- ends it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { AuthStatus, ExternalIdentityView, TodayConnectionsView, TodayConnectionView } from "@orbit-web/contracts";
import type { MicrosoftPerson, Returned } from "../../src/testing/fake-microsoft.js";
import { browserAt, startHarness, TEST_PASSWORD, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const COOKIE = "orbit_web_microsoft";

describe("signing in to Orbit Web with Microsoft", () => {
  const kit = new TodayKit();
  const leaks = new Leaks();
  const { microsoft } = kit;
  const contoso = microsoft.directory("Contoso");
  const fabrikam = microsoft.directory("Fabrikam");
  const lan = microsoft.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const sameAddress = microsoft.person(fabrikam, "lan@contoso.example", "Lan Nguyễn");

  let h: Harness;
  let ann: Browser;
  let bob: Browser;
  let account: TodayConnectionView;

  const offered = async (): Promise<boolean> => ok<AuthStatus>(await h.anonymous.get("/api/auth/status")).microsoft;
  const signsIn = async (b = ann): Promise<boolean[]> => ok<TodayConnectionsView>(await b.get("/api/today/connections")).teams.map((t) => t.signsIn);
  const turn = (on: boolean, password: string | null = TEST_PASSWORD, b = ann, id = account.id) => b.send("POST", `/api/today/connections/${id}/orbit-sign-in`, on ? { on, password } : { on });
  const waysIn = async (b = ann): Promise<ExternalIdentityView[]> => ok(await b.get("/api/auth/identities"));
  // A browser with no session starts, and goes to Microsoft.
  async function away(): Promise<{ browser: Browser; jar: Record<string, string>; url: string }> {
    const jar: Record<string, string> = {};
    const browser = browserAt(h.url, jar);
    const { authorizationUrl } = ok<{ authorizationUrl: string }>(await browser.send("POST", "/api/auth/microsoft/start"));
    return { browser, jar, url: authorizationUrl };
  }
  const finish = (b: Browser, back: Returned): Promise<Reply> => b.send("POST", "/api/auth/microsoft/finish", back);
  async function signIn(p: MicrosoftPerson): Promise<Reply> {
    const { browser, url } = await away();
    return finish(browser, microsoft.signIn(url, p));
  }
  // Nobody is held back by what an earlier test tried.
  const fresh = () => h.sql("DELETE FROM app.login_throttle");
  const audited = async (setting: string): Promise<string[]> => (await h.sql("SELECT outcome FROM governance.audit_events WHERE account_id = $1 AND data->>'setting' = $2 ORDER BY seq", [ann.accountId, setting])).map((r) => String(r.outcome));

  before(async () => {
    h = await kit.start();
    leaks.listen();
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    await leaks.follow(ann, bob);
    await kit.setUp(ann, contoso);
    account = await kit.teams(ann, lan);
  });
  after(async () => {
    leaks.close();
    await h.close();
  });

  test("a Teams account signs nobody in until its person allows it, and the sign-in page offers nothing", async () => {
    assert.deepEqual([await offered(), await signsIn(), await waysIn()], [false, [false], []]);
    assert.equal(ok<AuthStatus>(await ann.get("/api/auth/status")).microsoft, false);
    const r = await signIn(lan);
    assert.deepEqual([r.status, codeOf(r)], [403, "identity_not_allowed"]);
    assert.equal(r.headers.getSetCookie().some((c) => c.startsWith("orbit_web_session=") && !/=;/.test(c)), false, "no session was made");
  });

  test("allowing it takes the person's own Orbit Web password; a wrong one is counted as a sign-in's is", async () => {
    for (const [body, status] of [[{ on: true }, 400], [{ on: true, password: "" }, 400], [{ on: false, password: TEST_PASSWORD }, 400], [{}, 400]] as const) assert.equal((await ann.send("POST", `/api/today/connections/${account.id}/orbit-sign-in`, body)).status, status, JSON.stringify(body));
    const wrong = await turn(true, "not my password at all");
    assert.deepEqual([wrong.status, codeOf(wrong), await signsIn()], [403, "invalid_credentials", [false]]);
    let held = wrong;
    for (let i = 0; i < 8 && held.status === 403; i += 1) held = await turn(true, "not my password at all");
    assert.equal(held.status, 429);
    held = await turn(true);
    assert.deepEqual([held.status, codeOf(held)], [429, "too_many_attempts"], "the right one too, for a while");
    await fresh();
    const v = ok<TodayConnectionsView>(await turn(true));
    assert.deepEqual([v.teams[0]?.signsIn, await offered()], [true, true]);
    const [way, ...more] = await waysIn();
    assert.deepEqual([way?.provider, way?.label, way?.lastUsedAt, more], ["microsoft", lan.username, null, []]);
    ok(await turn(true));
    assert.equal((await waysIn()).length, 1, "allowed twice, it is one");
    assert.deepEqual(await waysIn(bob), []);
    assert.equal((await turn(true, TEST_PASSWORD, bob)).status, 404, "somebody else's connection");
    assert.deepEqual(await audited("identity.way_in.microsoft"), ["allowed"]);
  });

  test("the account signs in to its person's user, with a new session; the password does too", async () => {
    const { browser, jar, url } = await away();
    assert.deepEqual([new URL(url).searchParams.get("scope"), new URL(url).searchParams.get("login_hint")], ["openid profile", null], "it asks for nothing but who they are");
    assert.match(new URL(url).searchParams.get("state") ?? "", /^sign_in\.[A-Za-z0-9_-]{43}$/);
    const r = await finish(browser, microsoft.signIn(url, lan));
    const status = ok<AuthStatus>(r);
    assert.deepEqual([status.state, status.user?.username, status.microsoft], ["signed_in", "octo", false]);
    assert.notEqual(jar.orbit_web_session, "");
    assert.equal(jar[COOKIE], "", "what the sign-in was finished with is gone");
    const me = browserAt(h.url, jar, status);
    assert.equal((await me.get("/api/today")).status, 200);
    assert.equal(me.accountId, ann.accountId);
    assert.ok(((await waysIn())[0]?.lastUsedAt ?? null) !== null);
    assert.deepEqual(await audited("identity.way_in.microsoft"), ["allowed", "used"]);
    assert.equal((await h.signIn("octo")).username, "octo");
    // A new name for the same person at Microsoft: still them, and named as they are now.
    lan.username = "lan.nguyen@contoso.example";
    assert.equal((await signIn(lan)).status, 200);
    assert.equal((await waysIn())[0]?.label, "lan.nguyen@contoso.example");
    lan.username = "lan@contoso.example";
  });

  test("the same address in another organization is somebody else: no account is made, and nothing says whose it is", async () => {
    const before = (await h.sql("SELECT count(*)::int AS n FROM app.users"))[0]?.n;
    const answers = [];
    for (const p of [sameAddress, microsoft.person(fabrikam, "stranger@fabrikam.example")]) {
      const r = await signIn(p);
      assert.deepEqual([r.status, codeOf(r)], [403, "identity_not_allowed"]);
      answers.push(JSON.stringify(r.body).replaceAll(p.username, "…"));
    }
    assert.equal(answers[0], answers[1]);
    assert.equal((await h.sql("SELECT count(*)::int AS n FROM app.users"))[0]?.n, before);
  });

  test("a sign-in is finished by the browser that started it, with what it was given, in time and once", async () => {
    await fresh();
    const { browser, jar, url } = await away();
    const raw = await fetch(`${h.url}/api/auth/microsoft/start`, { method: "POST", headers: { "x-orbit-web": "1" } });
    const [cookie] = raw.headers.getSetCookie();
    assert.match(cookie ?? "", /HttpOnly/);
    assert.match(cookie ?? "", /SameSite=Strict/);
    assert.match(cookie ?? "", /Path=\/api\/auth\/microsoft(;|$)/);
    assert.match(cookie ?? "", /Max-Age=600/);
    assert.equal(/verifier|state/.test(decodeURIComponent(cookie ?? "")), false, "sealed");

    const back = microsoft.signIn(url, lan);
    const asked = microsoft.exchanges.length;
    const elsewhere = await finish(browserAt(h.url), back);
    assert.deepEqual([elsewhere.status, codeOf(elsewhere)], [409, "sign_in_unknown"]);
    const other = await away();
    const mixed = await finish(other.browser, back);
    assert.deepEqual([mixed.status, codeOf(mixed)], [409, "sign_in_unknown"], "another browser's own, for another state");
    assert.equal(microsoft.exchanges.length, asked, "Microsoft was asked nothing");
    const kept = { ...jar };
    ok(await finish(browser, back));
    // The cookie played again: Microsoft takes a code once.
    const replay = await finish(browserAt(h.url, { ...kept }), back);
    assert.deepEqual([replay.status, codeOf(replay)], [409, "sign_in_refused"]);
    const declined = await away();
    const no = await finish(declined.browser, microsoft.signIn(declined.url, lan, { decline: true }));
    assert.deepEqual([no.status, codeOf(no)], [409, "sign_in_declined"]);
    const junk = await finish(browserAt(h.url, { [COOKIE]: "osb1.junk" }), back);
    assert.equal(codeOf(junk), "sign_in_unknown");
  });

  test("Microsoft out of reach, or refusing the app, is said, and the password still signs in", async () => {
    await fresh();
    microsoft.fault(/POST login\.microsoftonline\.com/, "drop");
    const r = await signIn(lan);
    assert.deepEqual([r.status, codeOf(r)], [503, "microsoft_unavailable"]);
    const app = [...microsoft.apps.values()][0];
    if (app !== undefined) app.disabled = true;
    const refused = await signIn(lan);
    assert.deepEqual([refused.status, codeOf(refused)], [503, "microsoft_unavailable"]);
    if (app !== undefined) app.disabled = false;
    assert.equal((await h.signIn("octo")).username, "octo");
  });

  test("one account at Microsoft signs in to one user of this installation", async () => {
    const theirs = await kit.teams(bob, lan);
    const r = await turn(true, TEST_PASSWORD, bob, theirs.id);
    assert.deepEqual([r.status, codeOf(r)], [409, "identity_in_use"]);
    assert.equal(/octo|ann/i.test(JSON.stringify(r.body)), false, "whose it is, is not said");
    assert.deepEqual([await signsIn(bob), await signsIn()], [[false], [true]]);
    // Bob removing his connection of the same person takes nothing from hers.
    ok(await bob.send("POST", `/api/today/connections/${theirs.id}/disconnect`, undefined, ifMatch(theirs.version)));
    assert.deepEqual([await signsIn(), (await signIn(lan)).status], [[true], 200]);
  });

  test("a user who was switched off, or whose account was suspended, is not let in by it", async () => {
    await fresh();
    await h.sql("UPDATE app.users SET disabled_at = now() WHERE id = $1", [ann.userId]);
    assert.equal(codeOf(await signIn(lan)), "identity_not_allowed");
    await h.sql("UPDATE app.users SET disabled_at = NULL WHERE id = $1", [ann.userId]);
    await h.sql("UPDATE app.accounts SET status = 'suspended' WHERE id = $1", [ann.accountId]);
    assert.equal(codeOf(await signIn(lan)), "identity_not_allowed");
    await h.sql("UPDATE app.accounts SET status = 'active' WHERE id = $1", [ann.accountId]);
    assert.equal((await signIn(lan)).status, 200);
  });

  test("whoever asks too often waits, by the address they ask from", async () => {
    await fresh();
    let r = await h.anonymous.send("POST", "/api/auth/microsoft/start");
    for (let i = 0; i < 25 && r.status === 200; i += 1) r = await h.anonymous.send("POST", "/api/auth/microsoft/start");
    assert.deepEqual([r.status, codeOf(r), Number(r.headers.get("retry-after")) > 0], [429, "too_many_attempts", true]);
    assert.equal((await h.signIn("octo")).username, "octo", "the password's own count is another");
    await fresh();
  });

  test("stopped by the switch, in Settings › Account, or with the Teams account itself, it signs nobody in", async () => {
    assert.deepEqual(ok<TodayConnectionsView>(await turn(false)).teams.map((t) => t.signsIn), [false]);
    ok(await turn(false));
    assert.deepEqual([await offered(), codeOf(await signIn(lan))], [false, "identity_not_allowed"]);

    ok(await turn(true));
    const [way] = await waysIn();
    assert.equal((await bob.send("DELETE", `/api/auth/identities/${way?.id}`)).status, 404, "somebody else's");
    assert.equal((await ann.send("DELETE", `/api/auth/identities/${way?.id}`)).status, 204);
    assert.equal((await ann.send("DELETE", `/api/auth/identities/${way?.id}`)).status, 404);
    assert.equal((await ann.send("DELETE", "/api/auth/identities/anything")).status, 404);
    assert.deepEqual([await signsIn(), await waysIn()], [[false], []]);

    ok(await turn(true));
    const now = ok<TodayConnectionsView>(await ann.get("/api/today/connections")).teams[0]?.connection as TodayConnectionView;
    ok(await ann.send("POST", `/api/today/connections/${now.id}/disconnect`, undefined, ifMatch(now.version)));
    assert.deepEqual([await waysIn(), await offered(), codeOf(await signIn(lan))], [[], false, "identity_not_allowed"]);
    const ended = await turn(true);
    assert.deepEqual([ended.status, codeOf(ended)], [409, "not_a_teams_account"]);
    assert.deepEqual(await audited("identity.way_in.microsoft").then((l) => l.filter((x) => x !== "used")), ["allowed", "stopped", "allowed", "stopped", "allowed"]);
  });

  test("a sign-in Microsoft ended costs no way in; with another app it works again once the app does", async () => {
    account = await kit.teams(ann, lan);
    ok(await turn(true));
    microsoft.revoke(lan);
    assert.equal((await ann.send("POST", `/api/today/connections/${account.id}/check`)).status, 409);
    assert.equal((await signIn(lan)).status, 200, "they proved who they are at Microsoft anew");
    const stopped = await turn(true);
    assert.deepEqual([stopped.status, codeOf(stopped)], [409, "not_a_teams_account"], "but it is allowed only for an account that is connected");
    ok(await turn(false));
    assert.deepEqual(await waysIn(), []);
  });

  test("nothing Microsoft gave, and nothing a browser kept, is in what is stored, logged or told", async () => {
    await leaks.assertNowhere(h, microsoft.secrets);
  });
});

test("where Microsoft cannot be used, the page does not offer it and the routes say so", async () => {
  const h = await startHarness({ account: { connect: false } });
  try {
    assert.equal(ok<AuthStatus>(await h.anonymous.get("/api/auth/status")).microsoft, false);
    const r = await h.anonymous.send("POST", "/api/auth/microsoft/start");
    assert.deepEqual([r.status, codeOf(r)], [503, "microsoft_unavailable"]);
    const f = await h.anonymous.send("POST", "/api/auth/microsoft/finish", { state: `sign_in.${randomUUID()}`, code: "code" });
    assert.deepEqual([f.status, codeOf(f)], [409, "sign_in_unknown"]);
  } finally {
    await h.close();
  }
});
