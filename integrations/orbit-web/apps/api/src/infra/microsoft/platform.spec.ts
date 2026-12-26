// SIGNING IN AT MICROSOFT THROUGH THE INSTALLATION'S APP (0.9.0), over a scripted way out: every request proves the app
// with an assertion its certificate signed -- checked here with the certificate's own public key -- and never with a
// secret; who signed in is read from the ID token, which is held to the app, the directory, its times and the nonce of
// that very sign-in; and why Microsoft refused the app is told by its number, in a sentence of our own.
import assert from "node:assert/strict";
import { constants, verify, X509Certificate } from "node:crypto";
import { before, test } from "node:test";
import type { HttpRequest } from "../egress/https.js";
import { EgressError } from "../egress/pinned-request.js";
import { OAuthError, type OAuthApp } from "../oauth/oauth.js";
import { json, scriptedHttp, text, type Scripted } from "../../testing/scripted-http.js";
import { makeCertificate, type MadeCertificate } from "./certificate.js";
import { appRefusalOf, approvalUrl, byCertificate, finishSignIn, LASTING_SCOPES, nonceOf, proveApp, renewSignIn, signingKeyOf, signInUrl } from "./platform.js";

const CLIENT = "3f2a1c04-1111-4222-8333-0123456789ab";
const HOME = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002";
const PERSON = "cccccccc-0000-4000-8000-000000000003";
const REDIRECT = "https://orbit.example/oauth/microsoft/callback.html";
const VERIFIER = "V".repeat(43);
const SCOPES = [...LASTING_SCOPES, "Chat.Read"];

let made: MadeCertificate;
let app: OAuthApp;
before(async () => {
  made = await makeCertificate(new Date());
  app = byCertificate(CLIENT, await signingKeyOf(made.privateKey), made.digest);
});

type Json = Record<string, unknown>;
const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
const read = (v: string | undefined): Json => JSON.parse(Buffer.from(v ?? "", "base64url").toString("utf8")) as Json;
const seconds = (): number => Math.floor(Date.now() / 1000);

const claims = (over: Json = {}): Json => ({
  aud: CLIENT,
  iss: `https://login.microsoftonline.com/${HOME}/v2.0`,
  iat: seconds() - 5,
  exp: seconds() + 3600,
  sub: "pairwise",
  tid: HOME,
  oid: PERSON,
  preferred_username: "Lan@Contoso.example",
  name: "Lan Nguyễn",
  nonce: nonceOf(VERIFIER),
  ...over,
});
const idToken = (over: Json = {}, alg = "RS256"): string => `${part({ alg, typ: "JWT", kid: "k" })}.${part(claims(over))}.${Buffer.from("signature").toString("base64url")}`;
const answer = (over: Json = {}): Json => ({ token_type: "Bearer", access_token: "at-1", expires_in: 3599, refresh_token: "rt-1", scope: "openid profile offline_access Chat.Read", id_token: idToken(), ...over });

const finish = (a: Scripted, authority = "organizations") => {
  const http = scriptedHttp(a);
  return { http, done: finishSignIn(http.port, app, authority, { code: "code-1", state: "teams.st", verifier: VERIFIER, redirectUri: REDIRECT }) };
};

async function refused(p: Promise<unknown>): Promise<OAuthError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof OAuthError, String(err));
  for (const secret of ["at-1", "rt-1", VERIFIER, "code-1", "leaked"]) assert.ok(!err.message.includes(secret), `the sentence says ${secret}: ${err.message}`);
  return err;
}

const form = (r: HttpRequest | undefined): Record<string, string> => Object.fromEntries(new URLSearchParams(r?.body ?? ""));

// The assertion of a request, held to the certificate a person uploaded: what Microsoft does with it.
function assertion(r: HttpRequest | undefined): { header: Json; payload: Json } {
  const f = form(r);
  assert.equal(f.client_assertion_type, "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
  assert.equal(f.client_secret, undefined, "a client secret was sent");
  const [header, payload, signature] = (f.client_assertion ?? "").split(".");
  const key = new X509Certificate(made.certificate).publicKey;
  assert.ok(verify("sha256", Buffer.from(`${header}.${payload}`), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature ?? "", "base64url")), "the certificate's key did not sign this");
  return { header: read(header), payload: read(payload) };
}

