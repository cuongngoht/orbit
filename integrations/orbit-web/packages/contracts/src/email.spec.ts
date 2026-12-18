// A MAILBOX SIGN-IN, AS THE OWNER'S ROUTES TAKE IT (0.8.2): started for one provider (reading, and sending only when
// asked), and finished with exactly one of the provider's code or its own word for why there is none -- each made only of
// the characters such an answer is made of, and bounded.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkFinishEmailSignIn, checkReconcileEmailOutbound, checkStartEmailSignIn, EMAIL_LIMITS, EMAIL_RECONCILE_OUTCOMES, isEmailProviderKind, mailboxAccessOf, recipientAllowed, recipientEntryOf, type UpdateMailboxAccess } from "./email.js";
import type { Checked } from "./validate.js";

const ok = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, c.ok ? "" : c.errors.join("; "));
  return c.value;
};
const errorsOf = <T>(c: Checked<T>): string[] => {
  assert.ok(!c.ok, "it was accepted");
  return c.errors;
};

test("a sign-in starts for one provider, reading only unless sending is asked for", () => {
  assert.deepEqual(ok(checkStartEmailSignIn({ provider: "microsoft" })), { provider: "microsoft", send: false, connectionId: null });
  const id = randomUUID();
  assert.deepEqual(ok(checkStartEmailSignIn({ provider: "google", send: true, connectionId: id })), { provider: "google", send: true, connectionId: id });
  assert.deepEqual(ok(checkStartEmailSignIn({ provider: "google", send: false, connectionId: null })), { provider: "google", send: false, connectionId: null });
});

test("a sign-in names a provider Orbit Web knows, says send as true or false, and names a connection by its id", () => {
  assert.match(errorsOf(checkStartEmailSignIn({ provider: "yahoo" })).join(), /provider must be one of microsoft, google/);
  assert.match(errorsOf(checkStartEmailSignIn({})).join(), /provider must be one of/);
  assert.match(errorsOf(checkStartEmailSignIn({ provider: "microsoft", send: "yes" })).join(), /send must be true or false/);
  assert.match(errorsOf(checkStartEmailSignIn({ provider: "microsoft", connectionId: "c-1" })).join(), /connectionId must be a connection's id/);
  assert.match(errorsOf(checkStartEmailSignIn({ provider: "microsoft", scope: "Mail.ReadWrite" })).join(), /scope is not a field of this request/);
  assert.match(errorsOf(checkStartEmailSignIn({ provider: "microsoft", redirectUri: "https://evil.example/cb" })).join(), /redirectUri is not a field/);
  assert.deepEqual(errorsOf(checkStartEmailSignIn(["microsoft"])), ["the body must be a JSON object"]);
  assert.deepEqual(errorsOf(checkStartEmailSignIn(null)), ["the body must be a JSON object"]);
});

test("a sign-in finishes with the provider's code, or with the provider's word for why there is none", () => {
  const state = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYg";
  assert.deepEqual(ok(checkFinishEmailSignIn({ state, code: "4/0AeaYSHB-x_y.z~1" })), { state, code: "4/0AeaYSHB-x_y.z~1", error: null });
  assert.deepEqual(ok(checkFinishEmailSignIn({ state, code: "M.C507_BAY.2.U.0a1b2c3d", error: null })), { state, code: "M.C507_BAY.2.U.0a1b2c3d", error: null });
  assert.deepEqual(ok(checkFinishEmailSignIn({ state, error: "access_denied" })), { state, code: null, error: "access_denied" });
  assert.deepEqual(ok(checkFinishEmailSignIn({ state, code: null, error: "consent_required" })), { state, code: null, error: "consent_required" });
});

test("a finish gives exactly one of a code and an error", () => {
  const state = "abc";
  assert.match(errorsOf(checkFinishEmailSignIn({ state })).join(), /one of the two/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state, code: null, error: null })).join(), /one of the two/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state, code: "c", error: "access_denied" })).join(), /one of the two/);
});

