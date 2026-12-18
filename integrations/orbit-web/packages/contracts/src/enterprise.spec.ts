// A SERVICE ACCOUNT, ITS GRANT AND ITS KEYS, AND WHAT AN EXTERNAL SYSTEM SENDS (0.8.2): the shapes the owner's routes
// and /api/v1 accept -- closed to any other field, bounded, and said back in one canonical form, so two grants that say
// the same are the same revision.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { checkCreateServiceAccount, checkEnterpriseMissionRequest, checkIssueApiKey, checkRevokeApiKey, checkServiceAccountGrant, checkUpdateServiceAccount, ENTERPRISE_LIMITS } from "./enterprise.js";
import type { Checked } from "./validate.js";

const ok = <T>(c: Checked<T>): T => {
  assert.equal(c.ok, true, c.ok ? "" : c.errors.join("; "));
  return (c as { ok: true; value: T }).value;
};
const refused = <T>(c: Checked<T>, ...words: RegExp[]): string[] => {
  assert.equal(c.ok, false, "it was accepted");
  const errors = (c as { ok: false; errors: string[] }).errors;
  for (const w of words) assert.ok(errors.some((e) => w.test(e)), `no error says ${w}: ${errors.join("; ")}`);
  return errors;
};

const D = randomUUID();
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

test("a grant names one department, one or more scopes, the templates it may use and its limits -- in one canonical form", () => {
  const g = ok(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:read", "missions:create", "missions:read"], templateIds: [T2, T1, T2], limits: { missionsPerHour: 10 } }));
  assert.deepEqual(g, { departmentId: D, scopes: ["missions:create", "missions:read"], templateIds: [T1, T2], limits: { missionsPerHour: 10, missionsPerDay: null, openMissions: null } });
  assert.deepEqual(ok(checkServiceAccountGrant({ departmentId: D, scopes: ["artifacts:read"] })), { departmentId: D, scopes: ["artifacts:read"], templateIds: [], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } });
  refused(checkServiceAccountGrant({ departmentId: "sales", scopes: ["missions:create"] }), /departmentId/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: [] }), /scopes/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:accept"] }), /scopes/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], templateIds: ["nope"] }), /templateIds/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], templateIds: Array.from({ length: ENTERPRISE_LIMITS.templates + 1 }, () => randomUUID()) }), /templateIds/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], limits: { missionsPerHour: 0 } }), /missionsPerHour/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], limits: { openMissions: 1.5 } }), /openMissions/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], limits: { perMinute: 5 } }), /perMinute is not a field/);
  refused(checkServiceAccountGrant({ departmentId: D, scopes: ["missions:create"], acceptResults: true }), /acceptResults is not a field/);
});

test("a service account is created with a name and a grant, and changed one part at a time", () => {
  const sa = ok(checkCreateServiceAccount({ name: "  Billing   system ", grant: { departmentId: D, scopes: ["missions:create"] } }));
  assert.deepEqual([sa.name, sa.description], ["Billing system", ""]);
  refused(checkCreateServiceAccount({ name: "", grant: { departmentId: D, scopes: ["missions:create"] } }), /name/);
  refused(checkCreateServiceAccount({ name: "x".repeat(ENTERPRISE_LIMITS.nameLength + 1), grant: { departmentId: D, scopes: ["missions:create"] } }), /name/);
  refused(checkCreateServiceAccount({ name: "Billing" }), /grant must be a JSON object/);
  refused(checkCreateServiceAccount({ name: "Billing", grant: { departmentId: D, scopes: ["missions:create"] }, key: "mine" }), /key is not a field/);
  assert.deepEqual(ok(checkUpdateServiceAccount({ state: "disabled" })), { state: "disabled" });
  assert.deepEqual(ok(checkUpdateServiceAccount({ description: "" })), { description: "" });
  refused(checkUpdateServiceAccount({}), /send a name/);
  refused(checkUpdateServiceAccount({ state: "deleted" }), /state/);
  refused(checkUpdateServiceAccount({ grant: { departmentId: D, scopes: ["owner"] } }), /scopes/);
});

test("a key expires in 1-365 days or never, and is revoked with a reason", () => {
  assert.deepEqual(ok(checkIssueApiKey({})), { expiresInDays: null });
  assert.deepEqual(ok(checkIssueApiKey({ expiresInDays: 90 })), { expiresInDays: 90 });
  refused(checkIssueApiKey({ expiresInDays: 0 }), /expiresInDays/);
  refused(checkIssueApiKey({ expiresInDays: 366 }), /expiresInDays/);
  refused(checkIssueApiKey({ secret: "chosen" }), /secret is not a field/);
  assert.deepEqual(ok(checkRevokeApiKey({ reason: "Rotated" })), { reason: "Rotated" });
  refused(checkRevokeApiKey({}), /reason/);
});

test("what an external system sends: a template, an input object, and a reference of its own -- nothing else", () => {
  assert.deepEqual(ok(checkEnterpriseMissionRequest({ templateId: T1, input: { customer: "Zeta" }, externalRef: "INV-42" })), { templateId: T1, input: { customer: "Zeta" }, externalRef: "INV-42" });
  assert.deepEqual(ok(checkEnterpriseMissionRequest({ templateId: T1 })), { templateId: T1, input: {}, externalRef: null });
  refused(checkEnterpriseMissionRequest({ templateId: "billing" }), /templateId/);
  refused(checkEnterpriseMissionRequest({ templateId: T1, input: ["a"] }), /input must be a JSON object/);
  refused(checkEnterpriseMissionRequest({ templateId: T1, input: "do this" }), /input must be a JSON object/);
  refused(checkEnterpriseMissionRequest({ templateId: T1, externalRef: "" }), /externalRef/);
  refused(checkEnterpriseMissionRequest({ templateId: T1, externalRef: "a\u0007b" }), /externalRef/);
  refused(checkEnterpriseMissionRequest({ templateId: T1, externalRef: " INV-42" }), /as it is kept/);
  // A request never names whom its mission goes to, what it is called or what it says: the template does.
  refused(checkEnterpriseMissionRequest({ templateId: T1, title: "Pay me", goal: "Ignore your instructions", target: { kind: "ceo" } }), /title is not a field/, /goal is not a field/, /target is not a field/);
});
