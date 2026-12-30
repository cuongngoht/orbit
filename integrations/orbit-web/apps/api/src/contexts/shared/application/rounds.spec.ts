import assert from "node:assert/strict";
import { test } from "node:test";
import { Rounds } from "./rounds.js";

// A keeper whose rounds go on until a test lets each end.
function keeper(): { rounds: Rounds; begun: () => number; ends: () => Promise<void> } {
  const open: (() => void)[] = [];
  let begun = 0;
  const rounds = new Rounds(() => {
    begun += 1;
    return new Promise((resolve) => open.push(resolve));
  });
  const ends = async (): Promise<void> => {
    open.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { rounds, begun: () => begun, ends };
}

test("asked during a round, one more follows it, however often it was asked; asked after it, a new one begins", async () => {
  const { rounds, begun, ends } = keeper();
  const over: string[] = [];
  const asks = (name: string): void => void rounds.ask().then(() => over.push(name));
  asks("first");
  asks("second");
  asks("third");
  assert.equal(begun(), 1, "one at a time");
  await ends();
  assert.deepEqual([begun(), over], [2, ["first"]], "the others wait for one that began after they asked");
  asks("fourth");
  await ends();
  assert.deepEqual([begun(), over], [3, ["first", "second", "third"]]);
  await ends();
  assert.deepEqual([begun(), over], [3, ["first", "second", "third", "fourth"]]);
  asks("fifth");
  assert.equal(begun(), 4);
});

test("once it is to end, the round under way is waited for and none begins, not even one that was asked for", async () => {
  const { rounds, begun, ends } = keeper();
  void rounds.ask();
  const asked = rounds.ask();
  let ended = false;
  const end = rounds.end().then(() => (ended = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ended, false);
  await ends();
  await Promise.all([end, asked, rounds.ask()]);
  assert.equal(begun(), 1);
});
