// The fake sandbox provider publishes a work tree as production does (allocator.ts, node-scripts.ts syncScript): the desk
// MIRRORS the tree -- what left the tree leaves the desk, the protocol's own .orbit never reaches it -- only a tree made
// from the desk as it is now is published, the desk's quota is held as the staging does, the answer names the desk by a
// digest of what it holds, and a retry gets its answer again -- a refusal to the claim it was given to, a newer claim tried
// afresh; a frozen desk takes nothing; a publish cut short while it wrote the desk is finished when asked again. A fake
// that published additively would let a test pass that production fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cutShort, frozenDesk } from "../contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { FakeSandboxProvider } from "./fake-sandbox.js";

const ids = { orbitId: "00000000-0000-4000-8000-000000000001", employeeId: "00000000-0000-4000-8000-000000000002", sandboxId: "00000000-0000-4000-8000-000000000003" };
const KiB = 1024;

test("the fake publishes as production does: a mirror of a tree made from the desk as it is, within its quota, named by its digest", async () => {
  const p = new FakeSandboxProvider();
  await p.provisionEmployee(ids, { deskMiB: 1, cacheMiB: 0 });
  const desk = p.desks.get(ids.sandboxId) as { version: number; files: Map<string, Buffer> };
  desk.files.set("work/old.md", Buffer.from("old\n"));
  desk.files.set("toolbox/skills/a/SKILL.md", Buffer.from("# a\n"));

  // Two trees made from version 0.
  await p.prepareWorkspace(ids, "asg-1", 64);
  await p.prepareWorkspace(ids, "asg-2", 64);
  const one = p.workspaces.get("asg-1") as Map<string, Buffer>;
  one.delete("/work/old.md");
  one.set("/work/new.md", Buffer.from("new\n"));
  one.set("/work/.orbit/handoff.json", Buffer.from("{}"));
  one.set("/output/report.md", Buffer.from("report\n"));
  const first = await p.publishWorkspace(ids, "asg-1", 0, 1);
  assert.deepEqual([first.published, first.deskVersion, first.refusal, first.changed], [true, 1, null, ["work/new.md", "work/old.md"]]);
  assert.match(String(first.digest), /^[0-9a-f]{64}$/);
  assert.deepEqual([...desk.files.keys()].sort(), ["toolbox/skills/a/SKILL.md", "work/new.md"], "what left the tree left the desk; .orbit and /output never reach it");
  assert.deepEqual(await p.publishWorkspace(ids, "asg-1", 0, 1), first, "a retry gets its answer again");

  // The other tree was made from version 0: published now, it would put back what the first one removed.
  const two = await p.publishWorkspace(ids, "asg-2", 1, 1);
  assert.deepEqual([two.published, two.deskVersion, two.refusal, two.digest], [false, 1, "moved", null]);
  assert.match(String(two.reason), /version 0/);
  assert.equal((await p.publishWorkspace(ids, "asg-2", 0, 2)).refusal, "moved", "nor at the version it was made from");
  assert.equal((await p.publishWorkspace(ids, "asg-9", 1, 1)).refusal, "no_workspace");

  // Within the quota as the staging holds it: what the desk holds now and every changed file's bytes, together.
  await p.prepareWorkspace(ids, "asg-3", 64);
  (p.workspaces.get("asg-3") as Map<string, Buffer>).set("/work/big.bin", Buffer.alloc(1100 * KiB));
  const full = await p.publishWorkspace(ids, "asg-3", 1, 1);
  assert.deepEqual([full.published, full.deskVersion, full.refusal, full.digest], [false, 1, "quota", null]);
  assert.equal(desk.files.has("work/big.bin"), false, "the desk is left as it was");
  (p.quotas.get(ids.sandboxId) as { deskMiB: number }).deskMiB = 2;
  assert.deepEqual(await p.publishWorkspace(ids, "asg-3", 1, 1), full, "a claim asked again gets the answer it had, though the desk has room now");
  const room = await p.publishWorkspace(ids, "asg-3", 1, 2);
  assert.deepEqual([room.published, room.deskVersion], [true, 2], "a newer claim is tried afresh");
  assert.deepEqual(await p.publishWorkspace(ids, "asg-3", 1, 1), room, "an older claim's straggling ask: the tree's answer, never a second publish");

  // The digest is of what the desk holds: the same content again is the same digest, other content another.
  await p.prepareWorkspace(ids, "asg-4", 64);
  const same = await p.publishWorkspace(ids, "asg-4", 2, 1);
  assert.deepEqual([same.published, same.deskVersion, same.digest, same.changedTotal], [true, 3, room.digest, 0]);
  assert.notEqual(room.digest, first.digest);
});

