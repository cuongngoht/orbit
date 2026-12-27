import assert from "node:assert/strict";
import { test } from "node:test";
import { GitRoom } from "./review-jobs.js";

test("git works for two at a time; two more wait for a place, and whoever finds none left comes again without a try being spent", async () => {
  const room = new GitRoom();
  const [done, ends]: [string[], Map<string, () => void>] = [[], new Map()];
  const work = (name: string, fails = false) =>
    room.within(async () => {
      await new Promise<void>((resolve) => ends.set(name, resolve));
      done.push(name);
      if (fails) throw new Error(name);
    });
  const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const [a, b, c, d] = [work("a"), work("b", true), work("c"), work("d")];
  await settled();
  assert.deepEqual([...ends.keys()], ["a", "b"], "the others have not begun");
  const at = Date.now();
  const e = await work("e");
  assert.ok(e !== undefined && Date.parse(e.deferUntil) > at + 1_000, JSON.stringify(e));
  // One that fails leaves its place as one that is done does.
  ends.get("b")?.();
  await assert.rejects(b, /b/);
  await settled();
  assert.deepEqual([...ends.keys()], ["a", "b", "c"]);
  ends.get("a")?.();
  assert.equal(await a, undefined);
  await settled();
  ends.get("c")?.();
  ends.get("d")?.();
  await Promise.all([c, d]);
  assert.deepEqual(done, ["b", "a", "c", "d"]);
  // All places are free again.
  const last = work("f");
  await settled();
  ends.get("f")?.();
  assert.equal(await last, undefined);
});
