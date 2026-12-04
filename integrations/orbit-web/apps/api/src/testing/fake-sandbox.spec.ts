// The fake sandbox provider publishes a work tree as production does (allocator.ts, node-scripts.ts syncScript): the desk
// MIRRORS the tree -- what left the tree leaves the desk, the protocol's own .orbit never reaches it -- only a tree made
// from the desk as it is now is published, the desk's quota is held as the staging does, the answer names the desk by a
// digest of what it holds, and a retry gets its answer again. A fake that published additively would let a test pass
// that production fails.
import assert from "node:assert/strict";
import { test } from "node:test";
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
  const first = await p.publishWorkspace(ids, "asg-1", 0);
  assert.deepEqual([first.published, first.deskVersion, first.refusal, first.changed], [true, 1, null, ["work/new.md", "work/old.md"]]);
  assert.match(String(first.digest), /^[0-9a-f]{64}$/);
  assert.deepEqual([...desk.files.keys()].sort(), ["toolbox/skills/a/SKILL.md", "work/new.md"], "what left the tree left the desk; .orbit and /output never reach it");
  assert.deepEqual(await p.publishWorkspace(ids, "asg-1", 0), first, "a retry gets its answer again");

  // The other tree was made from version 0: published now, it would put back what the first one removed.
  const two = await p.publishWorkspace(ids, "asg-2", 1);
  assert.deepEqual([two.published, two.deskVersion, two.refusal, two.digest], [false, 1, "moved", null]);
  assert.match(String(two.reason), /version 0/);
  assert.equal((await p.publishWorkspace(ids, "asg-2", 0)).refusal, "moved", "nor at the version it was made from");
  assert.equal((await p.publishWorkspace(ids, "asg-9", 1)).refusal, "no_workspace");

  // Within the quota as the staging holds it: what the desk holds now and every changed file's bytes, together.
  await p.prepareWorkspace(ids, "asg-3", 64);
  (p.workspaces.get("asg-3") as Map<string, Buffer>).set("/work/big.bin", Buffer.alloc(1100 * KiB));
  const full = await p.publishWorkspace(ids, "asg-3", 1);
  assert.deepEqual([full.published, full.deskVersion, full.refusal, full.digest], [false, 1, "quota", null]);
  assert.equal(desk.files.has("work/big.bin"), false, "the desk is left as it was");
  (p.quotas.get(ids.sandboxId) as { deskMiB: number }).deskMiB = 2;
  const room = await p.publishWorkspace(ids, "asg-3", 1);
  assert.deepEqual([room.published, room.deskVersion], [true, 2]);

  // The digest is of what the desk holds: the same content again is the same digest, other content another.
  await p.prepareWorkspace(ids, "asg-4", 64);
  const same = await p.publishWorkspace(ids, "asg-4", 2);
  assert.deepEqual([same.published, same.deskVersion, same.digest, same.changedTotal], [true, 3, room.digest, 0]);
  assert.notEqual(room.digest, first.digest);
});