test("the fake ends every claim as production does: a copy that failed is refused and kept, one cut short is finished, a frozen desk takes nothing", async () => {
  const p = new FakeSandboxProvider();
  await p.provisionEmployee(ids, { deskMiB: 1, cacheMiB: 0 });
  const desk = p.desks.get(ids.sandboxId) as { version: number; files: Map<string, Buffer> };

  // A publish that failed before it wrote the desk: refused (failed) and given again to its claim; a newer one publishes.
  await p.prepareWorkspace(ids, "asg-1", 64);
  (p.workspaces.get("asg-1") as Map<string, Buffer>).set("/work/a.md", Buffer.from("a\n"));
  p.copyFails = 1;
  const failed = await p.publishWorkspace(ids, "asg-1", 0, 1);
  assert.deepEqual([failed.published, failed.deskVersion, failed.refusal], [false, 0, "failed"]);
  assert.match(String(failed.reason), /failed before it wrote the desk \(EIO\)/);
  assert.equal(desk.files.has("work/a.md"), false);
  assert.deepEqual(await p.publishWorkspace(ids, "asg-1", 0, 1), failed);
  assert.deepEqual([(await p.publishWorkspace(ids, "asg-1", 0, 2)).published, desk.version], [true, 1]);

  // Cut short while it wrote the desk: no answer, part of the tree on the desk at the same version; asked again, it is
  // finished, and answered as it began.
  await p.prepareWorkspace(ids, "asg-2", 64);
  for (const f of ["b", "b2"]) (p.workspaces.get("asg-2") as Map<string, Buffer>).set(`/work/${f}.md`, Buffer.from(`${f}\n`));
  p.interrupted = 1;
  await assert.rejects(p.publishWorkspace(ids, "asg-2", 1, 1), /cut short/);
  assert.deepEqual([desk.version, desk.files.has("work/b.md"), desk.files.has("work/b2.md"), p.markers.get(ids.sandboxId)], [1, true, false, { assignment: "asg-2", phase: "writing", changed: ["work/b.md", "work/b2.md"], changedTotal: 2 }]);
  const finished = await p.publishWorkspace(ids, "asg-2", 1, 1);
  assert.deepEqual([finished.published, finished.deskVersion, finished.changed, finished.changedTotal, desk.files.has("work/b2.md"), p.markers.has(ids.sandboxId)], [true, 2, ["work/b.md", "work/b2.md"], 2, true, false]);

  // A frozen desk (its employee archived): nothing is published, never stored -- and a tree whose publish was cut short
  // is said to be part-way on it.
  await p.prepareWorkspace(ids, "asg-3", 64);
  (p.workspaces.get("asg-3") as Map<string, Buffer>).set("/work/c.md", Buffer.from("c\n"));
  p.interrupted = 1;
  await assert.rejects(p.publishWorkspace(ids, "asg-3", 2, 1), /cut short/);
  await p.prepareWorkspace(ids, "asg-4", 64);
  await p.archiveEmployee(ids);
  const frozen = await p.publishWorkspace(ids, "asg-3", 2, 1);
  assert.deepEqual([frozen.published, frozen.deskVersion, frozen.refusal, frozen.reason], [false, 2, "failed", frozenDesk("writing")]);
  assert.match(String((await p.publishWorkspace(ids, "asg-4", 2, 1)).reason), /nothing of this tree was published/);
  assert.equal(p.answers.has("asg-4"), false);
  assert.equal((await p.publishWorkspace(ids, "asg-2", 1, 9)).published, true, "the tree that made the desk's version keeps its answer");
});

test("the fake, as production: a publish cut short that the desk has no room to finish gives no answer, saying so each time it is asked, and is finished once there is room", async () => {
  const p = new FakeSandboxProvider();
  await p.provisionEmployee(ids, { deskMiB: 1, cacheMiB: 0 });
  const desk = p.desks.get(ids.sandboxId) as { version: number; files: Map<string, Buffer> };
  await p.prepareWorkspace(ids, "asg-1", 64);
  for (const n of [1, 2]) (p.workspaces.get("asg-1") as Map<string, Buffer>).set(`/work/big-${n}.bin`, Buffer.alloc(300 * 1024, n));
  p.interrupted = 1;
  await assert.rejects(p.publishWorkspace(ids, "asg-1", 0, 1), /cut short/);
  assert.deepEqual([desk.files.has("work/big-1.bin"), desk.files.has("work/big-2.bin")], [true, false], "part of it on the desk");
  const quotas = p.quotas.get(ids.sandboxId) as { deskMiB: number };
  quotas.deskMiB = 0;
  for (const claim of [1, 2]) await assert.rejects(p.publishWorkspace(ids, "asg-1", 0, claim), (e: unknown) => e instanceof Error && e.message === cutShort({ cause: "quota", detail: "EDQUOT" }));
  assert.equal(p.answers.has("asg-1"), false, "never a refusal: one would let it go half on the desk");
  quotas.deskMiB = 1;
  const done = await p.publishWorkspace(ids, "asg-1", 0, 3);
  assert.deepEqual([done.published, done.deskVersion, done.changed, desk.files.has("work/big-2.bin"), p.markers.has(ids.sandboxId)], [true, 1, ["work/big-1.bin", "work/big-2.bin"], true, false]);
});