test("a sign-in opens at Microsoft with a code, PKCE and a nonce, lets the person choose the account, and never forces a consent", () => {
  const url = new URL(signInUrl("organizations", CLIENT, { state: "teams.st", codeChallenge: "challenge", nonce: "nonce", redirectUri: REDIRECT, scopes: SCOPES, loginHint: "lan@contoso.example" }));
  assert.equal(`${url.origin}${url.pathname}`, "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: CLIENT,
    response_type: "code",
    response_mode: "query",
    redirect_uri: REDIRECT,
    scope: "openid profile offline_access Chat.Read",
    state: "teams.st",
    nonce: "nonce",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    prompt: "select_account",
    login_hint: "lan@contoso.example",
  });
  assert.equal(new URL(signInUrl(HOME, CLIENT, { state: "s", codeChallenge: "c", nonce: "n", redirectUri: REDIRECT, scopes: SCOPES, loginHint: null })).searchParams.has("login_hint"), false);
});

test("an administrator's approval opens for the same app, address and scopes", () => {
  const url = new URL(approvalUrl("organizations", CLIENT, { state: "approval.x", redirectUri: REDIRECT, scopes: ["https://graph.microsoft.com/Chat.Read"] }));
  assert.equal(`${url.origin}${url.pathname}`, "https://login.microsoftonline.com/organizations/v2.0/adminconsent");
  assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: CLIENT, scope: "https://graph.microsoft.com/Chat.Read", redirect_uri: REDIRECT, state: "approval.x" });
});

test("a code is exchanged with an assertion the certificate signed, for that endpoint alone and five minutes, once", async () => {
  const first = finish(json(200, answer()));
  await first.done;
  const [r] = first.http.asked;
  assert.deepEqual([r?.method, r?.url], ["POST", "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"]);
  const { grant_type, code, redirect_uri, code_verifier } = form(r);
  assert.deepEqual([grant_type, code, redirect_uri, code_verifier], ["authorization_code", "code-1", REDIRECT, VERIFIER]);
  const { header, payload } = assertion(r);
  assert.deepEqual(header, { alg: "PS256", typ: "JWT", "x5t#S256": made.digest });
  assert.deepEqual([payload.aud, payload.iss, payload.sub], ["https://login.microsoftonline.com/organizations/oauth2/v2.0/token", CLIENT, CLIENT]);
  assert.equal((payload.exp as number) - (payload.iat as number), 300);
  assert.ok(Math.abs((payload.nbf as number) - seconds()) <= 5);
  const second = finish(json(200, answer()));
  await second.done;
  assert.notEqual(assertion(second.http.asked[0]).payload.jti, payload.jti, "an assertion was used twice");
});

test("who signed in is their directory and their object in it, whatever address they go by", async () => {
  const s = await finish(json(200, answer())).done;
  assert.deepEqual(s.identity, { tenant: HOME, objectId: PERSON, username: "Lan@Contoso.example", displayName: "Lan Nguyễn" });
  assert.deepEqual([s.tokens.accessToken, s.tokens.refreshToken, s.tokens.scopes], ["at-1", "rt-1", ["openid", "profile", "offline_access", "Chat.Read"]]);
  const nameless = await finish(json(200, answer({ id_token: idToken({ preferred_username: undefined, name: " " }) }))).done;
  assert.deepEqual(nameless.identity, { tenant: HOME, objectId: PERSON, username: PERSON, displayName: null });
  const loud = await finish(json(200, answer({ id_token: idToken({ tid: HOME.toUpperCase(), oid: PERSON.toUpperCase(), name: "n".repeat(500) }) }))).done;
  assert.deepEqual([loud.identity.tenant, loud.identity.objectId, loud.identity.displayName?.length], [HOME, PERSON, 200]);
});

test("an ID token that is not of this app, this directory, this sign-in or this hour is no sign-in", async () => {
  const cases: Array<[string, Json]> = [
    ["another app's", answer({ id_token: idToken({ aud: OTHER }) })],
    ["another directory's issuer", answer({ id_token: idToken({ iss: `https://login.microsoftonline.com/${OTHER}/v2.0` }) })],
    ["another site's issuer", answer({ id_token: idToken({ iss: `https://login.example/${HOME}/v2.0` }) })],
    ["another sign-in's nonce", answer({ id_token: idToken({ nonce: nonceOf("W".repeat(43)) }) })],
    ["no nonce", answer({ id_token: idToken({ nonce: undefined }) })],
    ["one that ran out", answer({ id_token: idToken({ iat: seconds() - 7200, exp: seconds() - 3600 }) })],
    ["an unsigned one", answer({ id_token: idToken({}, "none") })],
    ["none", answer({ id_token: undefined })],
    ["no token at all", answer({ id_token: "leaked" })],
  ];
  for (const [what, body] of cases) {
    const e = await refused(finish(json(200, body)).done);
    assert.match(e.message, /answer was not one Orbit Web can use/, what);
  }
  for (const over of [{ tid: undefined }, { oid: undefined }, { oid: "not-an-id" }]) await refused(finish(json(200, answer({ id_token: idToken(over) }))).done);
});

