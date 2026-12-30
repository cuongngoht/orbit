// WHEN THE SOURCES ARE LOOKED AT AGAIN: a run that ended leaves room for another, and a conversation has rested, while a round
// is looking as well.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TodaySyncRunner } from "./sync-runner.js";

test("asked for while it looks at what is due, it looks once more, at what is due by then", async () => {
  let now = Date.parse("2038-01-04T01:00:00Z");
  const looked: string[] = [];
  let open = (): void => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const nothing = {} as never;
  const wakes = { next: () => Promise.resolve(null) };
  const runs = { allLive: () => Promise.resolve([]) };
  const sources = {
    dueConnections: async (at: string) => {
      looked.push(at);
      await gate;
      return [];
    },
  };
  const runner = new TodaySyncRunner(nothing, nothing, nothing, sources as never, wakes as never, runs as never, nothing, nothing, nothing, nothing, nothing, { now: () => new Date(now) });

  const asked = [runner.tick()];
  while (looked.length === 0) await new Promise((resolve) => setImmediate(resolve));
  now += 16 * 60_000;
  asked.push(runner.tick(), runner.tick());
  open();
  await Promise.all(asked);
  assert.deepEqual(looked, ["2038-01-04T01:00:00.000Z", "2038-01-04T01:16:00.000Z"]);

  await runner.onModuleDestroy();
  await runner.tick();
  assert.equal(looked.length, 2, "a server that stops looks at nothing any more");
});
