// MAILBOX CONNECTIONS (0.8.2), end to end through HTTP on PostgreSQL, with fake Microsoft- and Google-like providers
// that hold a sign-in to what the real ones are held to (a code good once, for its PKCE verifier and its address): a
// person connects a mailbox by their own sign-in; the sign-in is finished once, by the browser session of the account
// that started it, within its ten minutes; a sign-in that the provider declined, that lasts no longer than its first
// token, that cannot read mail, or that the provider refused connects nothing; one connection per mailbox in an account
// (counted under the account's own lock), and a sign-in again keeps its mailbox; a check renews the sign-in (sealing
// again a refresh token the provider replaced) and says what it found; a sign-in the provider no longer honours is
// forgotten; a disconnect forgets it at once and asks Google to end it unless another account still holds one to that
// mailbox; the account's policy decides at the start and again at the finish; a sign-in refused after the provider gave
// it is ended at Google where nobody else holds one to that mailbox; what a renewal learns is written only while the
// sign-in it used is still the one kept; a kept sign-in sealed with a key the installation no longer lists is kept and
// said, never forgotten; the page a provider sends a person back to is never kept by a cache; and nothing a provider
// handed out or was handed -- a code, a verifier, a token -- is found in clear in any answer, in the log, or anywhere
// in the database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Logger } from "@nestjs/common";
import { EMAIL_CALLBACK_PATH, EMAIL_LIMITS, type EmailConnectionView, type EmailSetupView, type RevisionView, type StartedEmailSignIn } from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { EmailAccess } from "../../src/contexts/email/application/email-access.js";
import { EMAIL_PROVIDERS, EmailProviderError } from "../../src/contexts/email/application/email-provider.port.js";
import { EmailConnectionRepository } from "../../src/contexts/email/infrastructure/connections.repository.js";
import { refreshTokenBinding } from "../../src/contexts/email/infrastructure/sealing.js";
import { Db } from "../../src/infra/db/db.js";
import { SecretBox } from "../../src/infra/security/secret-box.js";
import { FAKE_READ, FAKE_REDIRECT_URI, FAKE_SEND, FakeEmail, type FakeMailbox } from "../../src/testing/fake-email.js";
import { startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const SIGN_INS = "/api/email/sign-ins";
const FINISH = `${SIGN_INS}/finish`;
const CONNECTIONS = "/api/email/connections";
const MINUTE = 60_000;
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const code = (r: Reply): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const details = (r: Reply): Record<string, unknown> => (r.body as { error?: { details?: Record<string, unknown> } }).error?.details ?? {};
const stateOf = (url: string): string => new URL(url).searchParams.get("state") ?? "";
const digestOf = (state: string): string => createHash("sha256").update("orbit-web/email/sign-in-state\0").update(state).digest("hex");

const mailbox = (subject: string, address: string, displayName: string | null = null): FakeMailbox => ({ subject, mailbox: address, displayName });
const ADA = mailbox("ms-ada", "ada@contoso.example", "Ada Lovelace");
const GRACE = mailbox("ms-grace", "grace@contoso.example", "Grace Hopper");
const KATHERINE = mailbox("ms-katherine", "katherine@contoso.example");
const ANNIE = mailbox("ms-annie", "annie@contoso.example");
const LIN = mailbox("lin@gmail.example", "lin@gmail.example");
const MAY = mailbox("may@gmail.example", "may@gmail.example");
const RADIA = mailbox("radia@gmail.example", "radia@gmail.example");
const INES = mailbox("ines@gmail.example", "ines@gmail.example");
const HEDY = mailbox("ms-hedy", "hedy@contoso.example");
const MARGARET = mailbox("ms-margaret", "margaret@contoso.example");
const DOROTHY = mailbox("ms-dorothy", "dorothy@contoso.example");
const JOAN = mailbox("joan@gmail.example", "joan@gmail.example");
const SHAFI = mailbox("shafi@gmail.example", "shafi@gmail.example");
const KAREN = mailbox("karen@gmail.example", "karen@gmail.example");
const FRANCES = mailbox("frances@gmail.example", "frances@gmail.example");
const BARBARA = mailbox("barbara@gmail.example", "barbara@gmail.example");

// Until `done` holds (polled between turns of the event loop, so every continuation already due has run).
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done(), `never: ${what}`);
}

