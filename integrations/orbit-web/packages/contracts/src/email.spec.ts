// A MAILBOX SIGN-IN, AS THE OWNER'S ROUTES TAKE IT (0.8.2): started for one provider (reading, and sending only when
// asked), and finished with exactly one of the provider's code or its own word for why there is none -- each made only of
// the characters such an answer is made of, and bounded.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkFinishEmailSignIn, checkStartEmailSignIn, EMAIL_LIMITS, isEmailProviderKind } from "./email.js";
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