test("a sign-in started at one directory's own door takes nobody of another", async () => {
  assert.equal((await finish(json(200, answer()), HOME).done).identity.tenant, HOME);
  const e = await refused(finish(json(200, answer({ id_token: idToken({ tid: OTHER, iss: `https://login.microsoftonline.com/${OTHER}/v2.0` }) })), HOME).done);
  assert.match(e.message, /answer was not one Orbit Web can use/);
});

test("a personal Microsoft account is told it cannot be used", async () => {
  const personal = "9188040d-6c67-4c5b-b112-36a304b66dad";
  const e = await refused(finish(json(200, answer({ id_token: idToken({ tid: personal, iss: `https://login.microsoftonline.com/${personal}/v2.0` }) }))).done);
  assert.equal(e.problem, "refused");
  assert.match(e.message, /a personal Microsoft account cannot be used here/);
});

test("a sign-in is renewed at its person's own directory for the scopes it is used for, and says who they are when Microsoft does", async () => {
  const http = scriptedHttp(json(200, answer({ access_token: "at-2", refresh_token: "rt-2" })), json(200, answer({ id_token: undefined, refresh_token: undefined })));
  const s = await renewSignIn(http.port, app, HOME, "rt-1", SCOPES);
  const [r] = http.asked;
  assert.equal(r?.url, `https://login.microsoftonline.com/${HOME}/oauth2/v2.0/token`);
  const f = form(r);
  assert.deepEqual([f.grant_type, f.refresh_token, f.scope], ["refresh_token", "rt-1", "openid profile offline_access Chat.Read"]);
  assert.equal(assertion(r).payload.aud, r?.url);
  assert.deepEqual([s.identity?.objectId, s.tokens.accessToken, s.tokens.refreshToken], [PERSON, "at-2", "rt-2"]);
  const quiet = await renewSignIn(http.port, app, HOME, "rt-1", SCOPES);
  assert.deepEqual([quiet.identity, quiet.tokens.refreshToken], [null, null], "nothing said is nothing changed");
});

test("the app is proved by a token of its own, asked for and thrown away", async () => {
  const http = scriptedHttp(json(200, { token_type: "Bearer", expires_in: 3599, access_token: "at-1" }));
  assert.equal(await proveApp(http.port, app, HOME), undefined);
  const [r] = http.asked;
  assert.equal(r?.url, `https://login.microsoftonline.com/${HOME}/oauth2/v2.0/token`);
  const f = form(r);
  assert.deepEqual([f.grant_type, f.scope], ["client_credentials", "https://graph.microsoft.com/.default"]);
  assertion(r);
});

test("why Microsoft refuses the app is told by its number, and never by its sentence", async () => {
  const said = async (answered: Scripted) => appRefusalOf(await refused(proveApp(scriptedHttp(answered).port, app, HOME)));
  const no = (word: string, ...codes: number[]) => json(word === "invalid_client" ? 401 : 400, { error: word, error_description: "AADSTS: leaked", error_codes: codes });
  assert.equal((await said(no("unauthorized_client", 700016))).code, "app_unknown");
  assert.equal((await said(no("invalid_request", 90002))).code, "tenant_unknown");
  assert.equal((await said(no("invalid_request", 900023))).code, "tenant_unknown");
  const missing = await said(no("invalid_client", 700027));
  assert.deepEqual([missing.code, /Upload the file under Certificates & secrets/.test(missing.message)], ["certificate_missing", true]);
  assert.equal((await said(no("invalid_client", 700024))).code, "clock_differs");
  assert.equal((await said(no("invalid_client", 7000229))).code, "app_not_in_tenant");
  assert.equal((await said(no("unauthorized_client", 7000112))).code, "app_disabled");
  assert.deepEqual(await said(no("invalid_client", 7000215)), { code: "refused", message: "Microsoft refused the app (AADSTS7000215)." });
  assert.deepEqual(await said(json(400, { error: "invalid_client" })), { code: "refused", message: "Microsoft refused the app." });
  for (const away of [text(503, "leaked"), text(429, "leaked", { "retry-after": "5" }), new EgressError("unresolved", "leaked", false, { host: "login.microsoftonline.com", port: 443, address: null, code: "ENOTFOUND" }), new EgressError("timeout", "leaked", true, { host: "login.microsoftonline.com", port: 443, address: "203.0.113.9", code: null })]) assert.equal((await said(away)).code, "unavailable");
});