describe("mailbox connections", () => {
  const fake = new FakeEmail();
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let stranger: Browser;
  // Every answer Orbit Web gave in this suite, as text: none may hold a code, a verifier or a token.
  const said: string[] = [];
  // Every sign-in's state: what the database keeps only as a digest.
  const states: string[] = [];
  // Everything Orbit Web logged while the suite ran: none may hold a code, a verifier or a token either.
  const logged: string[] = [];

  const heard = (r: Reply): Reply => {
    said.push(JSON.stringify(r.body));
    return r;
  };
  const send = async (as: Browser, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> => heard(method === "GET" ? await as.get(path, headers) : await as.send(method, path, body, headers));
  const ok = <T>(r: Reply, status = 200): T => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  const start = async (as: Browser, body: Record<string, unknown>): Promise<StartedEmailSignIn> => {
    const s = ok<StartedEmailSignIn>(await send(as, "POST", SIGN_INS, body), 201);
    states.push(stateOf(s.authorizationUrl));
    return s;
  };
  // A sign-in from start to finish: the person signs in at the provider as `who` and their browser comes back.
  const signIn = async (as: Browser, provider: "microsoft" | "google", who: FakeMailbox, o: { send?: boolean; grants?: string[]; connectionId?: string } = {}): Promise<Reply> => {
    const s = await start(as, { provider, send: o.send ?? false, ...(o.connectionId === undefined ? {} : { connectionId: o.connectionId }) });
    return send(as, "POST", FINISH, fake[provider].signIn(s.authorizationUrl, who, { grants: o.grants }));
  };
  const connect = async (as: Browser, provider: "microsoft" | "google", who: FakeMailbox, o: { send?: boolean } = {}): Promise<EmailConnectionView> => ok<EmailConnectionView>(await signIn(as, provider, who, o));
  const row = async (id: string): Promise<Record<string, unknown>> => {
    const [r] = await h.sql("SELECT state, refresh_sealed, version, subject FROM email.connections WHERE id = $1", [id]);
    assert.ok(r !== undefined, "no such connection row");
    return r;
  };
  const count = async (sql: string, account = accountId): Promise<number> => Number((await h.sql(sql, [account]))[0]?.n ?? 0);
  const connections = (account = accountId): Promise<number> => count("SELECT count(*) AS n FROM email.connections WHERE account_id = $1", account);
  const openSignIns = (account = accountId): Promise<number> => count("SELECT count(*) AS n FROM email.sign_ins WHERE account_id = $1", account);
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
    h = await startHarness({ overrides: [[EMAIL_PROVIDERS, fake]] });
    // The harness logs nothing; from here on, what Orbit Web would log is kept for the suite to read.
    const keep =
      (level: string) =>
      (message: unknown, ...rest: unknown[]): void =>
        void logged.push([level, message, ...rest].map(String).join(" "));
    Logger.overrideLogger({ log: keep("log"), error: keep("error"), warn: keep("warn"), debug: keep("debug"), verbose: keep("verbose"), fatal: keep("fatal") });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    await office(b, "Mail office");
    stranger = await h.as("email-stranger");
    await office(stranger, "Another office");
  });
  after(async () => h?.close());

  test("a mailbox is connected only at a provider the installation registered Orbit Web with, which sends the person back to Orbit Web's own page", async () => {
    assert.deepEqual(ok<EmailSetupView>(await send(b, "GET", "/api/email/setup")), { providers: [{ provider: "microsoft", available: true, approval: null }, { provider: "google", available: true, approval: null }], redirectUri: FAKE_REDIRECT_URI });
    fake.unregistered.add("google");
    try {
      assert.deepEqual(ok<EmailSetupView>(await send(b, "GET", "/api/email/setup")).providers.map((p) => [p.provider, p.available]), [["microsoft", true], ["google", false]]);
      const r = await send(b, "POST", SIGN_INS, { provider: "google" });
      assert.deepEqual([r.status, code(r)], [503, "email_provider_unavailable"]);
      assert.match(JSON.stringify(r.body), /ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID/);
    } finally {
      fake.unregistered.delete("google");
    }
    fake.redirectUri = null;
    try {
      assert.deepEqual(ok<EmailSetupView>(await send(b, "GET", "/api/email/setup")), { providers: [{ provider: "microsoft", available: false, approval: null }, { provider: "google", available: false, approval: null }], redirectUri: null });
      const r = await send(b, "POST", SIGN_INS, { provider: "microsoft" });
      assert.deepEqual([r.status, code(r)], [503, "email_unavailable"]);
      assert.match(JSON.stringify(r.body), /ORBIT_WEB_PUBLIC_ORIGIN/);
    } finally {
      fake.redirectUri = FAKE_REDIRECT_URI;
    }
    assert.equal(await openSignIns(), 0, "a refused start left a sign-in");
    // What the request may say is the contract's: no scope, no address to come back to.
    const asked = await send(b, "POST", SIGN_INS, { provider: "microsoft", scope: "Mail.ReadWrite", redirectUri: "https://evil.example/cb" });
    assert.equal(asked.status, 400);
  });

  test("a person connects a mailbox by signing in: PKCE (S256), the state kept only as a digest, the verifier and the refresh token only sealed", async () => {
    const before = { ...fake.microsoft.calls };
    const s = await start(b, { provider: "microsoft" });
    const expiresIn = Date.parse(s.expiresAt) - Date.now();
    assert.ok(expiresIn > EMAIL_LIMITS.signInMinutes * MINUTE - MINUTE && expiresIn <= EMAIL_LIMITS.signInMinutes * MINUTE, s.expiresAt);
    const url = new URL(s.authorizationUrl);
    assert.equal(url.origin, "https://microsoft.fake");
    const q = url.searchParams;
    assert.deepEqual([q.get("response_type"), q.get("code_challenge_method"), q.get("redirect_uri"), q.get("scope"), q.get("login_hint")], ["code", "S256", FAKE_REDIRECT_URI, FAKE_READ, null]);
    assert.match(q.get("state") ?? "", /^[A-Za-z0-9_-]{43}$/, "a state of 256 random bits");
    assert.match(q.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
    const [kept] = await h.sql("SELECT state_digest, verifier_sealed, session_id IS NOT NULL AS bound, send, connection_id FROM email.sign_ins WHERE account_id = $1", [accountId]);
    assert.deepEqual([kept?.state_digest, kept?.bound, kept?.send, kept?.connection_id], [digestOf(q.get("state") ?? ""), true, false, null]);

    const c = ok<EmailConnectionView>(await send(b, "POST", FINISH, fake.microsoft.signIn(s.authorizationUrl, ADA)));
    assert.deepEqual(
      [c.provider, c.mailbox, c.displayName, c.state, c.canRead, c.canSend, c.scopes, c.lastError, c.connectedBy, c.disconnectedAt, c.disconnectedBy, c.version],
      ["microsoft", ADA.mailbox, ADA.displayName, "connected", true, false, [FAKE_READ], null, `owner:${accountId}`, null, null, 1],
    );
    assert.ok(c.checkedAt !== null && c.connectedAt === c.checkedAt);
    assert.deepEqual([fake.microsoft.calls.exchange - before.exchange, fake.microsoft.calls.identity - before.identity], [1, 1]);
    assert.equal(await openSignIns(), 0, "a finished sign-in is kept");
    assert.deepEqual(ok<EmailConnectionView>(await send(b, "GET", `${CONNECTIONS}/${c.id}`)), c);
    assert.ok(ok<EmailConnectionView[]>(await send(b, "GET", CONNECTIONS)).some((x) => x.id === c.id && x.version === 1));
    const r = await row(c.id);
    assert.deepEqual([r.state, r.subject, typeof r.refresh_sealed], ["connected", ADA.subject, "string"]);
    // The verifier the provider was handed was the one whose challenge the sign-in started with; it and every token are
    // sealed or forgotten.
    for (const secret of fake.microsoft.secrets) {
      assert.ok(!String(r.refresh_sealed).includes(secret) && !String(kept?.verifier_sealed).includes(secret), "a secret kept in clear");
    }
    const audit = await h.sql("SELECT data->>'command' AS command FROM governance.audit_events WHERE account_id = $1 AND data->>'command' LIKE 'email.%' ORDER BY seq", [accountId]);
    assert.deepEqual(audit.map((a) => a.command), ["email.sign_in.start", "email.connection.connect"]);
  });

  test("a sign-in is finished once, and only by the browser session -- of the account -- that started it", async () => {
    const before = fake.google.calls.exchange;
    const s = await start(b, { provider: "google" });
    const answer = fake.google.signIn(s.authorizationUrl, RADIA);
    const otherSession = await h.browser();
    for (const other of [otherSession, stranger]) {
      const r = await send(other, "POST", FINISH, answer);
      assert.deepEqual([r.status, code(r)], [409, "sign_in_unknown"]);
    }
    assert.equal(fake.google.calls.exchange, before, "another session's finish reached the provider");
    assert.equal(await openSignIns(), 1, "another session's finish took the sign-in");
    const c = ok<EmailConnectionView>(await send(b, "POST", FINISH, answer));
    assert.deepEqual([c.provider, c.mailbox, c.state], ["google", RADIA.mailbox, "connected"]);
    const again = await send(b, "POST", FINISH, answer);
    assert.deepEqual([again.status, code(again)], [409, "sign_in_unknown"]);
    const made = await send(b, "POST", FINISH, { state: "A".repeat(43), code: "code-anything" });
    assert.deepEqual([made.status, code(made)], [409, "sign_in_unknown"]);
    assert.equal(fake.google.calls.exchange, before + 1, "a code was exchanged more than once");
    assert.equal(await connections(stranger.accountId as string), 0);
  });

  test("a sign-in runs out after its minutes, and one the provider declined connects nothing", async () => {
    const before = { connections: await connections(), exchange: fake.microsoft.calls.exchange };
    const s = await start(b, { provider: "microsoft" });
    await h.sql("UPDATE email.sign_ins SET created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE state_digest = $1", [digestOf(stateOf(s.authorizationUrl))]);
    const answer = fake.microsoft.signIn(s.authorizationUrl, KATHERINE);
    const late = await send(b, "POST", FINISH, answer);
    assert.deepEqual([late.status, code(late)], [409, "sign_in_expired"]);
    const again = await send(b, "POST", FINISH, answer);
    assert.deepEqual([again.status, code(again)], [409, "sign_in_unknown"], "a sign-in that ran out was not taken");

    const d = await start(b, { provider: "microsoft" });
    const declined = await send(b, "POST", FINISH, { state: stateOf(d.authorizationUrl), error: "access_denied" });
    assert.deepEqual([declined.status, code(declined), details(declined)], [409, "sign_in_declined", { providerError: "access_denied" }]);
    assert.match(JSON.stringify(declined.body), /declined/);
    const thenCode = await send(b, "POST", FINISH, { state: stateOf(d.authorizationUrl), code: "code-anything" });
    assert.deepEqual([thenCode.status, code(thenCode)], [409, "sign_in_unknown"]);
    assert.deepEqual([await connections(), await openSignIns(), fake.microsoft.calls.exchange], [before.connections, 0, before.exchange]);
  });

  test("a sign-in with no lasting access, one that cannot read mail, and one the provider refuses connect nothing, and say why", async () => {
    const before = await connections();
    fake.microsoft.behaviour.lasting = false;
    try {
      const r = await signIn(b, "microsoft", KATHERINE);
      assert.deepEqual([r.status, code(r)], [409, "sign_in_not_lasting"]);
    } finally {
      fake.microsoft.behaviour.lasting = true;
    }
    for (const grants of [[], [FAKE_SEND]]) {
      const r = await signIn(b, "microsoft", KATHERINE, { send: true, grants });
      assert.deepEqual([r.status, code(r)], [409, "sign_in_without_reading"], JSON.stringify(grants));
    }
    // A code the provider does not know (or knows as used): the provider no longer honours it.
    const s = await start(b, { provider: "microsoft" });
    fake.microsoft.signIn(s.authorizationUrl, KATHERINE);
    const unknown = await send(b, "POST", FINISH, { state: stateOf(s.authorizationUrl), code: "code-made-up" });
    assert.deepEqual([unknown.status, code(unknown)], [409, "sign_in_refused"]);
    assert.match(JSON.stringify(unknown.body), /invalid_grant/);

    fake.microsoft.next.exchange = new EmailProviderError("throttled", "Finishing the sign-in: the provider asks Orbit Web to wait (429)", 30_000);
    const throttled = await signIn(b, "microsoft", KATHERINE);
    assert.deepEqual([throttled.status, code(throttled), throttled.headers.get("retry-after")], [429, "provider_throttled", "30"]);
    fake.microsoft.next.identity = new EmailProviderError("unavailable", "Reading whose mailbox this is: the provider could not be reached (connect)");
    const unavailable = await signIn(b, "microsoft", KATHERINE);
    assert.deepEqual([unavailable.status, code(unavailable)], [503, "provider_unavailable"]);
    fake.microsoft.next.identity = new EmailProviderError("registration", "Reading whose mailbox this is: the provider refused Orbit Web's registration (invalid_client)");
    const registration = await signIn(b, "microsoft", KATHERINE);
    assert.deepEqual([registration.status, code(registration)], [503, "provider_unavailable"]);
    assert.deepEqual([await connections(), await openSignIns()], [before, 0]);
  });

  test("an account connects a mailbox once; signing in to it again keeps its mailbox, and may ask for more", async () => {
    const g = await connect(b, "microsoft", GRACE);
    const twice = await signIn(b, "microsoft", GRACE);
    assert.deepEqual([twice.status, code(twice), details(twice)], [409, "mailbox_connected", { connectionId: g.id }]);

    const s = await start(b, { provider: "microsoft", send: true, connectionId: g.id });
    const url = new URL(s.authorizationUrl);
    assert.deepEqual([url.searchParams.get("login_hint"), url.searchParams.get("scope")], [GRACE.mailbox, `${FAKE_READ} ${FAKE_SEND}`]);
    const sending = ok<EmailConnectionView>(await send(b, "POST", FINISH, fake.microsoft.signIn(s.authorizationUrl, GRACE)));
    assert.deepEqual([sending.id, sending.version, sending.canSend, sending.scopes, sending.state], [g.id, 2, true, [FAKE_READ, FAKE_SEND], "connected"]);
    assert.ok(Date.parse(sending.connectedAt) >= Date.parse(g.connectedAt));

    const switched = await signIn(b, "microsoft", ANNIE, { connectionId: g.id });
    assert.deepEqual([switched.status, code(switched)], [409, "mailbox_switch"]);
    const kept = ok<EmailConnectionView>(await send(b, "GET", `${CONNECTIONS}/${g.id}`));
    assert.deepEqual([kept.mailbox, kept.version, kept.state, kept.canSend], [GRACE.mailbox, 2, "connected", true]);
    assert.equal(await count("SELECT count(*) AS n FROM email.connections WHERE account_id = $1 AND subject = 'ms-annie'"), 0);

    // A provider that names no scopes granted what was asked.
    fake.microsoft.behaviour.saysScopes = false;
    try {
      const reading = ok<EmailConnectionView>(await signIn(b, "microsoft", GRACE, { connectionId: g.id }));
      assert.deepEqual([reading.version, reading.scopes, reading.canSend], [3, [FAKE_READ], false]);
    } finally {
      fake.microsoft.behaviour.saysScopes = true;
    }

    const wrongProvider = await send(b, "POST", SIGN_INS, { provider: "google", connectionId: g.id });
    assert.deepEqual([wrongProvider.status, code(wrongProvider)], [409, "connection_provider"]);
    const nobody = await send(b, "POST", SIGN_INS, { provider: "microsoft", connectionId: "00000000-0000-4000-8000-000000000000" });
    assert.equal(nobody.status, 404);
    const notAnId = await send(b, "POST", SIGN_INS, { provider: "microsoft", connectionId: "grace" });
    assert.equal(notAnId.status, 400);
    // Another account's connection is not one this account signs in to.
    const theirs = await send(stranger, "POST", SIGN_INS, { provider: "microsoft", connectionId: g.id });
    assert.equal(theirs.status, 404);
    assert.equal((await send(stranger, "GET", `${CONNECTIONS}/${g.id}`)).status, 404);
    assert.ok(!ok<EmailConnectionView[]>(await send(stranger, "GET", CONNECTIONS)).some((x) => x.id === g.id));
    assert.equal(await openSignIns(), 0);
  });

  test("a check renews the sign-in, seals again a refresh token the provider replaced, and says what went wrong without losing a working sign-in", async () => {
    const c = await connect(b, "google", LIN);
    const calls = { ...fake.google.calls };
    const checked = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([checked.state, checked.version, checked.lastError], ["connected", 1, null]);
    assert.ok(Date.parse(checked.checkedAt as string) >= Date.parse(c.checkedAt as string));
    assert.deepEqual([fake.google.calls.refresh - calls.refresh, fake.google.calls.identity - calls.identity], [1, 1]);

    fake.google.behaviour.rotates = true;
    try {
      const sealed = (await row(c.id)).refresh_sealed;
      ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
      const resealed = (await row(c.id)).refresh_sealed;
      assert.ok(typeof resealed === "string" && resealed !== sealed, "a replaced refresh token was not sealed again");
      // The sign-in kept is the new one: the provider ended the one it replaced, and a check still works.
      const again = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
      assert.deepEqual([again.state, again.lastError, again.version], ["connected", null, 1]);
    } finally {
      fake.google.behaviour.rotates = false;
    }

    fake.google.next.refresh = new EmailProviderError("unavailable", "Renewing the mailbox's sign-in: the provider could not be reached (connect)");
    const troubled = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([troubled.state, troubled.version], ["connected", 1], "a passing trouble lost the sign-in, or moved the version a person's If-Match names");
    assert.match(troubled.lastError ?? "", /could not be reached/);
    const recovered = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([recovered.state, recovered.lastError], ["connected", null]);
  });

  test("every caller that needs a mailbox's token while it is renewed waits on that one renewal", async () => {
    const c = await connect(b, "microsoft", HEDY);
    const access = h.app.get(EmailAccess);
    const repository = h.app.get(EmailConnectionRepository);
    const read = repository.get.bind(repository);
    let reads = 0;
    repository.get = async (...args: Parameters<EmailConnectionRepository["get"]>) => {
      const r = await read(...args);
      reads += 1;
      return r;
    };
    const base = fake.microsoft.calls.refresh;
    const release = fake.microsoft.hold("refresh");
    try {
      const first = access.token(accountId, c.id, { fresh: true });
      await until(() => fake.microsoft.calls.refresh === base + 1, "the first caller renews");
      const before = reads;
      const others = [access.token(accountId, c.id, { fresh: true }), access.token(accountId, c.id, { fresh: true })];
      await until(() => reads === before + 2, "the others read the connection, and wait");
      release();
      const tokens = await Promise.all([first, ...others]);
      assert.equal(fake.microsoft.calls.refresh, base + 1, "a second renewal while one was under way");
      assert.equal(new Set(tokens.map((t) => t.accessToken)).size, 1);
      // What the renewal brought is held: a caller that does not ask for a fresh one is not asked again.
      assert.equal((await access.token(accountId, c.id)).accessToken, tokens[0]?.accessToken);
      assert.equal(fake.microsoft.calls.refresh, base + 1);
    } finally {
      release();
      repository.get = read;
    }
  });

  test("a sign-in the provider no longer honours, or that now reaches another mailbox, is forgotten until a person signs in again", async () => {
    const c = await connect(b, "google", MAY);
    fake.google.endSignIns(MAY.subject);
    const lost = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([lost.state, lost.version], ["reauth_required", 2]);
    assert.match(lost.lastError ?? "", /invalid_grant/);
    const r = await row(c.id);
    assert.deepEqual([r.state, r.refresh_sealed], ["reauth_required", null]);
    const notNow = await send(b, "POST", `${CONNECTIONS}/${c.id}/check`);
    assert.deepEqual([notNow.status, code(notNow)], [409, "connection_not_connected"]);
    // A sign-in again makes it work, and only as its own mailbox.
    const back = ok<EmailConnectionView>(await signIn(b, "google", MAY, { connectionId: c.id }));
    assert.deepEqual([back.state, back.version, back.lastError], ["connected", 3, null]);

    fake.google.moved.set(MAY.subject, RADIA);
    try {
      const moved = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
      assert.deepEqual([moved.state, moved.version], ["reauth_required", 4]);
      assert.match(moved.lastError ?? "", /another mailbox/);
    } finally {
      fake.google.moved.delete(MAY.subject);
    }
  });

  test("a disconnect forgets the sign-in at once; Microsoft has no way to end it, and Google is asked to unless another account still holds a sign-in to that mailbox", async () => {
    const k = await connect(b, "microsoft", KATHERINE);
    const none = await send(b, "POST", `${CONNECTIONS}/${k.id}/disconnect`);
    assert.deepEqual([none.status, code(none)], [428, "if_match_required"]);
    const old = await send(b, "POST", `${CONNECTIONS}/${k.id}/disconnect`, {}, ifMatch(k.version + 1));
    assert.deepEqual([old.status, code(old)], [412, "stale_version"]);
    const gone = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${k.id}/disconnect`, {}, ifMatch(k.version)));
    assert.deepEqual([gone.state, gone.version, gone.disconnectedBy, gone.canRead], ["disconnected", 2, `owner:${accountId}`, true]);
    assert.ok(gone.disconnectedAt !== null);
    assert.deepEqual([(await row(k.id)).refresh_sealed, fake.microsoft.revoke, fake.microsoft.calls.revoke], [null, null, 0]);
    const twice = await send(b, "POST", `${CONNECTIONS}/${k.id}/disconnect`, {}, ifMatch(gone.version));
    assert.deepEqual([twice.status, code(twice)], [409, "connection_disconnected"]);
    const check = await send(b, "POST", `${CONNECTIONS}/${k.id}/check`);
    assert.deepEqual([check.status, code(check)], [409, "connection_not_connected"]);
    const signInAgain = await send(b, "POST", SIGN_INS, { provider: "microsoft", connectionId: k.id });
    assert.deepEqual([signInAgain.status, code(signInAgain)], [409, "connection_disconnected"]);
    // The mailbox is connected again as a new connection; the disconnected one stays as a record, listed last.
    const anew = await connect(b, "microsoft", KATHERINE);
    assert.notEqual(anew.id, k.id);
    const listed = ok<EmailConnectionView[]>(await send(b, "GET", CONNECTIONS));
    assert.equal(listed.at(-1)?.state, "disconnected");

    // Google: two accounts hold a sign-in to one mailbox; the first to disconnect does not end the second's.
    const ours = await connect(b, "google", INES);
    const theirs = await connect(stranger, "google", INES);
    const revoked = fake.google.revoked.length;
    ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${ours.id}/disconnect`, {}, ifMatch(ours.version)));
    assert.equal(fake.google.revoked.length, revoked, "ending one account's sign-in would end another's");
    assert.equal(ok<EmailConnectionView>(await send(stranger, "POST", `${CONNECTIONS}/${theirs.id}/check`)).state, "connected");
    ok<EmailConnectionView>(await send(stranger, "POST", `${CONNECTIONS}/${theirs.id}/disconnect`, {}, ifMatch(theirs.version)));
    assert.equal(fake.google.revoked.length, revoked + 1);
    assert.ok(!fake.google.honours(fake.google.revoked.at(-1) as string), "Google still honours a disconnected sign-in");
    // A disconnect is the account's own: another account's is not found.
    const foreign = await send(stranger, "POST", `${CONNECTIONS}/${anew.id}/disconnect`, {}, ifMatch(anew.version));
    assert.equal(foreign.status, 404);
  });

  test("the account's policy decides a mailbox connection when its sign-in starts, and again when it finishes -- and a sign-in it refused at the finish is ended at Google", async () => {
    const p = await h.as("email-policy");
    await office(p, "Policy office");
    const s = await start(p, { provider: "microsoft" });
    const answer = fake.microsoft.signIn(s.authorizationUrl, ANNIE);
    const g = await start(p, { provider: "google" });
    const googleAnswer = fake.google.signIn(g.authorizationUrl, BARBARA);
    await publish(p, "deny");
    const finished = await send(p, "POST", FINISH, answer);
    assert.deepEqual([finished.status, code(finished)], [403, "policy_denied"]);
    const revoked = fake.google.revoked.length;
    const atGoogle = await send(p, "POST", FINISH, googleAnswer);
    assert.deepEqual([atGoogle.status, code(atGoogle)], [403, "policy_denied"]);
    assert.equal(fake.google.revoked.length, revoked + 1, "a sign-in the policy refused was left working at Google");
    assert.ok(!fake.google.honours(fake.google.revoked.at(-1) as string));
    const started = await send(p, "POST", SIGN_INS, { provider: "microsoft" });
    assert.deepEqual([started.status, code(started)], [403, "policy_denied"]);
    assert.deepEqual([await connections(p.accountId as string), await openSignIns(p.accountId as string)], [0, 0]);
    await publish(p, "allow");
    assert.equal((await connect(p, "microsoft", ANNIE)).state, "connected");
  });

  test("an account has at most so many sign-ins under way, and so many mailboxes connected: one more is refused from its sign-in's start, and a sign-in that finished over the limit is ended at Google", async () => {
    const l = await h.as("email-limits");
    await office(l, "Limits office");
    const account = l.accountId as string;
    for (let i = 0; i < EMAIL_LIMITS.openSignIns; i += 1) await start(l, { provider: "google" });
    const more = await send(l, "POST", SIGN_INS, { provider: "google" });
    assert.deepEqual([more.status, code(more), more.headers.get("retry-after")], [429, "sign_in_limit", String(EMAIL_LIMITS.signInMinutes * 60)]);
    // One that ran out makes room (and is let go).
    await h.sql("UPDATE email.sign_ins SET created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE id = (SELECT id FROM email.sign_ins WHERE account_id = $1 ORDER BY created_at LIMIT 1)", [account]);
    await start(l, { provider: "google" });
    assert.equal(await openSignIns(account), EMAIL_LIMITS.openSignIns);
    await h.sql("DELETE FROM email.sign_ins WHERE account_id = $1", [account]);

    const made: EmailConnectionView[] = [];
    for (let i = 0; i < EMAIL_LIMITS.connections - 1; i += 1) made.push(await connect(l, "google", mailbox(`box${i}@gmail.example`, `box${i}@gmail.example`)));
    // A sign-in started while there was room and finished once there was none connects nothing -- and Google is asked to
    // end it (nobody else holds a sign-in to that mailbox).
    const late = await start(l, { provider: "google" });
    const lateAnswer = fake.google.signIn(late.authorizationUrl, mailbox("late@gmail.example", "late@gmail.example"));
    made.push(await connect(l, "google", mailbox("last@gmail.example", "last@gmail.example")));
    const revoked = fake.google.revoked.length;
    const over = await send(l, "POST", FINISH, lateAnswer);
    assert.deepEqual([over.status, code(over)], [409, "connection_limit"]);
    assert.equal(fake.google.revoked.length, revoked + 1, "a sign-in refused at its finish was left working at Google");
    assert.ok(!fake.google.honours(fake.google.revoked.at(-1) as string));
    // At the limit, a sign-in to connect one more is refused before anybody is sent to the provider...
    const atLimit = await send(l, "POST", SIGN_INS, { provider: "google" });
    assert.deepEqual([atLimit.status, code(atLimit)], [409, "connection_limit"]);
    assert.equal(await openSignIns(account), 0, "a sign-in that could never connect anything was started");
    // ...while a sign-in again to a connected mailbox is not one more.
    const first = made[0] as EmailConnectionView;
    const again = ok<EmailConnectionView>(await signIn(l, "google", mailbox("box0@gmail.example", "box0@gmail.example"), { connectionId: first.id }));
    assert.deepEqual([again.id, again.state, again.version], [first.id, "connected", 2]);
    ok<EmailConnectionView>(await send(l, "POST", `${CONNECTIONS}/${first.id}/disconnect`, {}, ifMatch(again.version)));
    assert.equal((await connect(l, "google", mailbox("over@gmail.example", "over@gmail.example"))).state, "connected");
    assert.equal(await count("SELECT count(*) AS n FROM email.connections WHERE account_id = $1 AND state <> 'disconnected'", account), EMAIL_LIMITS.connections);
  });

  test("two sign-ins to one mailbox finished at once connect it once: the second is told it is connected, and its sign-in is not ended at Google (the first holds the same)", async () => {
    const repository = h.app.get(EmailConnectionRepository);
    const liveOf = repository.liveOf.bind(repository);
    let arrived = 0;
    // Each finish waits a moment for the other where it reads whether the mailbox is connected. The account's lock on its
    // connections holds them one after another -- and before it, so does the account's audit chain, which each takes as
    // it records its decision (a mailbox connection's is always recorded): the second reads the first's connection.
    repository.liveOf = async (...args: Parameters<EmailConnectionRepository["liveOf"]>) => {
      arrived += 1;
      for (let i = 0; i < 60 && arrived < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      return liveOf(...args);
    };
    try {
      const one = await start(b, { provider: "google" });
      const two = await start(b, { provider: "google" });
      const answers = [fake.google.signIn(one.authorizationUrl, KAREN), fake.google.signIn(two.authorizationUrl, KAREN)];
      const revoked = fake.google.revoked.length;
      const replies = await Promise.all(answers.map((a) => send(b, "POST", FINISH, a)));
      assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409], JSON.stringify(replies.map((r) => r.body)));
      assert.equal(code(replies.find((r) => r.status === 409) as Reply), "mailbox_connected");
      assert.equal(fake.google.revoked.length, revoked, "ending the second sign-in would have ended the first");
      const connected = (replies.find((r) => r.status === 200) as Reply).body as EmailConnectionView;
      assert.equal(ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${connected.id}/check`)).state, "connected");
      assert.equal(await count(`SELECT count(*) AS n FROM email.connections WHERE account_id = $1 AND subject = '${KAREN.subject}'`), 1);
    } finally {
      repository.liveOf = liveOf;
    }
  });

  test("an account's mailbox connections are counted under its lock: a second count waits until the first's transaction ends, and another account's never waits", { timeout: 20_000 }, async () => {
    // The finishes above would be held one after another by the account's audit chain alone; this holds the lock that
    // says it where the connections are counted, whatever a decision's record takes.
    const repository = h.app.get(EmailConnectionRepository);
    const db = h.app.get(Db);
    const waiting = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"))[0]?.n ?? 0);
    const order: string[] = [];
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = db.tx(async () => {
      await repository.countLiveLocked(accountId);
      entered();
      await held;
      order.push("first");
    });
    let second: Promise<void> = Promise.resolve();
    try {
      await inside;
      second = db.tx(async () => {
        await repository.countLiveLocked(accountId);
        order.push("second");
      });
      await db.tx(async () => {
        await repository.countLiveLocked(randomUUID());
        order.push("another account");
      });
      let waits = 0;
      for (let i = 0; i < 300 && waits === 0; i += 1) {
        waits = await waiting();
        if (waits === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(waits, 1, "the second count did not wait for the account's lock");
      assert.deepEqual(order, ["another account"]);
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    assert.deepEqual(order, ["another account", "first", "second"]);
  });

  test("what a renewal learns is written only while the sign-in it used is still the one kept: a person's sign-in again meanwhile wins", async () => {
    const c = await connect(b, "microsoft", DOROTHY);
    const access = h.app.get(EmailAccess);
    // Round by round, the renewal under way while the person signs in again ends: renewed with a refresh token the provider
    // replaced; refused as no longer honoured; not reaching the provider.
    const rounds: Array<[string, () => void]> = [
      ["renewed", () => void (fake.microsoft.behaviour.rotates = true)],
      ["lost", () => void (fake.microsoft.next.refresh = new EmailProviderError("auth", "Renewing the mailbox's sign-in: the provider no longer honours this sign-in (invalid_grant)"))],
      ["troubled", () => void (fake.microsoft.next.refresh = new EmailProviderError("unavailable", "Renewing the mailbox's sign-in: the provider could not be reached (connect)"))],
    ];
    for (const [what, ending] of rounds) {
      const base = fake.microsoft.calls.refresh;
      const release = fake.microsoft.hold("refresh");
      try {
        const renewal = access.token(accountId, c.id, { fresh: true }).then(
          () => null,
          (e: unknown) => e,
        );
        await until(() => fake.microsoft.calls.refresh === base + 1, `the ${what} renewal reaches the provider`);
        ok<EmailConnectionView>(await signIn(b, "microsoft", DOROTHY, { connectionId: c.id }));
        const kept = await row(c.id);
        ending();
        release();
        assert.ok((await renewal) instanceof EmailProviderError, `${what}: the renewal of a sign-in replaced meanwhile answered a token`);
        const r = await row(c.id);
        assert.deepEqual([r.state, r.refresh_sealed, r.version], ["connected", kept.refresh_sealed, kept.version], `${what}: the renewal of a sign-in replaced meanwhile wrote over the new one`);
        assert.equal(ok<EmailConnectionView>(await send(b, "GET", `${CONNECTIONS}/${c.id}`)).lastError, null, `${what}: the renewal of a sign-in replaced meanwhile said its trouble`);
      } finally {
        release();
        fake.microsoft.behaviour.rotates = false;
        delete fake.microsoft.next.refresh;
      }
    }
    assert.equal(ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`)).state, "connected");
  });

  test("a caller that read the connection before a renewal replaced its sign-in is served by the sign-in kept now", async () => {
    const c = await connect(b, "google", SHAFI);
    const access = h.app.get(EmailAccess);
    const repository = h.app.get(EmailConnectionRepository);
    const read = repository.get.bind(repository);
    const before = await read(accountId, c.id);
    fake.google.behaviour.rotates = true;
    try {
      // A renewal replaces the refresh token (Google ends the one it replaced)...
      await access.token(accountId, c.id, { fresh: true });
      // ...and then a caller that read the connection before it asks for a token.
      let stale = true;
      repository.get = async (...args: Parameters<EmailConnectionRepository["get"]>) => {
        if (!stale) return read(...args);
        stale = false;
        return before;
      };
      const t = await access.token(accountId, c.id, { fresh: true });
      const r = await row(c.id);
      assert.deepEqual([r.state, t.sealed], ["connected", r.refresh_sealed]);
    } finally {
      repository.get = read;
      fake.google.behaviour.rotates = false;
    }
    const view = ok<EmailConnectionView>(await send(b, "GET", `${CONNECTIONS}/${c.id}`));
    assert.deepEqual([view.state, view.lastError, view.version], ["connected", null, 1]);
  });

  test("a kept sign-in sealed with a secrets key this installation no longer lists is kept and said, and its operator told what to set; one changed in the database is forgotten", async () => {
    const c = await connect(b, "microsoft", MARGARET);
    const kept = String((await row(c.id)).refresh_sealed);
    const put = (sealed: string) => h.sql("UPDATE email.connections SET refresh_sealed = $2 WHERE id = $1", [c.id, sealed]);
    // As a key that was replaced, and is not listed in ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE, left it.
    await put(new SecretBox(randomBytes(32)).seal("rt-sealed-with-another-key", refreshTokenBinding(accountId, c.id)));
    const from = logged.length;
    for (let i = 0; i < 2; i += 1) {
      const r = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
      assert.deepEqual([r.state, r.version], ["connected", 1], "a sign-in that opens again once its key is listed was forgotten");
      assert.match(r.lastError ?? "", /ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE/);
    }
    assert.notEqual((await row(c.id)).refresh_sealed, null);
    assert.equal(logged.slice(from).filter((l) => l.includes("ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE")).length, 1, "the operator is told once in a while, not at every use");
    // The key listed again (here: what it sealed put back), the sign-in works.
    await put(kept);
    const back = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([back.state, back.lastError, back.version], ["connected", null, 1]);
    // A value changed in the database opens with no key: that sign-in is gone, and a person signs in again.
    const [prefix, keyId, iv, body] = String((await row(c.id)).refresh_sealed).split(".") as [string, string, string, string];
    await put([prefix, keyId, iv, `${body.slice(0, 3)}${body[3] === "A" ? "B" : "A"}${body.slice(4)}`].join("."));
    const gone = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([gone.state, gone.version], ["reauth_required", 2]);
    assert.equal((await row(c.id)).refresh_sealed, null);
  });

  test("a check while the installation no longer has the provider's registration says so on the connection, which keeps its sign-in", async () => {
    const c = await connect(b, "google", JOAN);
    fake.unregistered.add("google");
    try {
      const r = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
      assert.deepEqual([r.state, r.version], ["connected", 1]);
      assert.match(r.lastError ?? "", /no longer has a Google registration/);
    } finally {
      fake.unregistered.delete("google");
    }
    const back = ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/check`));
    assert.deepEqual([back.state, back.lastError], ["connected", null]);
  });

  test("a disconnect is done whether or not Google could be asked to end the sign-in, or whose sign-in it also is could be read: the log says what was not done", async () => {
    const repository = h.app.get(EmailConnectionRepository);
    const from = logged.length;
    const c = await connect(b, "google", FRANCES);
    fake.google.next.revoke = new EmailProviderError("unavailable", "Ending the sign-in at the provider: the provider could not be reached (connect)");
    const revoked = fake.google.revoked.length;
    assert.equal(ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${c.id}/disconnect`, {}, ifMatch(c.version))).state, "disconnected");
    const d = await connect(b, "google", FRANCES);
    const shared = repository.sharedElsewhere.bind(repository);
    repository.sharedElsewhere = () => Promise.reject(new Error("the database went away"));
    try {
      assert.equal(ok<EmailConnectionView>(await send(b, "POST", `${CONNECTIONS}/${d.id}/disconnect`, {}, ifMatch(d.version))).state, "disconnected");
    } finally {
      repository.sharedElsewhere = shared;
    }
    assert.equal(fake.google.revoked.length, revoked);
    assert.equal(logged.slice(from).filter((l) => l.startsWith("warn") && l.includes("could not be ended at Google")).length, 2, logged.slice(from).join("\n"));
    assert.ok(!logged.slice(from).some((l) => l.includes("the database went away")), "an error of Orbit Web's own was said in the log as it was raised");
  });

  test("nothing a provider handed out or was handed -- a code, a verifier, a token -- is in any answer, in the log, or anywhere in the database; a state only as its digest", async () => {
    const secrets = fake.secrets();
    assert.ok(secrets.length > 50 && states.length > 30, `${secrets.length} secrets, ${states.length} states`);
    const answers = said.join("\n");
    for (const secret of secrets) assert.ok(!answers.includes(secret), "an answer held a code, a verifier or a token");
    const log = logged.join("\n");
    assert.ok(logged.length > 0, "the suite read no log");
    for (const secret of [...secrets, ...states]) assert.ok(!log.includes(secret), "the log held a code, a verifier, a token or a state");
    const tables = await h.sql("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')");
    const parts: string[] = [];
    for (const { s, t } of tables) {
      const [r] = await h.sql(`SELECT coalesce(string_agg(row_to_json(x)::text, E'\\n'), '') AS d FROM "${String(s)}"."${String(t)}" x`);
      parts.push(String(r?.d ?? ""));
    }
    const kept = parts.join("\n");
    assert.ok(kept.includes(ADA.mailbox), "the dump does not read what the suite wrote");
    for (const secret of [...secrets, ...states]) assert.ok(!kept.includes(secret), "the database holds a code, a verifier, a token or a state in clear");
  });
});

