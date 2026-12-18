// What a webhook's headers say it is, for each kind of source -- read strictly, and never telling whether a secret was
// right (that is told only once the body was read).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { azureEventOf, basicPassword, parseGitHubSignature, parseOrbitSignature, readHeaders, sameHex, sameSecret, withinTolerance } from "./signatures.js";

const hex = (key: string, text: string): string => createHmac("sha256", key).update(text).digest("hex");
const A = "a".repeat(64);
const B = "b".repeat(64);

test("Orbit-Signature: one time and one to four v1 signatures, each 64 hex digits", () => {
  assert.deepEqual(parseOrbitSignature(`t=1700000000,v1=${A}`), { t: 1_700_000_000, v1: [A] });
  assert.deepEqual(parseOrbitSignature(` t=1700000000 , v1=${A.toUpperCase()}, v1=${B}`), { t: 1_700_000_000, v1: [A, B] });
  // An unknown scheme beside v1 is passed over (a sender may sign with more than one).
  assert.deepEqual(parseOrbitSignature(`t=1,v0=zz,v1=${A}`), { t: 1, v1: [A] });
  for (const bad of [null, "", `v1=${A}`, "t=1", `t=x,v1=${A}`, `t=1,v1=${A.slice(1)}`, `t=1,v1=${A}=`, `t=1,t=2,v1=${A}`, `t=1,${Array.from({ length: 5 }, () => `v1=${A}`).join(",")}`, `t=1,v1=${"g".repeat(64)}`, `t=1,v1=${A},${"x".repeat(1000)}`]) {
    assert.equal(parseOrbitSignature(bad), null, String(bad));
  }
});

test("X-Hub-Signature-256: sha256= and 64 hex digits", () => {
  assert.equal(parseGitHubSignature(`sha256=${A}`), A);
  assert.equal(parseGitHubSignature(`sha256=${B.toUpperCase()}`), B);
  for (const bad of [null, A, `sha1=${A}`, `sha256=${A.slice(2)}`, `SHA256=${A}`]) assert.equal(parseGitHubSignature(bad), null, String(bad));
});

test("basic authentication: the password after the first colon, whatever the user; anything else is none", () => {
  const basic = (s: string): string => `Basic ${Buffer.from(s).toString("base64")}`;
  assert.equal(basicPassword(basic("orbit:orbwh_secret")), "orbwh_secret");
  assert.equal(basicPassword(basic(":with:colons")), "with:colons");
  assert.equal(basicPassword(`basic\t${Buffer.from("u:p").toString("base64")}`), "p");
  for (const bad of [null, "Bearer abc", basic("no-colon"), "Basic !!!!", "Basic", `Basic ${"A".repeat(2004)}`]) assert.equal(basicPassword(bad), null, String(bad));
});

test("secrets and signatures are compared whole, whatever their lengths", () => {
  assert.equal(sameSecret("orbwh_x", "orbwh_x"), true);
  assert.equal(sameSecret("orbwh_x", "orbwh_y"), false);
  assert.equal(sameSecret("", "orbwh_x"), false);
  assert.equal(sameHex(A, A), true);
  assert.equal(sameHex(A, B), false);
  assert.equal(sameHex(A, A.slice(2)), false);
});

test("a generic webhook names its event, its time and signature, and how deep a chain of automation it comes from", () => {
  const secret = "orbwh_test";
  const t = 1_700_000_000;
  const headers = { "orbit-signature": `t=${t},v1=${hex(secret, `${t}.{}`)}`, "orbit-event-id": "evt_1", "orbit-event-type": "invoice.paid", "orbit-causal-depth": "2", "orbit-correlation-id": "c-1" };
  const r = readHeaders("generic_webhook", headers);
  assert.deepEqual([r.problem, r.externalEventId, r.eventType, r.causalDepth, r.correlationId, r.generic?.t], [null, "evt_1", "invoice.paid", 2, "c-1", t]);
  assert.equal(readHeaders("generic_webhook", { ...headers, "orbit-causal-depth": undefined }).causalDepth, 0);
  const problems: Record<string, string | undefined>[] = [
    { "orbit-signature": undefined },
    { "orbit-signature": "t=1" },
    { "orbit-event-id": undefined },
    { "orbit-event-id": "has space" },
    { "orbit-event-id": "x".repeat(201) },
    { "orbit-event-type": undefined },
    { "orbit-event-type": ".starts-with-a-dot" },
    { "orbit-causal-depth": "-1" },
    { "orbit-causal-depth": "101" },
    { "orbit-causal-depth": "two" },
    { "orbit-correlation-id": "a b" },
  ];
  for (const change of problems) {
    const bad = readHeaders("generic_webhook", { ...headers, ...change });
    assert.ok(bad.problem !== null, JSON.stringify(change));
  }
  // A header sent twice is not one value.
  assert.ok(readHeaders("generic_webhook", { ...headers, "orbit-event-id": ["evt_1", "evt_2"] }).problem !== null);
});