test("a state, a code and an error are made only of what such answers are made of, and bounded", () => {
  assert.match(errorsOf(checkFinishEmailSignIn({ code: "c" })).join(), /state must be the sign-in's state/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "", code: "c" })).join(), /state must be the sign-in's state/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "a b", code: "c" })).join(), /state must be the sign-in's state/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "<script>", code: "c" })).join(), /state must be the sign-in's state/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s".repeat(EMAIL_LIMITS.stateLength + 1), code: "c" })).join(), /state must be/);
  assert.ok(checkFinishEmailSignIn({ state: "s".repeat(EMAIL_LIMITS.stateLength), code: "c" }).ok);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", code: 'a"b' })).join(), /code must be the code the provider sent back/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", code: "" })).join(), /code must be/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", code: "c".repeat(EMAIL_LIMITS.codeLength + 1) })).join(), /code must be/);
  assert.ok(checkFinishEmailSignIn({ state: "s", code: "c".repeat(EMAIL_LIMITS.codeLength) }).ok);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", error: "Access Denied" })).join(), /error must be the provider's own word/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", error: "<img src=x>" })).join(), /error must be/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", error: "e".repeat(101) })).join(), /error must be/);
  assert.match(errorsOf(checkFinishEmailSignIn({ state: "s", code: "c", error_description: "anything" })).join(), /error_description is not a field/);
  assert.deepEqual(errorsOf(checkFinishEmailSignIn("state=s&code=c")), ["the body must be a JSON object"]);
});

test("the providers are Microsoft and Google", () => {
  assert.ok(isEmailProviderKind("microsoft"));
  assert.ok(isEmailProviderKind("google"));
  assert.ok(!isEmailProviderKind("smtp"));
  assert.ok(!isEmailProviderKind(undefined));
});