describe("the page a mailbox's provider sends a person back to", () => {
  let h: Harness;
  let dir: string;

  before(async () => {
    // A built web app as Orbit Web serves one: its page, one of its built scripts, and the callback page as it is written.
    dir = mkdtempSync(join(tmpdir(), "orbit-web-static-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Orbit Web</title>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "index-0123abcd.js"), "/* built */");
    cpSync(fileURLToPath(new URL("../../../../web/public/oauth/", import.meta.url)), join(dir, "oauth"), { recursive: true });
    h = await startHarness({ env: { ORBIT_WEB_STATIC_DIR: dir } });
  });
  after(async () => {
    await h?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("is Orbit Web's own, served to a browser with no session, never kept by a cache, running only Orbit Web's own script, and sending no referrer on", async () => {
    for (const path of [EMAIL_CALLBACK_PATH, "/oauth/email/callback.js"]) {
      const r = await h.anonymous.get(path);
      assert.equal(r.status, 200, path);
      assert.equal(r.headers.get("cache-control"), "no-store", `${path}: a page that read a sign-in's code may be kept by a cache`);
      assert.match(r.headers.get("content-security-policy") ?? "", /script-src 'self'(;|$)/);
      assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    }
    // The rest of the app keeps what it was given: a built script for a year, a page until it changes.
    assert.equal((await h.anonymous.get("/assets/index-0123abcd.js")).headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal((await h.anonymous.get("/")).headers.get("cache-control"), "no-cache");
  });
});
