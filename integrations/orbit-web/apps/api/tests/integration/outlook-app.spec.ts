// OUTLOOK MAILBOXES THROUGH THE INSTALLATION'S ONE MICROSOFT APP (0.9.0, F9), over HTTP, against real PostgreSQL and a
// Microsoft that holds every request to the app's certificate (testing/fake-microsoft.ts): nothing to register but that
// app; a sign-in that comes back to the app's own page and says it is a mailbox's; what a mailbox may do is what its person
// asked for here, whatever else they allowed the app; and what a change of the app does to a mailbox. An operator's own
// registration, where there is one, is used instead and as before.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { EmailConnectionView, EmailSetupView, MicrosoftAppView, StartedEmailSignIn } from "@orbit-web/contracts";
import type { EntraApp } from "../../src/testing/fake-microsoft.js";
import type { Browser, Harness, Reply } from "../../src/testing/harness.js";
import { Leaks } from "../../src/testing/leaks.js";
import { codeOf, ifMatch, ok, PUBLIC_ORIGIN, TodayKit } from "../../src/testing/today-kit.js";

const SIGN_INS = "/api/email/sign-ins";

describe("Outlook through the installation's Microsoft app", () => {
  const kit = new TodayKit();
  const leaks = new Leaks();
  const { microsoft } = kit;
  const contoso = microsoft.directory("Contoso");
  const lan = microsoft.person(contoso, "lan@contoso.example", "Lan Nguyễn");

  let h: Harness;
  let ann: Browser;
  let bob: Browser;
  let entra: EntraApp;
  let mailbox: EmailConnectionView;

  const setup = async (b = ann): Promise<EmailSetupView> => ok(await b.get("/api/email/setup"));
  const outlook = async (b = ann) => (await setup(b)).providers.find((p) => p.provider === "microsoft");
  const start = async (body: Record<string, unknown> = {}, b = ann): Promise<StartedEmailSignIn> => {
    const r = await b.send("POST", SIGN_INS, { provider: "microsoft", ...body });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    return r.body as StartedEmailSignIn;
  };
  const finish = (back: unknown, b = ann): Promise<Reply> => b.send("POST", `${SIGN_INS}/finish`, back);
  const connect = async (body: Record<string, unknown> = {}, b = ann): Promise<EmailConnectionView> => {
    const r = await finish(microsoft.signIn((await start(body, b)).authorizationUrl, lan), b);
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    return r.body as EmailConnectionView;
  };
  const check = async (id = mailbox.id): Promise<EmailConnectionView> => ok(await ann.send("POST", `/api/email/connections/${id}/check`));
  const app = (): Promise<MicrosoftAppView> => kit.app(ann);

  before(async () => {
    h = await kit.start();
    leaks.listen();
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    await leaks.follow(ann);
  });
  after(async () => {
    leaks.close();
    await h.close();
  });

  test("before the app is set up, no Outlook mailbox can be connected, and the person is told where that is done", async () => {
    assert.deepEqual(await setup(), { providers: [{ provider: "microsoft", available: false, approval: null }, { provider: "google", available: false, approval: null }], redirectUri: `${PUBLIC_ORIGIN}/oauth/email/callback.html` });
    const r = await ann.send("POST", SIGN_INS, { provider: "microsoft" });
    assert.deepEqual([r.status, codeOf(r)], [503, "email_provider_unavailable"]);
    assert.match(JSON.stringify(r.body), /Settings › Connections › Microsoft Teams/);
  });

  test("with it, a person connects theirs through the same app, for reading alone unless they ask to send", async () => {
    entra = await kit.setUp(ann, contoso);
    const said = await outlook();
    assert.equal(said?.available, true);
    assert.deepEqual([/Mail\.Send/.test(said?.approval?.read ?? ""), /Mail\.Send/.test(said?.approval?.send ?? ""), new URL(said?.approval?.read ?? "").searchParams.get("state")], [false, true, "approval.mailboxes"]);
    const url = new URL((await start()).authorizationUrl);
    assert.deepEqual([url.searchParams.get("client_id"), url.searchParams.get("redirect_uri"), url.pathname.split("/")[1]], [entra.clientId, `${PUBLIC_ORIGIN}/oauth/microsoft/callback.html`, "organizations"]);
    assert.match(url.searchParams.get("state") ?? "", /^mailbox\.[A-Za-z0-9_-]{43}$/);
    mailbox = await connect();
    assert.deepEqual([mailbox.mailbox, mailbox.state, mailbox.canRead, mailbox.canSend], [lan.username, "connected", true, false]);
    assert.equal((await check()).lastError, null);
    assert.deepEqual((await app()).uses, { teamsAccounts: 0, mailboxes: 1, signIns: 0 });
  });

  test("what a person allowed the app elsewhere gives this mailbox nothing: it sends only once they ask for it here", async () => {
    // Another account of this installation connects the same mailbox, and lets it send: Microsoft names both from now on.
    const theirs = await connect({ send: true }, bob);
    assert.equal(theirs.canSend, true);
    await kit.teams(ann, lan);
    const now = await check();
    assert.ok(now.scopes.includes("Mail.Send") && now.scopes.includes("Chat.Read"), "Microsoft says all the person allowed the app");
    assert.equal(now.canSend, false);
    const sending = await connect({ connectionId: mailbox.id, send: true });
    assert.deepEqual([sending.id, sending.canSend], [mailbox.id, true]);
    assert.equal((await check()).canSend, true);
    assert.equal((await connect({ connectionId: mailbox.id })).canSend, false, "signed in to again for reading alone");
    // Nor does a mailbox's sign-in read chats.
    const [account] = (ok<{ teams: { connection: { canWrite: boolean } }[] }>(await ann.get("/api/today/connections"))).teams;
    assert.equal(account?.connection.canWrite, false);
  });

  test("another certificate costs no mailbox its sign-in; without the app each keeps it, and says what is missing", async () => {
    ok(await ann.send("POST", "/api/microsoft/app/certificates", undefined, ifMatch((await app()).version)));
    await kit.certify(ann, entra);
    entra.certificates.shift();
    assert.equal((await check()).lastError, null);

    const ids = { clientId: entra.clientId, tenantId: contoso.id, audience: "organizations" };
    ok(await ann.send("DELETE", "/api/microsoft/app", undefined, ifMatch((await app()).version)));
    assert.equal((await outlook())?.available, false);
    const without = await check();
    assert.equal(without.state, "connected");
    assert.match(without.lastError ?? "", /no longer has a Microsoft registration.*Settings › Connections/);
    ok(await ann.send("PUT", "/api/microsoft/app", ids, ifMatch((await app()).version)));
    await kit.certify(ann, entra);
    assert.deepEqual([(await check()).lastError, (await check()).state], [null, "connected"], "the same app again: the sign-in there was works again");
  });

  test("another app is not the one the person allowed: the mailbox asks for them again", async () => {
    entra = await kit.setUp(ann, contoso);
    const now = await check();
    assert.deepEqual([now.state, now.lastError !== null], ["reauth_required", true]);
    assert.equal((await connect({ connectionId: mailbox.id })).state, "connected");
  });

  test("nothing Microsoft gave is anywhere but sealed", async () => {
    await leaks.assertNowhere(h, microsoft.secrets);
  });
});

test("a registration of the operator's own is used instead, and the app is told it serves no mailbox", async () => {
  const kit = new TodayKit();
  const h = await kit.start({ env: { ORBIT_WEB_EMAIL_MICROSOFT_CLIENT_ID: "the-operators-own-app", ORBIT_WEB_EMAIL_MICROSOFT_CLIENT_SECRET: "its-secret" } });
  try {
    const ann = h.owner as Browser;
    await kit.setUp(ann, kit.microsoft.directory("Contoso"));
    const r = await ann.send("POST", SIGN_INS, { provider: "microsoft" });
    const url = new URL((r.body as StartedEmailSignIn).authorizationUrl);
    assert.deepEqual([url.searchParams.get("client_id"), url.searchParams.get("redirect_uri"), url.pathname.split("/")[1]], ["the-operators-own-app", `${PUBLIC_ORIGIN}/oauth/email/callback.html`, "common"]);
    assert.match(url.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual([(await kit.app(ann)).uses?.mailboxes, ok<EmailSetupView>(await ann.get("/api/email/setup")).providers[0]?.approval], [0, null]);
  } finally {
    await h.close();
  }
});
