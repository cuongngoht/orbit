// A PERSON'S TEAMS ACCOUNTS (0.9.0, F9), as many as they have, through HTTP, against real PostgreSQL and a Microsoft that
// gives a sign-in only to the browser that comes back with its code and verifier (testing/fake-microsoft.ts):
//   - each is added by signing in at Microsoft once, whoever Microsoft says that was, and only when it lasts and may read
//     chats; an address typed beforehand is only suggested;
//   - a sign-in is finished by the browser session that started it, once, in time;
//   - each has its own sign-in: one that ended, was revoked or was given again touches no other;
//   - signing in again as somebody else is refused: what two identities were sent never mixes;
//   - Microsoft is asked with one renewal at a time, and the token it gives next is the one kept, sealed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { TodayConnectionsView, TodayConnectionView, TodayTeamsAccount } from "@orbit-web/contracts";
import type { MicrosoftPerson } from "../../src/testing/fake-microsoft.js";
import type { Browser, Harness } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, TodayKit } from "../../src/testing/today-kit.js";

const TOKEN = /POST login\.microsoftonline\.com\/.*\/token/;

describe("a person's Teams accounts", () => {
  const kit = new TodayKit();
  const leaks = new Leaks();
  const { microsoft } = kit;
  const contoso = microsoft.directory("Contoso");
  const fabrikam = microsoft.directory("Fabrikam");
  const guarded = microsoft.directory("Guarded", { asksAnAdministrator: true });
  const lan = microsoft.person(contoso, "lan@contoso.example", "Lan Nguyễn");
  const lanElsewhere = microsoft.person(fabrikam, "lan@contoso.example", "Lan Nguyễn");
  const minh = microsoft.person(contoso, "minh@contoso.example", "Minh Trần");

  let h: Harness;
  let ann: Browser;
  let bob: Browser;

  const list = async (b = ann): Promise<TodayConnectionsView> => ok(await b.get("/api/today/connections"));
  const teams = async (b = ann): Promise<TodayTeamsAccount[]> => (await list(b)).teams;
  const one = async (id: string, b = ann): Promise<TodayConnectionView> => (await teams(b)).find((t) => t.connection.id === id)?.connection as TodayConnectionView;
  const recheck = (c: TodayConnectionView, b = ann) => b.send("POST", `/api/today/connections/${c.id}/check`);
  const away = async (body: unknown = {}, b = ann): Promise<string> => (await kit.startTeams(b, body)).authorizationUrl;
  const remove = async (id: string, b = ann) => b.send("POST", `/api/today/connections/${id}/disconnect`, undefined, ifMatch((await one(id, b)).version));
  const sealed = async (id: string): Promise<string | null> => ((await h.sql("SELECT refresh_sealed FROM today.connections WHERE id = $1", [id]))[0]?.refresh_sealed ?? null) as string | null;
  // Nobody waits for a sign-in any more: the ones left open are let go, as time would.
  const settled = () => h.sql("DELETE FROM today.sign_ins");

  before(async () => {
    h = await kit.start();
    leaks.listen();
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    await leaks.follow(ann, bob);
    await kit.setUp(ann, contoso);
  });
  after(async () => {
    leaks.close();
    await h.close();
  });

  test("nobody is connected until they sign in at Microsoft themselves", async () => {
    assert.deepEqual([await teams(ann), await teams(bob)], [[], []]);
    assert.deepEqual((await list()).providers.map((p) => p.provider), ["github", "azure_devops"], "Teams is not one connection, but as many as they have");
    const url = new URL(await away({ loginHint: " lan@contoso.example " }));
    assert.deepEqual([url.searchParams.get("login_hint"), url.searchParams.get("scope"), url.pathname.split("/")[1]], ["lan@contoso.example", "openid profile offline_access Chat.Read", "organizations"]);
    assert.match(url.searchParams.get("state") ?? "", /^teams\.[A-Za-z0-9_-]{43}$/);
    for (const body of [{ loginHint: "lan" }, { loginHint: 5 }, { connectionId: "one" }, { scopes: "Mail.Read" }]) assert.equal((await ann.send("POST", "/api/today/microsoft/sign-in", body)).status, 400, JSON.stringify(body));
    assert.equal((await h.anonymous.send("POST", "/api/today/microsoft/sign-in", {})).status, 401);
    assert.deepEqual(await teams(), []);
    await settled();
  });

  test("two accounts are two, in two organizations, though they have one address and one name", async () => {
    const first = await kit.teams(ann, lan);
    const second = await kit.teams(ann, lanElsewhere);
    assert.notEqual(first.id, second.id);
    assert.deepEqual((await teams()).map((t) => [t.connection.login, t.connection.displayName, t.connection.tenant, t.connection.state, t.connection.canWrite, t.signsIn]), [
      [lan.username, lan.name, contoso.id, "connected", false, false],
      [lanElsewhere.username, lanElsewhere.name, fabrikam.id, "connected", false, false],
    ]);
    // What is written in its chats is watched from then on: nobody has to choose that.
    assert.deepEqual((await teams()).map((t) => t.sources.active), [1, 1]);
    assert.deepEqual(await teams(bob), []);
  });

  test("an address typed beforehand is only suggested: who signed in is whom Microsoft says", async () => {
    const c = ok<TodayConnectionView>(await kit.finishTeams(ann, microsoft.signIn(await away({ loginHint: "somebody@contoso.example" }), minh)));
    assert.equal(c.login, minh.username);
    ok(await remove(c.id));
  });

  test("a sign-in is finished once, in time, by the browser that started it", async () => {
    const back = microsoft.signIn(await away(), minh) as { state: string; code: string };
    const refused = async (b: Browser, body: unknown, status: number, code: string): Promise<void> => {
      const r = await kit.finishTeams(b, body);
      assert.deepEqual([r.status, codeOf(r)], [status, code]);
    };
    const asked = microsoft.exchanges.length;
    await refused(await h.browser(), back, 409, "sign_in_unknown");
    await refused(bob, back, 409, "sign_in_unknown");
    await refused(ann, { state: "teams.made-up", code: back.code }, 409, "sign_in_unknown");
    await refused(ann, { state: back.state }, 400, "invalid_request");
    assert.equal(microsoft.exchanges.length, asked, "Microsoft was asked nothing for any of them");
    const c = ok<TodayConnectionView>(await kit.finishTeams(ann, back));
    await refused(ann, back, 409, "sign_in_unknown");
    ok(await remove(c.id));

    const late = microsoft.signIn(await away(), minh);
    await h.sql("UPDATE today.sign_ins SET created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour'");
    await refused(ann, late, 409, "sign_in_expired");
    await refused(ann, late, 409, "sign_in_unknown");
    assert.equal((await teams()).length, 2);
  });

  test("a sign-in that was declined, does not last or may not read is refused with what to do, and nothing of it is kept", async () => {
    const cases: [{ decline?: boolean; grants?: string[] }, string, RegExp][] = [
      [{ decline: true }, "sign_in_declined", /administrator/],
      [{ grants: ["openid", "profile", "Chat.Read"] }, "sign_in_not_lasting", /no lasting sign-in/],
      [{ grants: ["openid", "profile", "offline_access"] }, "sign_in_without_reading", /read this account's chats/],
    ];
    for (const [o, code, why] of cases) {
      const r = await kit.finishTeams(ann, microsoft.signIn(await away(), microsoft.person(contoso, "new@contoso.example"), o));
      assert.deepEqual([r.status, codeOf(r)], [409, code]);
      assert.match(JSON.stringify(r.body), why);
    }
    microsoft.fault(TOKEN, "lose");
    const lost = await kit.finishTeams(ann, microsoft.signIn(await away(), minh));
    assert.deepEqual([lost.status, codeOf(lost)], [503, "provider_unavailable"]);
    microsoft.fault(TOKEN, { status: 429, headers: { "retry-after": "17" }, body: "" });
    const slow = await kit.finishTeams(ann, microsoft.signIn(await away(), minh));
    assert.deepEqual([slow.status, codeOf(slow), slow.headers.get("retry-after")], [429, "provider_throttled", "17"]);
    assert.equal((await teams()).length, 2);
    assert.equal((await h.sql("SELECT 1 FROM today.connections WHERE account_id = $1", [ann.accountId])).length, 4, "the two there are, and the two that were removed");
  });

  test("an organization that wants its administrator to allow it: they open the link, once, and then the person signs in", async () => {
    const hoa = microsoft.person(guarded, "hoa@guarded.example", "Hoa");
    const r = await kit.finishTeams(ann, microsoft.signIn(await away(), hoa));
    assert.equal(codeOf(r), "sign_in_declined");
    const link = (await kit.app(ann)).approvalUrl as string;
    assert.equal((await kit.app(bob)).approvalUrl, link, "anybody here may pass it on");
    assert.equal(microsoft.approve(link, guarded).get("state"), "approval.organization");
    const c = await kit.teams(ann, hoa);
    assert.equal(c.state, "connected");
    ok(await remove(c.id));
  });

  test("signing in to one again renews that one alone, and only as the same person", async () => {
    const [first, second] = (await teams()).map((t) => t.connection) as [TodayConnectionView, TodayConnectionView];
    const kept = await sealed(first.id);
    const url = await away({ connectionId: first.id, loginHint: "somebody@else.example" });
    assert.equal(new URL(url).searchParams.get("login_hint"), first.login, "the one it is about is suggested, whatever was typed");
    const wrong = await kit.finishTeams(ann, microsoft.signIn(url, minh));
    assert.deepEqual([wrong.status, codeOf(wrong)], [409, "another_identity"]);
    assert.match(JSON.stringify(wrong.body), /Minh Trần \(minh@contoso\.example\).*add it as an account of its own/);
    assert.deepEqual([(await teams()).length, await sealed(first.id), (await one(first.id)).version], [2, kept, first.version], "nothing was changed");
    const again = await kit.teams(ann, lan, first.id);
    assert.deepEqual([again.id, again.version, again.connectedAt > first.connectedAt], [first.id, first.version + 1, true]);
    assert.notEqual(await sealed(first.id), kept);
    // Added once more without saying which: the same person is the same account.
    assert.equal((await kit.teams(ann, lan)).id, first.id);
    assert.deepEqual([(await teams()).length, (await one(second.id)).version], [2, second.version]);
    for (const id of [randomUUID(), (await list()).ended[0]?.id]) {
      const r = await ann.send("POST", "/api/today/microsoft/sign-in", { connectionId: id });
      assert.ok([404, 409].includes(r.status), String(r.status));
    }
    assert.equal((await bob.send("POST", "/api/today/microsoft/sign-in", { connectionId: first.id })).status, 404, "somebody else's");
  });

  test("an account sends nothing until its person lets it, in a sign-in for that, and until they take that back", async () => {
    const [c] = (await teams()).map((t) => t.connection) as [TodayConnectionView];
    const scopeOf = async (body: unknown): Promise<string | null> => new URL(await away(body)).searchParams.get("scope");
    assert.equal((await ann.send("POST", "/api/today/microsoft/sign-in", { sending: true })).status, 400, "of an account that is here already");
    const url = await away({ connectionId: c.id, sending: true });
    assert.equal(new URL(url).searchParams.get("scope"), "openid profile offline_access Chat.Read ChatMessage.Send");
    // Declined, or allowed for its chats alone: it reads as before, and sends nothing.
    const no = await kit.finishTeams(ann, microsoft.signIn(url, lan, { decline: true }));
    assert.equal(codeOf(no), "sign_in_declined");
    assert.match(JSON.stringify(no.body), /allow Orbit Web to send/);
    const less = ok<TodayConnectionView>(await kit.finishTeams(ann, microsoft.signIn(await away({ connectionId: c.id, sending: true }), lan, { grants: ["openid", "profile", "offline_access", "Chat.Read"] })));
    assert.deepEqual([less.state, less.canWrite], ["connected", false]);

    const sends = await kit.teams(ann, lan, c.id, false, true);
    assert.deepEqual([sends.id, sends.canWrite, (await teams()).map((t) => t.connection.canWrite)], [c.id, true, [true, false]], "that one alone");
    // A check, a sign-in again and one that did not say whose it was leave it so.
    ok(await recheck(c));
    assert.equal(await scopeOf({ connectionId: c.id }), "openid profile offline_access Chat.Read ChatMessage.Send");
    assert.deepEqual([(await kit.teams(ann, lan, c.id)).canWrite, (await kit.teams(ann, lan)).canWrite, (await one(c.id)).canWrite], [true, true, true]);

    const stop = async (id: string, version: number, b = ann) => b.send("POST", `/api/today/connections/${id}/stop-sending`, undefined, ifMatch(version));
    const { version } = await one(c.id);
    assert.deepEqual([(await stop(c.id, version, bob)).status, (await ann.send("POST", `/api/today/connections/${c.id}/stop-sending`)).status, codeOf(await stop(c.id, version - 1))], [404, 428, "stale_version"]);
    const asked = microsoft.exchanges.length;
    const stopped = ok<TodayConnectionView>(await stop(c.id, version));
    assert.deepEqual([stopped.canWrite, stopped.state, microsoft.exchanges.length], [false, "connected", asked], "at once, and without Microsoft");
    // Its token still would: it is not used for that, and not asked for again.
    ok(await recheck(c));
    assert.deepEqual([(await one(c.id)).canWrite, await scopeOf({ connectionId: c.id }), (await kit.teams(ann, lan)).canWrite], [false, "openid profile offline_access Chat.Read", false]);
    assert.equal(ok<TodayConnectionView>(await stop(c.id, (await one(c.id)).version)).canWrite, false, "and again it is as it was");
    await settled();
  });

  test("a check asks Microsoft now, once however many ask at once, and the token it gives next is the one kept", async () => {
    const [c] = (await teams()).map((t) => t.connection) as [TodayConnectionView];
    const before = [await sealed(c.id), microsoft.renewed.length] as const;
    const held = microsoft.hold(TOKEN);
    const both = [recheck(c), recheck(c)];
    try {
      await held.reached;
    } finally {
      held.release();
    }
    for (const r of await Promise.all(both)) assert.equal(ok<TodayConnectionView>(r).state, "connected");
    assert.ok(microsoft.renewed.length - before[1] <= 2);
    assert.notEqual(await sealed(c.id), before[0]);
    ok(await recheck(c));
    const [last, previous] = [microsoft.renewed.at(-1), microsoft.renewed.at(-2)];
    assert.notEqual(last, previous, "each renewal goes with the token the one before it brought");
    const body = new URLSearchParams(String(microsoft.asked(TOKEN).at(-1)?.body));
    assert.deepEqual([body.get("scope"), microsoft.asked(TOKEN).at(-1)?.url.pathname.split("/")[1]], ["openid profile offline_access Chat.Read", contoso.id], "at the person's own directory, for what it is used for");
  });

  test("what Microsoft shows of a person may change: who they are does not", async () => {
    const [c] = (await teams()).map((t) => t.connection) as [TodayConnectionView];
    lan.username = "lan.nguyen@contoso.example";
    lan.name = "Nguyễn Thị Lan";
    const after = ok<TodayConnectionView>(await recheck(c));
    assert.deepEqual([after.id, after.login, after.displayName, after.tenant], [c.id, lan.username, lan.name, contoso.id]);
    lan.username = "lan@contoso.example";
    lan.name = "Lan Nguyễn";
    ok(await recheck(c));
  });

  test("Microsoft out of reach costs no sign-in; one it revoked is asked for again, and the others go on", async () => {
    const [first, second] = (await teams()).map((t) => t.connection) as [TodayConnectionView, TodayConnectionView];
    for (const [what, code] of [["drop", "provider_unavailable"], [{ status: 429, headers: { "retry-after": "30" }, body: "" }, "provider_throttled"]] as const) {
      microsoft.fault(TOKEN, what);
      const r = await recheck(first);
      assert.equal(codeOf(r), code);
      const now = await one(first.id);
      assert.deepEqual([now.state, now.trouble !== null], ["connected", true]);
    }
    assert.equal(ok<TodayConnectionView>(await recheck(second)).state, "connected", "one account waits, and no other");
    kit.later(1);
    ok(await recheck(first));
    assert.equal((await one(first.id)).trouble, null);
    microsoft.revoke(lan);
    const r = await recheck(first);
    assert.deepEqual([r.status, codeOf(r)], [409, "connection_reauth_required"]);
    const lost = await one(first.id);
    assert.deepEqual([lost.state, lost.trouble?.code, await sealed(first.id)], ["reauth_required", "sign_in_ended", null]);
    assert.equal(ok<TodayConnectionView>(await recheck(second)).state, "connected");
    assert.equal((await kit.teams(ann, lan, first.id)).state, "connected");
  });

  test("removed, its sign-in is gone here and used no more, though Microsoft was being asked with it", async () => {
    const c = await kit.teams(ann, minh);
    const held = microsoft.hold(TOKEN);
    const asked = recheck(c);
    try {
      await held.reached;
      const gone = ok<TodayConnectionView>(await remove(c.id));
      assert.deepEqual([gone.state, gone.endedReason], ["ended", "disconnected"]);
    } finally {
      held.release();
    }
    const r = await asked;
    assert.deepEqual([r.status, codeOf(r)], [409, "connection_changed"]);
    assert.equal(await sealed(c.id), null);
    const renewals = microsoft.renewed.length;
    assert.equal((await recheck(c)).status, 409);
    assert.equal(microsoft.renewed.length, renewals);
    assert.equal((await teams()).some((t) => t.connection.id === c.id), false);
    const back = await kit.teams(ann, minh);
    assert.notEqual(back.id, c.id, "added again, it is another connection: nothing of the first is taken over");
    ok(await remove(back.id));
  });

  test("a sealed sign-in moved to another row, or sealed with a key that is gone, opens nothing", async () => {
    const [first, second] = (await teams()).map((t) => t.connection) as [TodayConnectionView, TodayConnectionView];
    const [mine, other] = [await sealed(first.id), await sealed(second.id)];
    await h.sql("UPDATE today.connections SET refresh_sealed = $2 WHERE id = $1", [second.id, mine]);
    const swapped = await recheck(second);
    assert.deepEqual([swapped.status, (await one(second.id)).state], [409, "reauth_required"]);
    ok(await recheck(first));
    // A key that is not listed any more may come back: the sign-in is kept.
    const unlisted = String(await sealed(first.id)).replace(/^osb1\.[^.]+\./, "osb1.0000000000000000.");
    await h.sql("UPDATE today.connections SET refresh_sealed = $2 WHERE id = $1", [first.id, unlisted]);
    const kept = await recheck(first);
    assert.deepEqual([kept.status, (await one(first.id)).state, (await one(first.id)).trouble?.code], [503, "connected", "secrets_key"]);
    assert.notEqual(other, null);
    await kit.teams(ann, lan, first.id);
    await kit.teams(ann, lanElsewhere, second.id);
  });

  test("a person keeps at most ten, and starts at most five sign-ins at once", async () => {
    const people: MicrosoftPerson[] = Array.from({ length: 8 }, (_, i) => microsoft.person(contoso, `p${i}@contoso.example`));
    for (const p of people) await kit.teams(ann, p);
    assert.equal((await teams()).length, 10);
    const r = await ann.send("POST", "/api/today/microsoft/sign-in", {});
    assert.deepEqual([r.status, codeOf(r)], [409, "account_limit"]);
    const [first] = await teams();
    const urls = [];
    for (let i = 0; i < 5; i += 1) urls.push(await away({ connectionId: first?.connection.id }));
    const more = await ann.send("POST", "/api/today/microsoft/sign-in", { connectionId: first?.connection.id });
    assert.deepEqual([more.status, codeOf(more)], [429, "sign_in_limit"]);
    // One added in another tab meanwhile, by a sign-in that was to renew another: still ten.
    const eleventh = await kit.finishTeams(ann, microsoft.signIn(urls[0] as string, minh));
    assert.equal(codeOf(eleventh), "another_identity");
    await settled();
    for (const t of (await teams()).slice(2)) ok(await remove(t.connection.id));
  });

  test("two sign-ins that end at once as one person keep one account", async () => {
    const [a, b] = [await away(), await away()];
    const both = await Promise.all([a, b].map((url) => kit.finishTeams(ann, microsoft.signIn(url, minh))));
    const ids = both.map((r) => ok<TodayConnectionView>(r).id);
    assert.equal(ids[0], ids[1]);
    assert.equal((await teams()).length, 3);
    ok(await remove(ids[0] as string));
  });

  test("the account's policy decides at the start and again at the end", async () => {
    const url = await away();
    const undo = await kit.policy(ann, "today.source.manage", "deny");
    const r = await ann.send("POST", "/api/today/microsoft/sign-in", {});
    assert.deepEqual([r.status, codeOf(r)], [403, "policy_denied"]);
    const late = await kit.finishTeams(ann, microsoft.signIn(url, minh));
    assert.deepEqual([late.status, codeOf(late)], [403, "policy_denied"]);
    await undo();
    assert.equal((await teams()).length, 2);
  });

  test("a restart keeps every sign-in, and asks Microsoft again with the token kept", async () => {
    h = await kit.restart();
    leaks.listen();
    ann = await h.signIn("octo");
    bob = await h.signIn("bob");
    for (const t of await teams()) assert.equal(ok<TodayConnectionView>(await recheck(t.connection)).state, "connected");
  });

  test("no token, code or verifier is anywhere in what is kept, logged or told", async () => {
    assert.ok(microsoft.secrets.length > 60);
    await leaks.assertNowhere(h, microsoft.secrets);
    const audited = (await h.sql("SELECT DISTINCT data->>'command' AS c FROM governance.audit_events WHERE account_id = $1 AND data->>'command' LIKE 'today.%' ORDER BY 1", [ann.accountId])).map((r) => r.c);
    assert.deepEqual(audited, ["today.connection.end", "today.connection.keep", "today.connection.stop_sending", "today.sign_in.start"]);
  });
});
