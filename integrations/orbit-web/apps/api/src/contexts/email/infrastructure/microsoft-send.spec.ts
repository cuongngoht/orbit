// SENDING FROM AN OUTLOOK MAILBOX THROUGH GRAPH (0.8.2, P4-3), over a scripted way out: the mail Orbit Web wrote is handed
// over whole, as MIME, in the mailbox's turn and with the sign-in's token; Graph's 202 is only that it TOOK the mail; and
// every failure says what became of the mail -- not sent (and may be handed over again), not sent (and never will be by
// asking again), or not known (and never handed over again blindly).
import assert from "node:assert/strict";
import { test } from "node:test";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { bySecret } from "../../../infra/oauth/oauth.js";
import { json, scriptedHttp, type Scripted } from "../../../testing/scripted-http.js";
import { EmailProviderError, type EmailProviderProblem, type MailboxCall } from "../application/email-provider.port.js";
import { GRAPH, MicrosoftMail } from "./microsoft.js";

const CLIENT = { clientId: "11111111-2222-3333-4444-555555555555", clientSecret: "Client-Secret-Value", tenant: "organizations" };
const TOKEN = "at-graph-token";
const MIME = "From: ada@contoso.example\r\nTo: lin@fabrikam.example\r\nSubject: Hi\r\n\r\nSGk=\r\n";
const at = { host: "graph.microsoft.com", port: 443, address: "203.0.113.7", code: null };

function scripted(...answers: Scripted[]) {
  const http = scriptedHttp(...answers);
  let turns = 0;
  const call: MailboxCall = {
    mailbox: "microsoft:ada",
    accessToken: TOKEN,
    turn: (request) => {
      turns += 1;
      return request();
    },
  };
  return { http, ms: new MicrosoftMail(bySecret(CLIENT), CLIENT.tenant, http.port), call, turns: () => turns };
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

test("a mail is handed to Graph whole, as base64 MIME, in the mailbox's turn: its 202 says Graph took it, and names nothing", async () => {
  const { http, ms, call, turns } = scripted({ status: 202, headers: {}, body: Buffer.alloc(0) });
  assert.deepEqual(await ms.send(call, { mime: MIME, threadId: "AAQkAGConversation=" }), { messageId: null, internetMessageId: null, threadId: null });
  assert.equal(turns(), 1);
  const [r] = http.asked;
  assert.equal(r?.method, "POST");
  assert.equal(r?.url, `${GRAPH}/me/sendMail`);
  assert.equal(r?.headers?.authorization, `Bearer ${TOKEN}`);
  assert.equal(r?.headers?.["content-type"], "text/plain");
  assert.equal(Buffer.from(r?.body ?? "", "base64").toString("utf8"), MIME);
});

test("each failure says what became of the mail: asked to wait or never sent -- not sent; refused -- not sent; Graph's own failure, or no answer -- not known", async () => {
  const cases: Array<[Scripted, EmailProviderProblem, RegExp]> = [
    [json(401, { error: { code: "InvalidAuthenticationToken" } }), "auth", /401/],
    [json(429, { error: { code: "ApplicationThrottled" } }, { "retry-after": "7" }), "throttled", /429/],
    [json(400, { error: { code: "ErrorMimeContentInvalid" } }), "refused", /400, ErrorMimeContentInvalid/],
    [json(403, { error: { code: "ErrorAccessDenied" } }), "refused", /403, ErrorAccessDenied/],
    [json(413, { error: { code: "ErrorMessageSizeExceeded" } }), "refused", /413/],
    // Graph's own failure, a 503 too, may have come after it sent the mail.
    [json(500, { error: { code: "InternalServerError" } }), "unknown", /500/],
    [json(503, { error: { code: "ServiceUnavailable" } }, { "retry-after": "5" }), "unknown", /503/],
    [json(504, {}), "unknown", /504/],
    // The way out: never connected -- not sent; connected and no answer, or an answer larger than read -- not known.
    [new EgressError("unresolved", "graph.microsoft.com does not resolve", false, at), "unavailable", /could not be reached/],
    [new EgressError("unreachable", "graph.microsoft.com could not be reached", false, { ...at, code: "ECONNREFUSED" }), "unavailable", /could not be reached/],
    [new EgressError("timeout", "graph.microsoft.com did not answer in time", true, at), "unknown", /did not arrive/],
    [new EgressError("cut_off", "graph.microsoft.com's answer was cut off", true, at), "unknown", /did not arrive/],
    [new EgressError("too_large", "graph.microsoft.com's answer is larger than 65536 bytes", true, at), "unknown", /did not arrive/],
  ];
  for (const [answer, problem, said] of cases) {
    const { ms, call } = scripted(answer);
    const err = await failure(ms.send(call, { mime: MIME, threadId: null }));
    assert.equal(err.problem, problem, `${err.message}`);
    assert.match(err.message, said);
    if (problem === "throttled") assert.equal(err.retryAfterMs, 7000);
  }
});

test("a mailbox busy with Orbit Web's other requests hands nothing over: the mail was not sent", async () => {
  const { http, ms } = scripted();
  const busy: MailboxCall = { mailbox: "microsoft:ada", accessToken: TOKEN, turn: () => Promise.reject(new EmailProviderError("throttled", "The mailbox is busy", 15_000)) };
  const err = await failure(ms.send(busy, { mime: MIME, threadId: null }));
  assert.equal(err.problem, "throttled");
  assert.equal(http.asked.length, 0);
});
