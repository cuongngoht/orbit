// A MAILBOX'S TURNS (0.8.2): at most the provider's width of requests of one mailbox at once, the rest in the order they
// asked; one that waits past the deadline is never made and says the mailbox is busy; a request that fails frees its
// turn; two mailboxes never share turns, and nothing is kept of a mailbox nobody is asking.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EmailProviderError } from "./email-provider.port.js";
import { MailboxTurns } from "./mailbox-turns.js";

// A request the test ends when it chooses.
function held(): { request: () => Promise<string>; started: () => boolean; end: (v: string) => void; fail: (e: Error) => void } {
  let started = false;
  let end: (v: string) => void = () => undefined;
  let fail: (e: Error) => void = () => undefined;
  const p = new Promise<string>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return {
    request: () => {
      started = true;
      return p;
    },
    started: () => started,
    end: (v) => end(v),
    fail: (e) => fail(e),
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("at most the provider's width run at once; the rest wait, and go in the order they asked", async () => {
  const turns = new MailboxTurns(5_000);
  const r = [held(), held(), held(), held(), held()];
  const order: string[] = [];
  const answers = r.map((h, i) => turns.turn("microsoft:ada", 3, async () => order.push(`start ${i}`) && h.request()));
  await settle();
  assert.deepEqual(order, ["start 0", "start 1", "start 2"]);
  assert.deepEqual(turns.load("microsoft:ada"), { running: 3, waiting: 2 });
  r[1]?.end("one");
  await settle();
  assert.deepEqual(order, ["start 0", "start 1", "start 2", "start 3"], "the first waiting takes the turn that ended");
  r[0]?.end("zero");
  r[2]?.end("two");
  r[3]?.end("three");
  await settle();
  r[4]?.end("four");
  assert.deepEqual(await Promise.all(answers), ["zero", "one", "two", "three", "four"]);
  assert.deepEqual(turns.load("microsoft:ada"), { running: 0, waiting: 0 }, "nothing is kept of a mailbox nobody asks");
});

test("a request that waits past the deadline is never made, and says the mailbox is busy", async () => {
  const turns = new MailboxTurns(30);
  const first = held();
  const running = turns.turn("google:lin@gmail.example", 1, first.request);
  let made = false;
  const late = turns.turn("google:lin@gmail.example", 1, async () => {
    made = true;
    return "late";
  });
  const err = await late.then(
    () => assert.fail("it was made"),
    (e: unknown) => e,
  );
  assert.ok(err instanceof EmailProviderError);
  assert.equal(err.problem, "throttled");
  assert.equal(err.retryAfterMs, 30);
  assert.equal(made, false);
  assert.deepEqual(turns.load("google:lin@gmail.example"), { running: 1, waiting: 0 });
  first.end("first");
  assert.equal(await running, "first");
  assert.deepEqual(turns.load("google:lin@gmail.example"), { running: 0, waiting: 0 });
});

test("a request that fails frees its turn for the next, and its failure is its caller's", async () => {
  const turns = new MailboxTurns(5_000);
  const failing = held();
  const after = held();
  const a = turns.turn("microsoft:ada", 1, failing.request);
  const b = turns.turn("microsoft:ada", 1, after.request);
  await settle();
  assert.equal(after.started(), false);
  failing.fail(new Error("the provider failed"));
  await assert.rejects(a, /the provider failed/);
  await settle();
  assert.equal(after.started(), true);
  after.end("next");
  assert.equal(await b, "next");
});

test("two mailboxes never share turns, and a call carries its mailbox's access token", async () => {
  const turns = new MailboxTurns(5_000);
  const ada = held();
  const grace = held();
  const one = turns.call("microsoft:ada", 1, "at-ada");
  const two = turns.call("microsoft:grace", 1, "at-grace");
  const a = one.turn(ada.request);
  const g = two.turn(grace.request);
  await settle();
  assert.deepEqual([ada.started(), grace.started(), one.accessToken, two.accessToken], [true, true, "at-ada", "at-grace"]);
  ada.end("a");
  grace.end("g");
  assert.deepEqual(await Promise.all([a, g]), ["a", "g"]);
});
