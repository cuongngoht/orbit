// MAIL A DELIVERY SENDS, THROUGH ITS MAILBOX: written by Orbit Web's one writer of mail (its Message-ID, the headers
// that say an automation and Orbit Web sent it), checked once more when the mailbox's turn comes -- nothing handed over
// when it no longer stands -- and what the provider said comes back as it was: taken (never "delivered"), not taken now
// (tried again, after the provider's own wait held to between a second and an hour), not taken for good, or not known
// once it was handed over and no answer said it was not sent.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { DeliveryMailAnswer, DeliveryMailRequest } from "../../delivery/application/delivery-mail.port.js";
import { DeliveryMailer, deliveryMailAnswerOf } from "./delivery-mail.js";
import { EmailProviderError, type EmailProvider, type MailboxCall, type MailSent, type MailToSend } from "./email-provider.port.js";
import type { MailboxRead, MailboxReader } from "./mailbox-reader.js";

const ID = randomUUID();
const request = (o: Partial<DeliveryMailRequest> = {}): DeliveryMailRequest => ({
  orbitId: randomUUID(),
  connectionId: randomUUID(),
  deliveryId: ID,
  mailbox: "results@example.com",
  messageId: `<${ID}@example.com>`,
  to: ["cfo@example.com", "board@example.org"],
  subject: "Delivered: Monthly report",
  text: "Monthly report\n\nIts accepted files:\n- report.md (text/markdown, 7 bytes, SHA-256 ab)",
  date: new Date("2026-12-04T10:00:00.000Z"),
  attempt: 1,
  ...o,
});

// A mailbox reached as the reader reaches it: `before` fails before the mailbox's turn (its sign-in, say); `send` is the
// provider's answer once the mail is handed over. What was handed over is kept.
function mailer(o: { before?: unknown; send?: (mail: MailToSend) => Promise<MailSent> } = {}): { mailer: DeliveryMailer; handed: MailToSend[] } {
  const handed: MailToSend[] = [];
  const reader = {
    read: async <T>(_orbitId: string, _connectionId: string, read: MailboxRead<T>): Promise<T> => {
      if (o.before !== undefined) throw o.before;
      const provider = {
        send: async (_call: MailboxCall, mail: MailToSend): Promise<MailSent> => {
          handed.push(mail);
          return (o.send ?? (async () => ({ messageId: null, internetMessageId: null, threadId: null })))(mail);
        },
      } as unknown as EmailProvider;
      return read(provider, { mailbox: "results@example.com", accessToken: "a-token", turn: (ask) => ask() });
    },
  } as unknown as MailboxReader;
  return { mailer: new DeliveryMailer(reader), handed };
}
const standing = async (): Promise<string | null> => null;
const failing = (err: unknown) => async (): Promise<MailSent> => {
  throw err;
};

test("a mail taken by its provider is said taken, with the Message-ID it went out with when the provider names one", async () => {
  const m = mailer();
  assert.deepEqual(await m.mailer.send(request(), standing), { kind: "accepted", internetMessageId: null });
  const [mail, ...more] = m.handed;
  assert.ok(mail !== undefined && more.length === 0, "handed over once");
  assert.equal(mail.threadId, null);
  const head = mail.mime.slice(0, mail.mime.indexOf("\r\n\r\n"));
  for (const line of ["From: results@example.com", "To: cfo@example.com,", "Subject: Delivered: Monthly report", `Message-ID: <${ID}@example.com>`, "Auto-Submitted: auto-generated", `X-Orbit-Web-Outbound: ${ID}`]) assert.ok(head.includes(line), `${line} is not in ${head}`);
  const named = mailer({ send: async () => ({ messageId: "m-1", internetMessageId: `<${ID}@example.com>`, threadId: "t-1" }) });
  assert.deepEqual(await named.mailer.send(request(), standing), { kind: "accepted", internetMessageId: `<${ID}@example.com>` });
  const odd = mailer({ send: async () => ({ messageId: "m-1", internetMessageId: "not a message id", threadId: null }) });
  assert.deepEqual(await odd.mailer.send(request(), standing), { kind: "accepted", internetMessageId: null });
});

test("a mail that no longer stands when its mailbox's turn comes is not handed over", async () => {
  const m = mailer();
  let asked = 0;
  const answer = await m.mailer.send(request(), async () => {
    asked += 1;
    return 'its destination "Board" is turned off';
  });
  assert.deepEqual(answer, { kind: "failed", reason: 'Not sent: its destination "Board" is turned off.' });
  assert.deepEqual([asked, m.handed.length], [1, 0]);
});

test("a mail Orbit Web would not write is not handed over, and says why", async () => {
  const m = mailer();
  assert.deepEqual(await m.mailer.send(request({ subject: "Q3\r\nBcc: eve@evil.example" }), standing), { kind: "failed", reason: "Not sent: a subject is one line: it holds no line break and no control character." });
  assert.deepEqual(await m.mailer.send(request({ to: [] }), standing), { kind: "failed", reason: "Not sent: a mail goes to someone: it names no recipient." });
  assert.equal(m.handed.length, 0);
});

