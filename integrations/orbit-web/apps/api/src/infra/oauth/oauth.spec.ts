// THE DELEGATED SIGN-IN'S PROTOCOL (0.8.2), over a scripted way out: a code exchanged at the token endpoint with the
// PKCE verifier and the client's secret in the body; a sign-in renewed with its refresh token; ended at the revocation
// endpoint; an answer's lifetime and scopes read within bounds; and every failure said as a sentence of our own with the
// provider's own error word at most -- never what the provider sent back, nor a code, a verifier, a token or the client's
// secret. (What a mailbox makes of a failure: contexts/email/infrastructure/. A certificate in the secret's place:
// infra/microsoft/platform.spec.ts.)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { json, scriptedHttp, text, type Scripted } from "../../testing/scripted-http.js";
import { EgressError } from "../egress/pinned-request.js";
import { bySecret, exchangeCode, OAuthError, pkce, refreshTokens, revokeToken, type OAuthProblem, type OAuthServer } from "./oauth.js";

const SERVER: OAuthServer = { issuer: "https://login.example/tenant/v2.0", authorization: "https://login.example/authorize", token: "https://login.example/token", revocation: "https://login.example/revoke" };
const CLIENT = { clientId: "orbit-client-id", clientSecret: "Client-Secret-Value" };
const APP = bySecret(CLIENT);
const REDIRECT = "https://orbit.example/oauth/email/callback.html";
const VERIFIER = "V".repeat(43);
const CODE = "code-0123456789";
const SECRETS = [CLIENT.clientSecret, VERIFIER, CODE, "rt-leaked", "at-leaked", "AADSTS70008"];
const form = (body: string | undefined): Record<string, string> => Object.fromEntries(new URLSearchParams(body ?? ""));

const exchange = (answer: Scripted) => exchangeCode(scriptedHttp(answer).port, SERVER, APP, { code: CODE, state: "st", verifier: VERIFIER, redirectUri: REDIRECT });

// What a refused request was said as: its problem and sentence, holding nothing it was sent or answered.
async function refusal(p: Promise<unknown>): Promise<OAuthError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof OAuthError, String(err));
  for (const secret of SECRETS) assert.ok(!err.message.includes(secret), `the sentence says ${secret}: ${err.message}`);
  return err;
}

test("PKCE: a verifier of 256 random bits and its S256 challenge", async () => {
  const a = await pkce();
  const b = await pkce();
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.notEqual(a.verifier, b.verifier);
  assert.equal(a.challenge, createHash("sha256").update(a.verifier).digest("base64url"));
});

test("a code is exchanged at the token endpoint with the PKCE verifier and the client's secret in the body, and its answer read", async () => {
  const http = scriptedHttp(json(200, { access_token: "at-1", token_type: "Bearer", expires_in: 3599, refresh_token: "rt-1", scope: "Mail.Read offline_access" }));
  const before = Date.now();
  const t = await exchangeCode(http.port, SERVER, APP, { code: CODE, state: "st", verifier: VERIFIER, redirectUri: REDIRECT });
  assert.deepEqual([t.accessToken, t.refreshToken, t.scopes], ["at-1", "rt-1", ["Mail.Read", "offline_access"]]);
  assert.ok(t.expiresAt >= before + 3_599_000 && t.expiresAt <= Date.now() + 3_599_000);
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url], ["POST", SERVER.token]);
  assert.match(r?.headers?.["content-type"] ?? "", /^application\/x-www-form-urlencoded/);
  assert.deepEqual(form(r?.body), { grant_type: "authorization_code", code: CODE, redirect_uri: REDIRECT, code_verifier: VERIFIER, client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret });
});

test("an answer's lifetime and scopes are read within bounds; one with no refresh token keeps none", async () => {
  const before = Date.now();
  const unsaid = await exchange(json(200, { access_token: "at-1", token_type: "bearer" }));
  assert.ok(unsaid.expiresAt >= before + 300_000 && unsaid.expiresAt <= Date.now() + 300_000, "an answer without a lifetime lasts five minutes");
  assert.deepEqual([unsaid.refreshToken, unsaid.scopes], [null, null]);
  const long = await exchange(json(200, { access_token: "at-1", token_type: "bearer", expires_in: 1e9 }));
  assert.ok(long.expiresAt <= Date.now() + 86_400_000, "a lifetime beyond a day");
  // A refresh token is kept sealed, in a column of bounded length: one longer than a provider issues is no answer at all.
  const huge = await refusal(exchange(json(200, { access_token: "at-1", token_type: "bearer", refresh_token: "r".repeat(8193) })));
  assert.deepEqual([huge.problem, huge.message], ["unavailable", "Finishing the sign-in: the provider's answer was not one Orbit Web can use"]);
  const wideChars = await refusal(exchange(json(200, { access_token: "at-1", token_type: "bearer", refresh_token: "\u00e9".repeat(4097) })));
  assert.equal(wideChars.problem, "unavailable", "a refresh token's bound is its bytes, not its characters");
  const largest = await exchange(json(200, { access_token: "at-1", token_type: "bearer", refresh_token: "r".repeat(8192) }));
  assert.equal(largest.refreshToken?.length, 8192);
  const many = Array.from({ length: 40 }, (_, i) => `scope.${i}`);
  const wide = await exchange(json(200, { access_token: "at-1", token_type: "bearer", scope: [...many, "x".repeat(201)].join(" ") }));
  assert.deepEqual(wide.scopes, many.slice(0, 30));
});

