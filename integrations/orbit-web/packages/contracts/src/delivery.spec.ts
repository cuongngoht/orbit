// A DELIVERY DESTINATION, AS THE OWNER'S ROUTES TAKE IT (0.8.2): people of the account by their address, an https
// webhook (never with a credential or a fragment in it), or exact addresses mailed from a connected mailbox -- each bounded,
// each of the kind it was made, and its signing secret replaced with a bounded overlap.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  checkCreateDestination,
  checkRotateDestinationSecret,
  checkUpdateDestination,
  DELIVERY_ATTESTABLE,
  DELIVERY_CANCELLABLE,
  DELIVERY_LIMITS,
  DELIVERY_RESENDABLE,
  DELIVERY_STATE_TEXT,
  DELIVERY_STATES,
  webhookUrlOf,
} from "./delivery.js";
import type { Checked } from "./validate.js";

const ok = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, c.ok ? "" : c.errors.join("; "));
  return c.value;
};
const refused = <T>(c: Checked<T>, why: RegExp): string[] => {
  assert.ok(!c.ok, "it was accepted");
  assert.match(c.errors.join(" | "), why);
  return c.errors;
};
const inbox = (addresses: unknown) => ({ name: "Finance", settings: { kind: "inbox", addresses } });
const webhook = (url: unknown, extra: Record<string, unknown> = {}) => ({ name: "Ticketing", settings: { kind: "webhook", url, ...extra } });

test("an inbox destination names people by their exact address, kept in lower case and each once", () => {
  assert.deepEqual(ok(checkCreateDestination({ name: "  Finance   team ", settings: { kind: "inbox", addresses: ["Ann@Example.COM", " ann@example.com ", "bob@example.com"] } })), {
    name: "Finance team",
    description: "",
    settings: { kind: "inbox", addresses: ["ann@example.com", "bob@example.com"] },
  });
  refused(checkCreateDestination(inbox(["@example.com"])), /is not an email address \(no names, no @domains, no wildcards\)/);
  refused(checkCreateDestination(inbox(["*@example.com"])), /is not an email address/);
  refused(checkCreateDestination(inbox(["Ann <ann@example.com>"])), /is not an email address/);
  refused(checkCreateDestination(inbox([])), /settings.addresses must be 1-10 email addresses/);
  refused(checkCreateDestination(inbox(Array.from({ length: DELIVERY_LIMITS.inboxAddresses + 1 }, (_, i) => `p${i}@example.com`))), /must be 1-10/);
});

test("a webhook is an https address with no user, password or fragment, kept as the URL standard writes it", () => {
  assert.deepEqual(ok(checkCreateDestination(webhook("https://Hooks.Example.com:8443/in/orbit?team=7"))).settings, { kind: "webhook", url: "https://hooks.example.com:8443/in/orbit?team=7", private: false });
  assert.equal((ok(checkCreateDestination(webhook("https://10.1.2.3/hook", { private: true }))).settings as { private: boolean }).private, true);
  for (const url of ["http://hooks.example.com/in", "ftp://hooks.example.com/in", "https://user:pw@hooks.example.com/in", "https://token@hooks.example.com/in", "https://hooks.example.com/in#frag", "https://hooks.example.com/in path", "https://hooks.example.com/\u0000", "hooks.example.com/in", "", 42]) {
    refused(checkCreateDestination(webhook(url)), /settings.url must be an https address/);
  }
  refused(checkCreateDestination(webhook(`https://hooks.example.com/${"a".repeat(DELIVERY_LIMITS.urlLength)}`)), /settings.url must be an https address of at most 2048/);
  refused(checkCreateDestination(webhook("https://hooks.example.com/in", { private: "yes" })), /settings.private must be true or false/);
  refused(checkCreateDestination(webhook("https://hooks.example.com/in", { secret: "mine" })), /settings: secret is not a field/);
  assert.deepEqual(webhookUrlOf("https://hooks.example.com/a/b?c=d"), { href: "https://hooks.example.com/a/b?c=d", origin: "https://hooks.example.com" });
  assert.equal(webhookUrlOf("https://hooks.example.com:443/x")?.origin, "https://hooks.example.com", "the default port is not part of the origin");
});

test("an email destination names a mailbox connection by its id and 1-20 exact addresses", () => {
  const connectionId = randomUUID();
  assert.deepEqual(ok(checkCreateDestination({ name: "Board", description: "Monthly packs", settings: { kind: "email", connectionId, recipients: ["CFO@example.com", "board@example.org"] } })).settings, {
    kind: "email",
    connectionId,
    recipients: ["cfo@example.com", "board@example.org"],
  });
  refused(checkCreateDestination({ name: "Board", settings: { kind: "email", connectionId: "mailbox-1", recipients: ["a@example.com"] } }), /settings.connectionId must be a mailbox connection's id/);
  refused(checkCreateDestination({ name: "Board", settings: { kind: "email", connectionId, recipients: ["@example.com"] } }), /is not an email address/);
  refused(checkCreateDestination({ name: "Board", settings: { kind: "email", connectionId, recipients: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) } }), /settings.recipients must be 1-20/);
});

