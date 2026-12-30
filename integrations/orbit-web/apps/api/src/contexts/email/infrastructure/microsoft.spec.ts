// MICROSOFT 365 MAILBOXES (0.8.2), over a scripted way out: the address a person signs in at (the installation's tenant
// setting, PKCE S256, reading -- and sending only when asked), the sign-in's requests at the tenant's token endpoint,
// whose mailbox a sign-in reaches read from Graph with immutable ids, Graph's failures as the problems they are (never
// with what Graph said or the token used), what scopes allow, and no way to end one sign-in from the app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { retryAfterMs } from "../../../infra/egress/https.js";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, text, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type EmailProviderProblem } from "../application/email-provider.port.js";
import { GRAPH, MicrosoftMail } from "./microsoft.js";

const CLIENT = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "Client-Secret-Value", tenant: "organizations" };
const REDIRECT = "https://orbit.example/oauth/email/callback.html";
const TOKEN = "at-graph-token";

const mail = (...answers: Scripted[]) => {
  const http = scriptedHttp(...answers);
  return { http, ms: new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, http.port) };
};

async function refused(p: Promise<unknown>): Promise<EmailProviderError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError, String(err));
  for (const secret of [TOKEN, CLIENT.clientSecret, "leaked"]) assert.ok(!err.message.includes(secret), err.message);
  return err;
}

test("a person signs in at the installation's tenant, asked to read mail -- and to send it only when sending was asked for", () => {
  const { ms } = mail();
  const url = new URL(ms.authorizationUrl({ state: "st", codeChallenge: "ch", redirectUri: REDIRECT, send: false, loginHint: null }));
  assert.equal(`${url.origin}${url.pathname}`, "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: CLIENT.clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: REDIRECT,
    scope: "offline_access User.Read Mail.Read",
    state: "st",
    code_challenge: "ch",
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  const again = new URL(ms.authorizationUrl({ state: "st", codeChallenge: "ch", redirectUri: REDIRECT, send: true, loginHint: "ada@contoso.example" }));
  assert.deepEqual([again.searchParams.get("scope"), again.searchParams.get("login_hint")], ["offline_access User.Read Mail.Read Mail.Send", "ada@contoso.example"]);
  assert.deepEqual([ms.scopesFor(false), ms.revoke], [["offline_access", "User.Read", "Mail.Read"], null]);
});

test("the sign-in's requests go to the tenant's token endpoint", async () => {
  const { http, ms } = mail(json(200, { access_token: "at-1", token_type: "Bearer", expires_in: 3599, refresh_token: "rt-1", scope: "https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read" }), json(200, { access_token: "at-2", token_type: "Bearer", expires_in: 3599, refresh_token: "rt-2" }));
  const t = await ms.exchangeCode({ code: "c", state: "st", verifier: "V".repeat(43), redirectUri: REDIRECT });
  assert.deepEqual([t.refreshToken, ms.canRead(t.scopes ?? []), ms.canSend(t.scopes ?? [])], ["rt-1", true, false]);
  const renewed = await ms.refresh("rt-1");
  assert.equal(renewed.refreshToken, "rt-2", "Microsoft replaces the refresh token");
  assert.deepEqual(
    http.asked.map((r) => r.url),
    ["https://login.microsoftonline.com/organizations/oauth2/v2.0/token", "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"],
  );
});

test("whose mailbox a sign-in reaches is read from Graph, with immutable ids: its address, else its sign-in name", async () => {
  const { http, ms } = mail(json(200, { id: "ms-ada", displayName: "Ada Lovelace", mail: "ada@contoso.example", userPrincipalName: "ada@contoso.onmicrosoft.example" }));
  assert.deepEqual(await ms.identity(TOKEN), { subject: "ms-ada", mailbox: "ada@contoso.example", displayName: "Ada Lovelace" });
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url], ["GET", `${GRAPH}/me?$select=id,displayName,mail,userPrincipalName`]);
  assert.deepEqual(r?.headers, { authorization: `Bearer ${TOKEN}`, accept: "application/json", prefer: 'IdType="ImmutableId"' });

  for (const [me, expected] of [
    [{ id: " ms-grace ", mail: null, userPrincipalName: "grace@contoso.example", displayName: "" }, { subject: "ms-grace", mailbox: "grace@contoso.example", displayName: null }],
    [{ id: "ms-x", mail: "ab", userPrincipalName: "x@contoso.example", displayName: "d".repeat(201) }, { subject: "ms-x", mailbox: "x@contoso.example", displayName: null }],
    // Two characters outside the basic plane are four UTF-16 units, and still two characters: too short to be an address.
    [{ id: "ms-y", mail: "\u{1F4E7}\u{1F4E7}", userPrincipalName: "y@contoso.example" }, { subject: "ms-y", mailbox: "y@contoso.example", displayName: null }],
  ] as const) {
    assert.deepEqual(await mail(json(200, me)).ms.identity(TOKEN), expected);
  }
  for (const me of [{ id: "ms-x", mail: null, userPrincipalName: null }, { mail: "x@contoso.example" }, { id: "ms-x", mail: `${"m".repeat(320)}@x` }, { id: "ms-x", mail: "\u{1F4E7}\u{1F4E7}", userPrincipalName: "\u{1F4E7}@" }]) {
    const err = await refused(mail(json(200, me)).ms.identity(TOKEN));
    assert.deepEqual([err.problem, err.message], ["refused", "Reading whose mailbox this is: Microsoft Graph named no mailbox for this sign-in"]);
  }
});