test("what the provider said when it did not take the mail: refused or signed out for good, busy or unreachable for now", async () => {
  const cases: Array<[EmailProviderError, DeliveryMailAnswer | ((a: DeliveryMailAnswer) => void)]> = [
    [new EmailProviderError("refused", "Sending the mail: the provider refused it (403)"), { kind: "failed", reason: "Not sent: its mailbox's provider refused it (Sending the mail: the provider refused it (403))." }],
    [new EmailProviderError("auth", "the provider no longer honours this sign-in (401)"), { kind: "failed", reason: "Not sent: its mailbox's sign-in no longer works (the provider no longer honours this sign-in (401)). A person of the account signs in to it again, then sends it again." }],
    [new EmailProviderError("throttled", "429", 120_000), { kind: "later", reason: "Its mailbox's provider asked Orbit Web to wait: it is tried again later.", waitMs: 120_000 }],
    [new EmailProviderError("throttled", "429", 36_000_000), { kind: "later", reason: "Its mailbox's provider asked Orbit Web to wait: it is tried again later.", waitMs: 3_600_000 }],
    [new EmailProviderError("throttled", "429", 5), { kind: "later", reason: "Its mailbox's provider asked Orbit Web to wait: it is tried again later.", waitMs: 1000 }],
    [new EmailProviderError("registration", "the client secret expired"), { kind: "later", reason: "Orbit Web's registration with its mailbox's provider does not work now (the client secret expired): it is tried again later.", waitMs: 15 * 60_000 }],
    [
      new EmailProviderError("unavailable", "503"),
      (a) => {
        assert.equal(a.kind, "later");
        assert.equal((a as { reason: string }).reason, "Its mailbox's provider could not be reached, or failed before taking it (503): it is tried again later.");
        const ms = (a as { waitMs: number }).waitMs;
        assert.ok(ms >= 15_000 && ms <= 25_000, `the third try's pause: ${ms}`);
      },
    ],
  ];
  for (const [err, expected] of cases) {
    const m = mailer({ send: failing(err) });
    const a = await m.mailer.send(request({ attempt: 3 }), standing);
    if (typeof expected === "function") expected(a);
    else assert.deepEqual(a, expected, err.message);
    assert.equal(m.handed.length, 1);
  }
});

test("once handed over, a mail whose answer was lost -- or that failed in a way nothing explains -- is not known: never handed over again by itself", async () => {
  for (const err of [new EmailProviderError("unknown", "the provider's answer did not arrive (timeout)"), new Error("socket hang up")]) {
    const a = await mailer({ send: failing(err) }).mailer.send(request(), standing);
    assert.equal(a.kind, "unknown", String(err));
    assert.match((a as { reason: string }).reason, /^Its mailbox's provider may have taken it to send, and whether it did is not known: Orbit Web never sends it again by itself/);
  }
});

test("before it is handed over -- its sign-in renewed, its turn awaited -- nothing was sent: tried again, or ended when its sign-in is lost", async () => {
  const unanswered = await mailer({ before: new EmailProviderError("unknown", "the renewal went unanswered") }).mailer.send(request(), standing);
  assert.equal(unanswered.kind, "later");
  assert.equal((unanswered as { reason: string }).reason, "It could not be handed to its mailbox's provider (the renewal went unanswered): it is tried again later.");
  assert.deepEqual(await mailer({ before: new EmailProviderError("auth", "invalid_grant") }).mailer.send(request(), standing), {
    kind: "failed",
    reason: "Not sent: its mailbox's sign-in no longer works (invalid_grant). A person of the account signs in to it again, then sends it again.",
  });
  const odd = await mailer({ before: new Error("the database went away") }).mailer.send(request({ attempt: 1 }), standing);
  assert.equal(odd.kind, "later");
  assert.equal((odd as { reason: string }).reason, "Orbit Web could not hand it to its mailbox's provider (the database went away): it is tried again later.");
  const ms = (odd as { waitMs: number }).waitMs;
  assert.ok(ms >= 3750 && ms <= 6250, `the first try's pause: ${ms}`);
});

test("how a failed hand-over ends, by whether the mail was handed over", () => {
  assert.equal(deliveryMailAnswerOf(new EmailProviderError("refused", "no"), true, 1).kind, "unknown", "handed over: not known, whatever the provider said after");
  assert.equal(deliveryMailAnswerOf(new Error("x"), true, 1).kind, "unknown");
  assert.equal(deliveryMailAnswerOf(new EmailProviderError("refused", "no"), false, 1).kind, "failed");
});

test("a delivery's Message-ID is its id at its mailbox's domain, and a mail is checked as it would be written", () => {
  const { mailer: m } = mailer();
  assert.equal(m.messageIdOf(ID, "Results@Example.COM"), `<${ID}@example.com>`);
  assert.equal(m.messageIdOf(ID, "not an address"), null);
  assert.equal(m.messageIdOf("not-an-id", "results@example.com"), null);
  const mail = { deliveryId: ID, messageId: `<${ID}@example.com>`, mailbox: "results@example.com", to: ["cfo@example.com"], subject: "Delivered: Q3", text: "Q3" };
  assert.equal(m.problemOf(mail), null);
  assert.equal(m.problemOf({ ...mail, subject: " " }), "its subject must say something");
  assert.equal(m.problemOf({ ...mail, text: `Q3 ${String.fromCharCode(0x202e)}` }), "its text holds a character that reorders how text reads (a bidirectional override or isolate)");
  assert.equal(m.problemOf({ ...mail, messageId: "no" }), "results@example.com is not an address a mail is sent from");
  assert.equal(m.problemOf({ ...mail, mailbox: "results", messageId: `<${ID}@orbit-web.invalid>` }), "the mailbox's address is not one a mail is sent from");
  assert.equal(m.problemOf({ ...mail, to: [] }), "a mail goes to someone: it names no recipient");
});