test("a destination has a name, at most a description, and settings of a kind Orbit Web delivers to -- nothing else", () => {
  refused(checkCreateDestination({ name: "", settings: { kind: "inbox", addresses: ["a@example.com"] } }), /name must be 1-80 printable characters/);
  refused(checkCreateDestination({ name: "x".repeat(81), settings: { kind: "inbox", addresses: ["a@example.com"] } }), /name must be 1-80/);
  refused(checkCreateDestination({ name: "N", description: "d".repeat(501), settings: { kind: "inbox", addresses: ["a@example.com"] } }), /description must be at most 500/);
  refused(checkCreateDestination({ name: "N", settings: { kind: "sms", to: "+100" } }), /settings.kind must be one of inbox, webhook, email/);
  refused(checkCreateDestination({ name: "N" }), /settings must be an object/);
  refused(checkCreateDestination({ name: "N", settings: { kind: "inbox", addresses: ["a@example.com"] }, state: "enabled" }), /state is not a field of this request/);
  refused(checkCreateDestination([]), /the body must be a JSON object/);
});

test("a change keeps a destination's kind, may leave a webhook's address as it is, and says what it changes", () => {
  assert.deepEqual(ok(checkUpdateDestination({ settings: { kind: "webhook", private: true } }, "webhook")), { settings: { kind: "webhook", private: true } });
  // Whether it is internal, left out, stays as a person last said: a new address alone is not a word about it.
  assert.deepEqual(ok(checkUpdateDestination({ settings: { kind: "webhook", url: "https://new.example.com/in" } }, "webhook")), { settings: { kind: "webhook", url: "https://new.example.com/in" } });
  assert.deepEqual(ok(checkUpdateDestination({ settings: { kind: "webhook", url: "https://new.example.com/in", private: false } }, "webhook")), { settings: { kind: "webhook", url: "https://new.example.com/in", private: false } });
  refused(checkUpdateDestination({ settings: { kind: "webhook", private: "no" } }, "webhook"), /settings.private must be true or false/);
  refused(checkUpdateDestination({ settings: { kind: "webhook", url: "http://new.example.com/in" } }, "webhook"), /settings.url must be an https address/);
  refused(checkUpdateDestination({ settings: { kind: "inbox", addresses: ["a@example.com"] } }, "webhook"), /settings.kind must be webhook: a destination's kind never changes/);
  assert.deepEqual(ok(checkUpdateDestination({ state: "disabled" }, "inbox")), { state: "disabled" });
  assert.deepEqual(ok(checkUpdateDestination({ description: "" }, "inbox")), { description: "" });
  refused(checkUpdateDestination({ state: "deleted" }, "inbox"), /state must be one of enabled, disabled, retired/);
  refused(checkUpdateDestination({}, "inbox"), /send a name, a description, a state or settings to change/);
  refused(checkUpdateDestination({ kind: "email" }, "inbox"), /kind is not a field of this request/);
});

test("a webhook's signing secret is replaced at once, or with the old one still signing for at most a week", () => {
  assert.deepEqual(ok(checkRotateDestinationSecret(undefined)), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateDestinationSecret({})), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateDestinationSecret({ keepPreviousHours: 168 })), { keepPreviousHours: 168 });
  refused(checkRotateDestinationSecret({ keepPreviousHours: 169 }), /keepPreviousHours must be 0-168/);
  refused(checkRotateDestinationSecret({ keepPreviousHours: 1.5 }), /keepPreviousHours must be 0-168/);
  refused(checkRotateDestinationSecret({ keepPreviousHours: 1, other: true }), /other is not a field/);
});

test("a person may give a webhook's signing secret -- a receiver's own -- printable, without spaces, long enough to guess by nobody", () => {
  const theirs = `orbwh_${"A1b2_-".repeat(8)}`;
  assert.deepEqual(ok(checkRotateDestinationSecret({ secret: theirs })), { keepPreviousHours: 0, secret: theirs });
  assert.equal(ok(checkCreateDestination({ ...webhook("https://hooks.example.com/in"), secret: theirs })).secret, theirs);
  assert.equal(ok(checkCreateDestination(webhook("https://hooks.example.com/in"))).secret, undefined);
  for (const weak of ["short-secret", "x".repeat(DELIVERY_LIMITS.secretMaxLength + 1), `${"a".repeat(31)} b`, `${"a".repeat(40)}\n`, `${"é".repeat(40)}`, 1234567890123456])
    refused(checkRotateDestinationSecret({ secret: weak }), /secret must be 32-256 printable characters without spaces/);
  refused(checkCreateDestination({ ...inbox(["ann@example.com"]), secret: theirs }), /secret is a webhook's/);
});

test("what a person may say of a delivery depends on where it stands, and nothing is called off while a try is under way", () => {
  for (const list of [DELIVERY_ATTESTABLE, DELIVERY_RESENDABLE, DELIVERY_CANCELLABLE]) for (const s of list) assert.ok(DELIVERY_STATES.includes(s), s);
  assert.ok(!DELIVERY_CANCELLABLE.includes("SENDING"));
  for (const done of ["SENT", "SENDING", "READY", "AWAITING_APPROVAL", "RETRY_WAIT", "ACCEPTED_BY_PROVIDER", "PENDING"] as const) {
    assert.ok(!DELIVERY_ATTESTABLE.includes(done), done);
    assert.ok(!DELIVERY_RESENDABLE.includes(done), done);
  }
  assert.ok(!DELIVERY_CANCELLABLE.includes("SENT") && !DELIVERY_CANCELLABLE.includes("CANCELLED") && !DELIVERY_CANCELLABLE.includes("ACCEPTED_BY_PROVIDER"));
});

test("every delivery state is said in words, and a provider's acceptance is never called a delivery", () => {
  assert.deepEqual(Object.keys(DELIVERY_STATE_TEXT).sort(), [...DELIVERY_STATES].sort());
  assert.doesNotMatch(DELIVERY_STATE_TEXT.ACCEPTED_BY_PROVIDER, /deliver/i);
  assert.doesNotMatch(DELIVERY_STATE_TEXT.NEEDS_RECONCILIATION, /deliver|sent/i);
});
