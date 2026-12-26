// GMAIL MAILBOXES (0.8.2), over a scripted way out: the address a person signs in at (a lasting sign-in asked for every
// time, reading -- and sending only when asked), whose mailbox a sign-in reaches read from the Gmail profile, the Gmail
// API's failures as the problems they are, what scopes allow (exactly), and a sign-in ended at Google's revocation
// endpoint -- never said with the token it ended.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, text, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type EmailProviderProblem } from "../application/email-provider.port.js";
import { GMAIL, GMAIL_READ, GMAIL_SEND, GOOGLE_SERVER, GoogleMail } from "./google.js";

const CLIENT = { clientId: "1234567890-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-Client-Secret" };
const REDIRECT = "https://orbit.example/oauth/email/callback.html";
const TOKEN = "ya29.access-token";

const gmail = (...answers: Scripted[]) => {
  const http = scriptedHttp(...answers);
  return { http, g: new GoogleMail(bySecret(CLIENT), http.port) };
};

async function refused(p: Promise<unknown>): Promise<EmailProviderError> {
  const err = await p.then(
    () => assert.fail("it was accepted"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError, String(err));
  for (const secret of [TOKEN, CLIENT.clientSecret, "rt-leaked", "leaked"]) assert.ok(!err.message.includes(secret), err.message);
  return err;
}

test("a person signs in at Google for a lasting sign-in, asked to read mail -- and to send it only when sending was asked for", () => {
  const { g } = gmail();
  const url = new URL(g.authorizationUrl({ state: "st", codeChallenge: "ch", redirectUri: REDIRECT, send: false, loginHint: null }));
  assert.equal(`${url.origin}${url.pathname}`, GOOGLE_SERVER.authorization);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: CLIENT.clientId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: GMAIL_READ,
    state: "st",
    code_challenge: "ch",
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
  });
  const again = new URL(g.authorizationUrl({ state: "st", codeChallenge: "ch", redirectUri: REDIRECT, send: true, loginHint: "lin@gmail.example" }));
  assert.deepEqual([again.searchParams.get("scope"), again.searchParams.get("login_hint")], [`${GMAIL_READ} ${GMAIL_SEND}`, "lin@gmail.example"]);
});

test("whose mailbox a sign-in reaches is the Gmail profile's address; its id is that address in lower case", async () => {
  const { http, g } = gmail(json(200, { emailAddress: "Lin@Gmail.example", messagesTotal: 12, historyId: "99" }));
  assert.deepEqual(await g.identity(TOKEN), { subject: "lin@gmail.example", mailbox: "Lin@Gmail.example", displayName: null });
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url, r?.headers?.authorization], ["GET", `${GMAIL}/users/me/profile`, `Bearer ${TOKEN}`]);
  // The last: 210 characters as Gmail says it, 410 in lower case (each U+0130 lowers to two) -- longer than a mailbox's id is kept.
  for (const emailAddress of ["", "no-at-sign", "two@@at.example", "a b@x.example", `${"a".repeat(200)}@${"b".repeat(120)}.example`, 7, null, `${"\u0130".repeat(200)}@x.example`]) {
    const err = await refused(gmail(json(200, { emailAddress })).g.identity(TOKEN));
    assert.deepEqual([err.problem, err.message], ["refused", "Reading whose mailbox this is: Gmail named no mailbox for this sign-in"]);
  }
});

test("the Gmail API's failures are the problems they are, said without what it answered or the token used", async () => {
  const cases: Array<[Scripted, EmailProviderProblem, string, number | null]> = [
    [json(401, { error: { message: "leaked" } }), "auth", "no longer honours this sign-in (401)", null],
    [json(429, { error: { message: "leaked" } }, { "retry-after": "3" }), "throttled", "asks Orbit Web to wait (429)", 3000],
    [text(502, "leaked"), "unavailable", "failed (502)", null],
    [json(403, { error: { message: "leaked" } }), "refused", "refused it (403)", null],
    [text(200, "leaked"), "refused", "named no mailbox", null],
  ];
  for (const [answer, problem, said, retryAfter] of cases) {
    const err = await refused(gmail(answer).g.identity(TOKEN));
    assert.equal(err.problem, problem, err.message);
    assert.ok(err.message.includes(said), err.message);
    assert.equal(err.retryAfterMs, retryAfter);
  }
});

test("what a sign-in's scopes allow is exactly what Google granted", () => {
  const { g } = gmail();
  assert.deepEqual([g.scopesFor(false), g.scopesFor(true)], [[GMAIL_READ], [GMAIL_READ, GMAIL_SEND]]);
  assert.ok(g.canRead([GMAIL_READ]) && !g.canRead([GMAIL_SEND, "https://www.googleapis.com/auth/gmail.metadata"]));
  assert.ok(g.canSend([GMAIL_READ, GMAIL_SEND]) && !g.canSend([GMAIL_READ, "gmail.send"]));
});

test("a sign-in is ended at Google's revocation endpoint, and a refusal there never says the token", async () => {
  const { http, g } = gmail({ status: 200, headers: {}, body: Buffer.alloc(0) }, json(400, { error: "invalid_token", error_description: "rt-leaked" }));
  assert.ok(g.revoke !== null);
  await g.revoke("rt-1");
  const [r] = http.asked;
  assert.deepEqual([r?.method, r?.url], ["POST", "https://oauth2.googleapis.com/revoke"]);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(r?.body ?? "")), { token: "rt-1", client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret });
  const err = await refused(g.revoke("rt-leaked"));
  assert.equal(err.problem, "refused");
});