test("a mailbox an employee may read: the folders a person chose, by their ids; attachments only when let; an expiry or none", () => {
  const id = randomUUID();
  const errors: string[] = [];
  assert.deepEqual(mailboxAccessOf([{ connectionId: id, enabled: true, folders: ["AAMkAGI2LTk2=", "Label_12", "INBOX"], attachments: true, expiresInDays: 30 }], errors), [
    { connectionId: id, enabled: true, folders: ["AAMkAGI2LTk2=", "Label_12", "INBOX"], attachments: true, reply: false, send: false, recipients: [], expiresInDays: 30 },
  ]);
  assert.deepEqual(errors, []);
  // Turned off, it takes nothing else.
  assert.deepEqual(mailboxAccessOf([{ connectionId: id, enabled: false }], errors), [{ connectionId: id, enabled: false, folders: [], attachments: false, reply: false, send: false, recipients: [], expiresInDays: null }]);
  assert.deepEqual(errors, []);
  const refused = (m: Record<string, unknown>): string => {
    const e: string[] = [];
    mailboxAccessOf([{ connectionId: id, enabled: true, folders: ["INBOX"], ...m }], e);
    assert.ok(e.length > 0, `accepted: ${JSON.stringify(m)}`);
    return e.join("; ");
  };
  assert.match(refused({ folders: [] }), /folders must name 1 to 50/);
  assert.match(refused({ folders: Array.from({ length: EMAIL_LIMITS.grantFolders + 1 }, (_, i) => `F${i}`) }), /folders must name 1 to 50/);
  assert.match(refused({ folders: ["INBOX", "INBOX"] }), /names a folder twice/);
  assert.match(refused({ folders: ["../me/messages"] }), /folders must name/);
  assert.match(refused({ folders: ["INBOX?x=1"] }), /folders must name/);
  assert.match(refused({ folders: ["a".repeat(EMAIL_LIMITS.folderIdLength + 1)] }), /folders must name/);
  assert.match(refused({ attachments: "yes" }), /attachments must be true or false/);
  assert.match(refused({ expiresInDays: 0 }), /expiresInDays must be 1-365/);
  assert.match(refused({ expiresInDays: 366 }), /expiresInDays must be 1-365/);
  // "keep": the end the grant in force has -- only that word.
  assert.deepEqual(mailboxAccessOf([{ connectionId: id, enabled: true, folders: ["INBOX"], expiresInDays: "keep" }], errors), [
    { connectionId: id, enabled: true, folders: ["INBOX"], attachments: false, reply: false, send: false, recipients: [], expiresInDays: "keep" },
  ]);
  assert.deepEqual(errors, []);
  for (const v of ["Keep", "keep ", "30", true]) assert.match(refused({ expiresInDays: v }), /expiresInDays must be 1-365, null for a grant that does not expire, or "keep"/, JSON.stringify(v));
  assert.match(refused({ token: "ya29.x" }), /token is not a field of a mailbox's access/);
  assert.match(refused({ connectionId: "c-1" }), /connectionId must be a mailbox connection's id/);
  const off = (m: Record<string, unknown>): string => {
    const e: string[] = [];
    mailboxAccessOf([{ connectionId: id, enabled: false, ...m }], e);
    return e.join("; ");
  };
  for (const m of [{ folders: ["INBOX"] }, { attachments: true }, { expiresInDays: 3 }, { expiresInDays: "keep" }]) assert.match(off(m), /turned off: it takes no folders/, JSON.stringify(m));
  // Each connection once; at least one, at most as many as an account keeps.
  const twice: string[] = [];
  mailboxAccessOf([{ connectionId: id, enabled: false }, { connectionId: id, enabled: false }], twice);
  assert.match(twice.join(), /named twice/);
  for (const list of [[], "all", Array.from({ length: EMAIL_LIMITS.connections + 1 }, () => ({ connectionId: randomUUID(), enabled: false }))]) {
    const e: string[] = [];
    mailboxAccessOf(list, e);
    assert.match(e.join(), /mailboxes must name 1 to 20 mailbox connections/, JSON.stringify(list).slice(0, 60));
  }
});

test("a grant may let its employee reply and send, each only to its allow-list: replying or sending names somebody, and an allow-list means nothing without them", () => {
  const id = randomUUID();
  const given = (m: Record<string, unknown>): { errors: string[]; access: UpdateMailboxAccess | undefined } => {
    const errors: string[] = [];
    const access = mailboxAccessOf([{ connectionId: id, enabled: true, folders: ["INBOX"], ...m }], errors)[0];
    return { errors, access };
  };
  const reply = given({ reply: true, recipients: ["Ops@Example.com", "@partner.example", "ops@example.com"] });
  assert.deepEqual(reply.errors, []);
  assert.deepEqual([reply.access?.reply, reply.access?.send, reply.access?.recipients], [true, false, ["ops@example.com", "@partner.example"]]);
  const both = given({ reply: true, send: true, recipients: ["@example.com"] });
  assert.deepEqual([both.errors, both.access?.reply, both.access?.send], [[], true, true]);
  for (const m of [{ reply: true }, { send: true, recipients: [] }, { reply: true, send: true }]) {
    assert.match(given(m).errors.join(), /recipients must name at least one address or @domain/, JSON.stringify(m));
  }
  assert.match(given({ recipients: ["ops@example.com"] }).errors.join(), /recipients only matter to replying or sending/);
});

test("a person's word on a mail whose sending is not known is one of three, and nothing more", () => {
  assert.deepEqual([...EMAIL_RECONCILE_OUTCOMES], ["sent", "not_sent", "resend"]);
  for (const outcome of EMAIL_RECONCILE_OUTCOMES) assert.deepEqual(ok(checkReconcileEmailOutbound({ outcome })), { outcome });
  assert.match(errorsOf(checkReconcileEmailOutbound({ outcome: "delivered" })).join(), /outcome must be one of sent, not_sent, resend/);
  assert.match(errorsOf(checkReconcileEmailOutbound({ outcome: "sent", note: "checked" })).join(), /note is not a field of this request/);
  for (const body of [{}, "sent", null, [], { outcome: null }]) assert.equal(checkReconcileEmailOutbound(body).ok, false, JSON.stringify(body));
});

test("an allow-list names addresses or whole domains -- never a name, a route, a comment or a wildcard -- and binds as lower case", () => {
  for (const [given, kept] of [["Ops@Example.COM", "ops@example.com"], ["@example.com", "@example.com"], ["first.last+tag@sub.example.co.uk", "first.last+tag@sub.example.co.uk"], ["o'brien@example.ie", "o'brien@example.ie"], ["a@xn--80ak6aa92e.com", "a@xn--80ak6aa92e.com"]] as const) {
    assert.equal(recipientEntryOf(given), kept, given);
  }
  for (const bad of ["*@example.com", "@*.example.com", "ops@*", "Ops <ops@example.com>", "ops@example", "ops@localhost", "ops@127.0.0.1", "ops@[127.0.0.1]", "ops@example.com\r\nBcc: x@y.z", "ops", "@", "ops@", "a..b@example.com", ".a@example.com", "a@-example.com", "a@example.com.", "a%b@example.com", "\"a b\"@example.com", "ops@exa mple.com", `${"a".repeat(65)}@example.com`, `a@${"b".repeat(250)}.com`, 7, null]) {
    assert.equal(recipientEntryOf(bad), null, String(bad));
  }
  const list = ["ops@example.com", "@partner.example"];
  assert.equal(recipientAllowed(list, "OPS@example.com"), true);
  assert.equal(recipientAllowed(list, "anyone@partner.example"), true);
  assert.equal(recipientAllowed(list, "anyone@sub.partner.example"), false, "a domain allows itself, not the domains under it");
  assert.equal(recipientAllowed(list, "other@example.com"), false);
  assert.equal(recipientAllowed(list, "@partner.example"), false, "a domain is not an address to write to");
  assert.equal(recipientAllowed(list, "Ops <ops@example.com>"), false);
});