test("a refused exchange is said with the provider's own error word, as the problem it is -- never what it sent back", async () => {
  const cases: Array<[Scripted, OAuthProblem, RegExp]> = [
    [json(400, { error: "invalid_grant", error_description: "AADSTS70008: the code rt-leaked expired" }), "auth", /no longer honours this sign-in \(invalid_grant\)/],
    [json(401, { error: "invalid_client", error_description: "Client-Secret-Value is wrong" }), "registration", /registration \(invalid_client\)/],
    [json(400, { error: "unauthorized_client" }), "registration", /unauthorized_client/],
    [json(400, { error: "invalid_scope" }), "refused", /refused it \(invalid_scope\)/],
    // Words that need a person at the provider again (a second factor, a consent, a sign-in): the sign-in is not refused, it waits for them.
    [json(400, { error: "interaction_required", error_description: "AADSTS50076: leaked" }), "auth", /needs a person to sign in again \(interaction_required\)/],
    [json(400, { error: "consent_required" }), "auth", /needs a person to sign in again \(consent_required\)/],
    [json(400, { error: "login_required" }), "auth", /needs a person to sign in again \(login_required\)/],
    // Words that say the provider could not answer now: asked again later, never a refusal.
    [json(400, { error: "temporarily_unavailable" }), "unavailable", /unavailable for now \(temporarily_unavailable\)/],
    [json(400, { error: "server_error" }), "unavailable", /unavailable for now \(server_error\)/],
    [json(400, { error: "Not A <word> at-leaked" }), "refused", /refused it \(400\)/],
    [json(503, { error: "temporarily_unavailable" }), "unavailable", /the provider failed \(503\)$/],
    [text(500, "<html>at-leaked</html>"), "unavailable", /the provider failed \(500\)$/],
    [text(429, "", { "retry-after": "12" }), "throttled", /asks Orbit Web to wait \(429\)$/],
    [text(400, "<html>at-leaked</html>"), "unavailable", /answer was not one Orbit Web can use/],
    [json(200, { token_type: "bearer", refresh_token: "rt-leaked" }), "unavailable", /answer was not one Orbit Web can use/],
    [json(200, { access_token: "at-leaked", token_type: "mac" }), "unavailable", /answer was not one Orbit Web can use/],
    [json(401, { error: "invalid_token" }, { "www-authenticate": 'Bearer error="invalid_token"' }), "registration", /asked for another sign-in of Orbit Web's own \(401\)/],
    [new EgressError("unresolved", "no address", false, { host: "login.example", port: 443, address: null, code: "ENOTFOUND" }), "unavailable", /could not be reached \(unresolved\)/],
    [new EgressError("timeout", "too slow", true, { host: "login.example", port: 443, address: "203.0.113.9", code: null }), "unknown", /answer did not arrive \(timeout\)/],
  ];
  for (const [answer, problem, said] of cases) {
    const r = await refusal(exchange(answer));
    assert.equal(r.problem, problem, r.message);
    assert.match(r.message, /^Finishing the sign-in: /);
    assert.match(r.message, said);
  }
});

test("beside its sentence, a refusal keeps the server's own word and numbers -- as a word and as numbers, and nothing else", async () => {
  const told = async (body: unknown): Promise<[string | null, readonly number[]]> => {
    const e = await refusal(exchange(json(400, body)));
    return [e.word, e.codes];
  };
  assert.deepEqual(await told({ error: "invalid_client", error_codes: [700027, 7000215], error_description: "AADSTS70008: at-leaked" }), ["invalid_client", [700027, 7000215]]);
  assert.deepEqual(await told({ error: "invalid_grant" }), ["invalid_grant", []]);
  assert.deepEqual(await told({ error: "Rt-Leaked <word>", error_codes: ["rt-leaked", -1, 1.5, null, 50076] }), [null, [50076]]);
  assert.deepEqual(await told({ error: "invalid_request", error_codes: "rt-leaked" }), ["invalid_request", []]);
  assert.equal((await told({ error: "invalid_request", error_codes: Array.from({ length: 50 }, (_, i) => i + 1) }))[1].length, 5);
});

test("a sign-in is renewed with its refresh token, and one renewed without a new refresh token keeps the one held", async () => {
  const http = scriptedHttp(json(200, { access_token: "at-2", token_type: "bearer", expires_in: 60 }));
  const t = await refreshTokens(http.port, SERVER, APP, "rt-1");
  assert.deepEqual([t.accessToken, t.refreshToken, t.scopes], ["at-2", null, null]);
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url], ["POST", SERVER.token]);
  assert.deepEqual(form(r?.body), { grant_type: "refresh_token", refresh_token: "rt-1", client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret });
  const rotated = await refreshTokens(scriptedHttp(json(200, { access_token: "at-3", token_type: "bearer", refresh_token: "rt-2", scope: "a b" })).port, SERVER, APP, "rt-1");
  assert.deepEqual([rotated.refreshToken, rotated.scopes], ["rt-2", ["a", "b"]]);
  const lost = await refusal(refreshTokens(scriptedHttp(json(400, { error: "invalid_grant", error_description: "rt-leaked was revoked" })).port, SERVER, APP, "rt-leaked"));
  assert.deepEqual([lost.problem, lost.message], ["auth", "Renewing the sign-in: the provider no longer honours this sign-in (invalid_grant)"]);
});

test("a sign-in is ended at the revocation endpoint, and a refusal there says only the provider's word", async () => {
  const http = scriptedHttp({ status: 200, headers: {}, body: Buffer.alloc(0) });
  await revokeToken(http.port, SERVER, APP, "rt-1");
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url], ["POST", SERVER.revocation]);
  assert.deepEqual(form(r?.body), { token: "rt-1", client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret });
  const refused = await refusal(revokeToken(scriptedHttp(json(400, { error: "invalid_token", error_description: "rt-leaked" })).port, SERVER, APP, "rt-leaked"));
  assert.deepEqual([refused.problem, refused.message], ["refused", "Ending the sign-in at the provider: the provider refused it (invalid_token)"]);
});
