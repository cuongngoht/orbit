import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NoPlace, RunPlaces } from "./run-places.js";

const PATIENT = 60_000;
// What of these runs has started, in the order it did, and who was told to wait.
const over = (places: RunPlaces) => {
  const [started, told]: [string[], string[]] = [[], []];
  const asks = async (name: string, patienceMs: number | null = null): Promise<void> => {
    void places.take(patienceMs, (running) => told.push(`${name} behind ${running}`)).then(() => started.push(name), (err: unknown) => started.push(`${name}: ${err instanceof NoPlace ? "none" : String(err)}`));
    await Promise.resolve();
    await Promise.resolve();
  };
  const ends = async (): Promise<void> => {
    places.free();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { started, told, asks, ends };
};

describe("which run starts next", () => {
  test("what somebody waits for has every place, in the order it was asked", async () => {
    const r = over(new RunPlaces(2, 1));
    for (const name of ["a", "b", "c", "d"]) await r.asks(name);
    assert.deepEqual([r.started, r.told], [["a", "b"], ["c behind 2", "d behind 2"]]);
    await r.ends();
    assert.deepEqual(r.started, ["a", "b", "c"]);
  });

  test("what nobody waits to see leaves those kept for others alone", async () => {
    const r = over(new RunPlaces(3, 1));
    for (const name of ["1", "2", "3"]) await r.asks(name, PATIENT);
    assert.deepEqual([r.started, r.told], [["1", "2"], ["3 behind 2"]]);
    await r.asks("chat");
    assert.deepEqual(r.started, ["1", "2", "chat"], "somebody's own starts at once");
    await r.ends();
    assert.deepEqual(r.started, ["1", "2", "chat"], "two run still: the third place is kept");
    await r.ends();
    assert.deepEqual(r.started, ["1", "2", "chat", "3"]);
  });

  test("whoever somebody waits for goes before it, whenever they asked; and while one waits, it takes nothing", async () => {
    const r = over(new RunPlaces(1, 0));
    await r.asks("a");
    await r.asks("1", PATIENT);
    await r.asks("b");
    await r.ends();
    assert.deepEqual(r.started, ["a", "b"]);
    await r.ends();
    assert.deepEqual(r.started, ["a", "b", "1"]);
  });

  test("it waits only so long, and takes nobody's place when it has gone", async () => {
    const r = over(new RunPlaces(1, 0));
    await r.asks("a");
    await r.asks("1", 5);
    await r.asks("2", PATIENT);
    await new Promise((done) => setTimeout(done, 30));
    assert.deepEqual(r.started, ["a", "1: none"]);
    await r.ends();
    assert.deepEqual(r.started, ["a", "1: none", "2"]);
    await r.ends();
    await r.asks("b");
    assert.deepEqual(r.started.at(-1), "b", "and every place was given back once");
  });

  test("where one place is all there is, or all are kept, it may have one that is free", async () => {
    for (const places of [new RunPlaces(1, 1), new RunPlaces(2, 9)]) {
      const r = over(places);
      await r.asks("1", PATIENT);
      await r.asks("2", PATIENT);
      assert.deepEqual(r.started, ["1"]);
    }
  });
});
