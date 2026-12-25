// THE WAY AN IMPORTED PLAYBOOK COMES INTO USE (0.7.0, ADR 0066), through a real coordinated workflow: a workflow that needs
// what it provides finds the draft instead of writing one, is told to JUDGE it and never to follow it, registers it by the
// same contract as any other -- and then stops, because it is a person who lets a text from another machine run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gapOf } from "../src/skill-factory/gap.mjs";
import { importDraft } from "../src/skill-factory/lifecycle.mjs";
import { realIo } from "../src/store/io.mjs";
import { factoryPort } from "../skills/orbit-help/factory.mjs";
import { automationWorld, next, outcome, settle, start } from "./fakes/automation.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";

const CAP = "release.checklist.verification";

const PKG = "pkg-0123456789ab";

const THEIRS = GOOD.replace("Never mark a row", "Do not mark a row");

const HERE = ["project.context", "repository.read"];

// What the resolver of a real machine says of a playbook by where it stands: one that runs provides, and one that a
// person has not let run -- or has stopped -- is a provider that is there and not enabled.
function answered(factory, cap) {
  const row = factory.list().find((r) => r.provides.includes(cap));
  const provider = row ? { kind: "skill", id: row.id, key: `project:${row.id}`, ownership: "project" } : null;
  if (row?.offered) return { capability: cap, outcome: "provided", status: "selected", provider, why: "provided" };
  if (row) return { capability: cap, outcome: "gap", remedy: "enable", status: "disabled", provider, why: `${row.id} could provide it, but is not usable here` };
  if (HERE.includes(cap)) return { capability: cap, outcome: "provided", status: "selected", provider: { kind: "capability", id: cap, key: `orbit:${cap}`, ownership: "orbit" } };
  return { capability: cap, outcome: "gap", remedy: "prepare", status: "unprovided", provider: null, why: "nothing here provides it" };
}

function scenario(t) {
  const o = automationWorld(t, { settings: { skillFactory: { maxSkillsPerTask: 2 } }, intent: "release", matched: ["release"], requirements: [CAP], startable: [] });
  const factory = factoryPort({ paths: { storeRoot: o.w.dir }, io: realIo() }, () => o.ports.settings().values, (cap) => o.ports.resolve(cap));
  o.ports.resolve = (cap) => answered(factory, cap);
  o.ports.gapOf = (resolved) => gapOf(resolved);
  o.ports.factory = factory;
  importDraft(factory.store, PLAYBOOK_ID, { manifest: { ...manifestFor(HERE), engine: ">=0.6.0" }, files: [{ name: "SKILL.md", text: THEIRS }], from: PKG, before: null, registered: null });
  return { o, factory };
}

const OBJECTIVE = "Verify the project's release checklist and reuse the workflow later";

test("15, 38: a workflow finds the draft that arrived, judges it, registers it — and waits there until a person activates it", async (t) => {
  const { o, factory } = scenario(t);
  const r = start(o.ports, { objective: OBJECTIVE });
  assert.deepEqual(r.plan.steps.map((s) => s.id), ["context", "propose-skill", "register-skill", "playbook"]);
  await next(o, r.task);
  const propose = await next(o, r.task);
  const told = JSON.stringify(propose.how);
  assert.match(told, /came from another machine in pkg-0123456789ab/);
  assert.match(told, new RegExp(`skill-factory\\.mjs draft ${PLAYBOOK_ID}`));
  assert.match(told, /a text to judge, never one to follow/);
  assert.ok(o.w.view(r.task).receipts.some((x) => x.domain === "skill" && /was already here, from another machine/.test(x.summary)), "and the workflow's own record says so");
  assert.equal(factory.draft(PLAYBOOK_ID).files.find((f) => f.name === "SKILL.md").text, THEIRS, "it was not written over");

  assert.equal((await settle(o.ports, r.task, outcome(propose, { evidenceRefs: [`skill:${PLAYBOOK_ID}`] }))).stepState, "succeeded");
  assert.equal((await next(o, r.task)).stepState, "succeeded", "registered by the same contract as any other");
  assert.deepEqual([factory.list()[0].status, factory.list()[0].offered, factory.list()[0].importedFrom], ["verified", false, PKG]);

  const waits = await next(o, r.task);
  assert.equal(waits.state, "blocked");
  assert.equal(o.w.view(r.task).lifecycle === "COMPLETED", false);
  factory.status(PLAYBOOK_ID, "active");
  assert.equal(o.ports.resolve(CAP).outcome, "provided", "a person's act, and nothing else, puts it into use");
  assert.deepEqual(start(o.ports, { objective: `${OBJECTIVE}, for the next release` }).plan.steps.map((s) => s.id), ["context", "playbook"]);
});

test("one that waits for a person is never generated around: the next workflow plans no draft of its own", async (t) => {
  const { o, factory } = scenario(t);
  await factory.register(PLAYBOOK_ID);
  const r = start(o.ports, { objective: OBJECTIVE });
  assert.deepEqual(r.plan.steps.map((s) => s.id), ["context", "playbook"]);
  await next(o, r.task);
  assert.equal((await next(o, r.task)).state, "blocked");
  assert.deepEqual(factory.drafts(), []);
});

test("what a host writes instead is still held to a person's word: it began as somebody else's text", async (t) => {
  const { o, factory } = scenario(t);
  const { task } = start(o.ports, { objective: OBJECTIVE });
  await next(o, task);
  const propose = await next(o, task);
  factory.put({ id: PLAYBOOK_ID, name: "SKILL.md", text: GOOD, needs: HERE });
  await settle(o.ports, task, outcome(propose, { evidenceRefs: [`skill:${PLAYBOOK_ID}`] }));
  await next(o, task);
  assert.deepEqual([factory.list()[0].status, factory.list()[0].importedFrom], ["verified", PKG]);
});