test("a generic webhook signs what its headers say the event is -- its id, its type, its depth, its correlation, each as sent -- before its body", () => {
  const t = 1_700_000_000;
  const said = { "orbit-signature": `t=${t},v1=${A}`, "orbit-event-id": "evt_1", "orbit-event-type": "invoice.paid" };
  assert.equal(readHeaders("generic_webhook", { ...said, "orbit-causal-depth": "02", "orbit-correlation-id": "c-1" }).signedPrefix, `${t}\nevt_1\ninvoice.paid\n02\nc-1\n`);
  // What is not sent is signed as nothing: leaving the depth out is not the same request as saying 0.
  assert.equal(readHeaders("generic_webhook", said).signedPrefix, `${t}\nevt_1\ninvoice.paid\n\n\n`);
  assert.equal(readHeaders("generic_webhook", { ...said, "orbit-causal-depth": "0" }).signedPrefix, `${t}\nevt_1\ninvoice.paid\n0\n\n`);
  // GitHub signs its body alone; an Azure DevOps hook signs nothing.
  assert.equal(readHeaders("github", { "x-hub-signature-256": `sha256=${A}`, "x-github-delivery": "d-1", "x-github-event": "issues" }).signedPrefix, "");
  assert.equal(readHeaders("azure_devops", { authorization: `Basic ${Buffer.from("x:orbwh_s").toString("base64")}` }).signedPrefix, "");
});

test("GitHub names its delivery and event in headers; Azure DevOps its event in the body, behind basic authentication", () => {
  const gh = readHeaders("github", { "x-hub-signature-256": `sha256=${A}`, "x-github-delivery": "72d3162e-cc78-11e3-81ab-4c9367dc0958", "x-github-event": "issues" });
  assert.deepEqual([gh.problem, gh.github, gh.externalEventId, gh.eventType, gh.causalDepth], [null, A, "72d3162e-cc78-11e3-81ab-4c9367dc0958", "issues", 0]);
  assert.ok(readHeaders("github", { "x-github-delivery": "d", "x-github-event": "issues" }).problem?.includes("secret"));
  assert.ok(readHeaders("github", { "x-hub-signature-256": `sha256=${A}`, "x-github-event": "issues" }).problem !== null);
  const azure = readHeaders("azure_devops", { authorization: `Basic ${Buffer.from("x:orbwh_s").toString("base64")}` });
  assert.deepEqual([azure.problem, azure.password, azure.externalEventId], [null, "orbwh_s", null]);
  assert.ok(readHeaders("azure_devops", {}).problem !== null);
  assert.ok(readHeaders("internal", {}).problem !== null);
});

test("a signature's time is within the source's tolerance either way", () => {
  const now = 1_700_000_000_000;
  assert.equal(withinTolerance(1_700_000_000 - 300, now, 300), true);
  assert.equal(withinTolerance(1_700_000_000 + 300, now, 300), true);
  assert.equal(withinTolerance(1_700_000_000 - 301, now, 300), false);
  assert.equal(withinTolerance(1_700_000_000 + 301, now, 300), false);
});

test("an Azure DevOps event names itself in its body", () => {
  assert.deepEqual(azureEventOf({ id: "03c164c2-8912-4d5e-8009-3707d5f83734", eventType: "git.push", createdDate: "2026-12-01T10:00:00.123Z" }), { externalEventId: "03c164c2-8912-4d5e-8009-3707d5f83734", eventType: "git.push", occurredAt: "2026-12-01T10:00:00.123Z" });
  assert.equal(azureEventOf({ id: "x", eventType: "git.push", createdDate: "not a date" })?.occurredAt, null);
  // Its time is an ISO 8601 instant of the years 1970-9999 (what the database keeps), read to the millisecond; anything
  // else is no time at all.
  const at = (createdDate: unknown): string | null | undefined => azureEventOf({ id: "x", eventType: "git.push", createdDate })?.occurredAt;
  assert.equal(at("2026-12-01T10:00:00.1234567Z"), "2026-12-01T10:00:00.123Z");
  assert.equal(at("2026-12-01T12:00:00+02:00"), "2026-12-01T10:00:00.000Z");
  for (const bad of ["Jan 1 2026", "2026-12-01", "-000001-01-01T00:00:00Z", "+275760-09-13T00:00:00.000Z", "1969-12-31T23:59:59Z", "2026-13-01T00:00:00Z", "2026-12-01T10:00:00", 1_700_000_000, null]) {
    assert.equal(at(bad), null, String(bad));
  }
  for (const bad of [null, [], "x", { eventType: "git.push" }, { id: "x" }, { id: "has space", eventType: "git.push" }]) assert.equal(azureEventOf(bad), null, JSON.stringify(bad));
});