test("Graph's failures are the problems they are, said without what Graph answered or the token used", async () => {
  const cases: Array<[Scripted, EmailProviderProblem, string, number | null]> = [
    [json(401, { error: { code: "InvalidAuthenticationToken", message: "leaked" } }), "auth", "no longer honours this sign-in (401)", null],
    [json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "7" }), "throttled", "asks Orbit Web to wait (429)", 7000],
    [text(503, "leaked", { "retry-after": "120" }), "throttled", "asks Orbit Web to wait (503)", 120_000],
    [text(500, "leaked"), "unavailable", "failed (500)", null],
    [json(403, { error: { code: "ErrorAccessDenied", message: "leaked" } }), "refused", "refused it (403, ErrorAccessDenied)", null],
    [json(404, { error: { code: "<b>leaked</b>" } }), "refused", "refused it (404)", null],
    [text(200, "leaked"), "unavailable", "answer was not JSON", null],
    [new EgressError("refused", "private", false, { host: "graph.microsoft.com", port: 443, address: "10.0.0.1", code: null }), "unavailable", "could not be reached (refused)", null],
    [new EgressError("cut_off", "reset", true, { host: "graph.microsoft.com", port: 443, address: "203.0.113.4", code: "ECONNRESET" }), "unknown", "answer did not arrive (cut_off)", null],
  ];
  for (const [answer, problem, said, retryAfter] of cases) {
    const err = await refused(mail(answer).ms.identity(TOKEN));
    assert.equal(err.problem, problem, err.message);
    assert.ok(err.message.startsWith("Reading whose mailbox this is: ") && err.message.includes(said), err.message);
    assert.equal(err.retryAfterMs, retryAfter, err.message);
  }
});

test("what a sign-in's scopes allow, however Microsoft writes them", () => {
  const { ms } = mail();
  assert.ok(ms.canRead(["Mail.Read"]) && ms.canRead(["https://graph.microsoft.com/Mail.Read"]) && ms.canRead(["mail.readwrite"]));
  assert.ok(!ms.canRead(["Mail.ReadBasic", "User.Read", "Mail.Send"]));
  assert.ok(ms.canSend(["https://graph.microsoft.com/Mail.Send"]) && ms.canSend(["mail.send"]));
  assert.ok(!ms.canSend(["Mail.Send.Shared", "Mail.Read"]));
});

test("a Retry-After is seconds or a date, never more than an hour, never before now", () => {
  const now = Date.parse("2026-12-03T10:00:00Z");
  assert.deepEqual(
    [retryAfterMs(undefined, now), retryAfterMs("7", now), retryAfterMs(" 0 ", now), retryAfterMs("999999", now), retryAfterMs("Thu, 03 Dec 2026 10:00:30 GMT", now), retryAfterMs("Thu, 03 Dec 2026 09:00:00 GMT", now), retryAfterMs("soon", now), retryAfterMs("-5", now)],
    [null, 7000, 0, 3_600_000, 30_000, 0, null, null],
  );
});
