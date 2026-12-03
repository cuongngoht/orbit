// AN EVENT SOURCE, AND WHAT ITS EVENTS ARE CALLED (0.8.2): the shapes the owner's routes accept -- closed to any other
// field, bounded, and said back in one canonical form, so settings that say the same are the same revision.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTOMATION_LIMITS, checkCreateEventSource, checkRotateSourceSecret, checkSourceSettings, checkUpdateEventSource, defaultSourceSettings, isSourceEventType, isExternalEventId } from "./automation.js";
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

test("a source is named, of one kind, and its settings are filled with the defaults in one canonical form", () => {
  const s = ok(checkCreateEventSource({ name: "  Billing   events ", kind: "generic_webhook" }));
  assert.deepEqual(s, { name: "Billing events", description: "", kind: "generic_webhook", settings: defaultSourceSettings("generic_webhook") });
  assert.deepEqual(s.settings, { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: [] });
  const internal = ok(checkCreateEventSource({ name: "Our own work", kind: "internal", settings: { eventTypes: ["MissionCompleted", "MissionCompleted"] } }));
  assert.deepEqual(internal.settings.eventTypes, ["MissionCompleted"]);
  assert.deepEqual(ok(checkSourceSettings("github", { maxBodyBytes: 1024, matchesPerEvent: 20 })), { maxBodyBytes: 1024, toleranceSeconds: 300, matchesPerEvent: 20, eventTypes: [] });
});

test("a source refuses what it does not take: another field, another kind, settings out of bounds, an internal fact a webhook cannot carry", () => {
  refused(checkCreateEventSource({ name: "x", kind: "smtp" }), /kind must be one of generic_webhook, github, azure_devops, internal/);
  refused(checkCreateEventSource({ name: "", kind: "github" }), /name must be 1-80/);
  refused(checkCreateEventSource({ name: "x\u0007", kind: "github" }), /name/);
  refused(checkCreateEventSource({ name: "x", kind: "github", secret: "mine" }), /secret is not a field/);
  refused(checkCreateEventSource({ name: "x", kind: "github", settings: { maxBodyBytes: AUTOMATION_LIMITS.maxBodyBytesMax + 1 } }), /maxBodyBytes must be 1024-1048576/);
  refused(checkCreateEventSource({ name: "x", kind: "generic_webhook", settings: { toleranceSeconds: 5 } }), /toleranceSeconds must be 30-900/);
  refused(checkCreateEventSource({ name: "x", kind: "github", settings: { eventTypes: ["push"] } }), /eventTypes is for an internal source/);
  refused(checkCreateEventSource({ name: "x", kind: "internal", settings: { eventTypes: [] } }), /eventTypes must be one or more of MissionCompleted/);
  refused(checkCreateEventSource({ name: "x", kind: "internal", settings: { eventTypes: ["AssignmentAccepted"] } }), /eventTypes/);
  refused(checkCreateEventSource([]), /JSON object/);
});

test("a change names what it changes -- a source's kind is never one of them -- and its settings are held to the kind it is", () => {
  assert.deepEqual(ok(checkUpdateEventSource({ state: "paused" }, "github")), { state: "paused" });
  assert.deepEqual(ok(checkUpdateEventSource({ description: "" }, "github")), { description: "" });
  assert.deepEqual(ok(checkUpdateEventSource({ settings: { toleranceSeconds: 60 } }, "generic_webhook")).settings, { maxBodyBytes: 262_144, toleranceSeconds: 60, matchesPerEvent: 3, eventTypes: [] });
  refused(checkUpdateEventSource({}, "github"), /send a name, a description, a state or settings/);
  refused(checkUpdateEventSource({ kind: "internal" }, "github"), /kind is not a field/);
  refused(checkUpdateEventSource({ state: "deleted" }, "github"), /state must be one of active, paused, retired/);
  refused(checkUpdateEventSource({ settings: { eventTypes: ["MissionCompleted"] } }, "github"), /eventTypes is for an internal source/);
});

test("a new secret keeps the one it replaces for at most a week, and nothing else is asked", () => {
  assert.deepEqual(ok(checkRotateSourceSecret({})), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateSourceSecret(undefined)), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateSourceSecret({ keepPreviousHours: 168 })), { keepPreviousHours: 168 });
  refused(checkRotateSourceSecret({ keepPreviousHours: 169 }), /keepPreviousHours must be 0-168/);
  refused(checkRotateSourceSecret({ keepPreviousHours: 1.5 }), /keepPreviousHours/);
  refused(checkRotateSourceSecret({ secret: "mine" }), /secret is not a field/);
});

test("an event's type and its own id are what senders call them, never a line of text", () => {
  for (const t of ["pull_request", "workitem.created", "git.push", "MissionCompleted", "order:paid/v2", "9"]) assert.equal(isSourceEventType(t), true, t);
  for (const t of ["", ".push", "push event", "a".repeat(101), "push\n", 7]) assert.equal(isSourceEventType(t), false, String(t));
  for (const id of ["72d3162e-cc78-11e3-81ab-4c9367dc0958", "evt_1", "a".repeat(200)]) assert.equal(isExternalEventId(id), true, id);
  for (const id of ["", "a b", "a".repeat(201), "é", "a\tb", null]) assert.equal(isExternalEventId(id), false, String(id));
});
