// SENDING FROM A GMAIL MAILBOX (0.8.2, P4-3), over a scripted way out: the mail Orbit Web wrote is handed over whole
// (`raw`, base64url), in the thread a reply joins, in the mailbox's turn and with the sign-in's token; Gmail's answer
// names the message it made, and Gmail is then asked once for the Message-ID it went out with -- asking that is never why
// a mail sent was not. Every failure says what became of the mail: not sent (and may be handed over again), not sent (and
// never will be by asking again), or not known (and never handed over again blindly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type EmailProviderProblem, type MailboxCall } from "../application/email-provider.port.js";
import { GMAIL, GoogleMail } from "./google.js";

const CLIENT = { clientId: "1234567890-abc.apps.googleusercontent.example", clientSecret: "GOCSPX-secret" };
const TOKEN = "ya29.gmail-token";
const MIME = "From: ada@gmail.example\r\nTo: lin@fabrikam.example\r\nSubject: Re: Hi\r\nMessage-ID: <ours@gmail.example>\r\n\r\nSGk=\r\n";
const at = { host: "gmail.googleapis.com", port: 443, address: "203.0.113.9", code: null };
const metadata = (messageId: string) => json(200, { id: "18c0sent", payload: { headers: [{ name: "Message-ID", value: messageId }] } });

function scripted(...answers: Scripted[]) {
  const http = scriptedHttp(...answers);
  let turns = 0;
  const call: MailboxCall = {
    mailbox: "google:ada@gmail.example",
    accessToken: TOKEN,
    turn: (request) => {
      turns += 1;
      return request();
    },
  };
  return { http, gm: new GoogleMail(bySecret(CLIENT), http.port), call, turns: () => turns };
}

async function failure(p: Promise<unknown>): Promise<EmailProviderError> {
  const err = await p.then(
    () => assert.fail("it was taken"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError, String(err));
  assert.ok(!err.message.includes(TOKEN), err.message);
  return err;
}

test("a reply is handed to Gmail whole, in its thread; Gmail names the message it made and, asked once, the Message-ID it went out with", async () => {
  const { http, gm, call, turns } = scripted(json(200, { id: "18c0sent", threadId: "18bfthread", labelIds: ["SENT"] }), metadata("<CAgmail-own@mail.gmail.example>"));
  assert.deepEqual(await gm.send(call, { mime: MIME, threadId: "18bfthread" }), { messageId: "18c0sent", internetMessageId: "<CAgmail-own@mail.gmail.example>", threadId: "18bfthread" });
  assert.equal(turns(), 2);
  const [send, readBack] = http.asked;
  assert.equal(send?.method, "POST");
  assert.equal(send?.url, `${GMAIL}/users/me/messages/send`);
  assert.equal(send?.headers?.authorization, `Bearer ${TOKEN}`);
  assert.equal(send?.headers?.["content-type"], "application/json");
  const body = JSON.parse(send?.body ?? "{}") as { raw: string; threadId?: string };
  assert.deepEqual(Object.keys(body).sort(), ["raw", "threadId"]);
  assert.equal(body.threadId, "18bfthread");
  assert.ok(/^[A-Za-z0-9_-]+$/.test(body.raw), "base64url, without padding");
  assert.equal(Buffer.from(body.raw, "base64url").toString("utf8"), MIME);
  assert.equal(readBack?.method, "GET");
  assert.equal(readBack?.url, `${GMAIL}/users/me/messages/18c0sent?format=metadata&metadataHeaders=Message-ID`);
});

test("a new mail joins no thread, and the thread Gmail started for it is said -- a reply to it is in that thread", async () => {
  const { http, gm, call } = scripted(json(200, { id: "18c0sent", threadId: "18c0new" }), metadata("<ours@gmail.example>"));
  assert.deepEqual(await gm.send(call, { mime: MIME, threadId: null }), { messageId: "18c0sent", internetMessageId: "<ours@gmail.example>", threadId: "18c0new" });
  assert.deepEqual(Object.keys(JSON.parse(http.asked[0]?.body ?? "{}") as object), ["raw"]);
  // A thread id that is not one is never kept.
  const odd = scripted(json(200, { id: "18c0sent", threadId: "not a thread" }), metadata("<ours@gmail.example>"));
  assert.deepEqual(await odd.gm.send(odd.call, { mime: MIME, threadId: null }), { messageId: "18c0sent", internetMessageId: "<ours@gmail.example>", threadId: null });
});

test("a mail Gmail took stays taken whatever its Message-ID's question answers -- and a taking that names no message asks nothing more", async () => {
  for (const readBack of [json(500, {}), json(404, { error: { code: 404 } }), json(429, {}), new EgressError("timeout", "no answer", true, at), json(200, { id: "18c0sent", payload: { headers: [{ name: "Message-ID", value: "not a message id" }] } })]) {
    const { gm, call } = scripted(json(200, { id: "18c0sent" }), readBack);
    assert.deepEqual(await gm.send(call, { mime: MIME, threadId: null }), { messageId: "18c0sent", internetMessageId: null, threadId: null });
  }
  const { http, gm, call } = scripted(json(200, { notAnId: true }));
  assert.deepEqual(await gm.send(call, { mime: MIME, threadId: null }), { messageId: null, internetMessageId: null, threadId: null });
  assert.equal(http.asked.length, 1);
});

test("each failure says what became of the mail: asked to wait or never sent -- not sent; refused -- not sent; Gmail's own failure, or no answer -- not known", async () => {
  const gmailError = (status: number, reason: string) => json(status, { error: { code: status, errors: [{ reason }] } }, { "retry-after": "9" });
  const cases: Array<[Scripted, EmailProviderProblem, RegExp]> = [
    [json(401, { error: { code: 401 } }), "auth", /401/],
    [gmailError(429, "rateLimitExceeded"), "throttled", /429/],
    [gmailError(403, "userRateLimitExceeded"), "throttled", /403, userRateLimitExceeded/],
    [gmailError(403, "rateLimitExceeded"), "throttled", /403, rateLimitExceeded/],
    [gmailError(403, "insufficientPermissions"), "refused", /403, insufficientPermissions/],
    [gmailError(400, "invalidArgument"), "refused", /400, invalidArgument/],
    [gmailError(404, "notFound"), "refused", /404/],
    [gmailError(500, "backendError"), "unknown", /500/],
    [gmailError(503, "backendError"), "unknown", /503/],
    [new EgressError("unresolved", "gmail.googleapis.com does not resolve", false, at), "unavailable", /could not be reached/],
    [new EgressError("timeout", "gmail.googleapis.com did not answer in time", true, at), "unknown", /did not arrive/],
    [new EgressError("too_large", "gmail.googleapis.com's answer is larger than 65536 bytes", true, at), "unknown", /did not arrive/],
  ];
  for (const [answer, problem, said] of cases) {
    const { http, gm, call } = scripted(answer);
    const err = await failure(gm.send(call, { mime: MIME, threadId: null }));
    assert.equal(err.problem, problem, err.message);
    assert.match(err.message, said);
    if (problem === "throttled") assert.equal(err.retryAfterMs, 9000);
    assert.equal(http.asked.length, 1);
  }
});

test("a thread's id that is none is refused before anything is handed over", async () => {
  for (const threadId of ["..", "a b", "", "x".repeat(2000)]) {
    const { http, gm, call } = scripted();
    const err = await failure(gm.send(call, { mime: MIME, threadId }));
    assert.equal(err.problem, "refused");
    assert.equal(http.asked.length, 0);
  }
});
