// A webhook's body is read once, as it arrives: through its digest and a signature by each secret, keeping no more of it
// than the source takes, never past the ceiling, and not slower than the deadline.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { ApiError } from "../../../common/errors.js";
import { readBody, type HookRequest } from "./hook-body.js";

interface Fake extends HookRequest {
  stopped: ("close" | "drop")[];
}

function fakeRequest(chunks: (Buffer | string)[], o: { hangAfter?: boolean; failAfter?: boolean } = {}): Fake {
  const stopped: ("close" | "drop")[] = [];
  let drop: (err: Error) => void = () => undefined;
  const dropped = new Promise<never>((_, reject) => {
    drop = reject;
  });
  dropped.catch(() => undefined);
  async function* body(): AsyncGenerator<Buffer | string> {
    for (const c of chunks) yield c;
    if (o.failAfter === true) throw new Error("aborted");
    if (o.hangAfter === true) await dropped;
  }
  return {
    headers: {},
    contentLength: null,
    body: body(),
    address: "127.0.0.1",
    route: "POST /api/v1/hooks/x",
    stopped,
    stop(how) {
      stopped.push(how);
      if (how === "drop") drop(new Error("socket destroyed"));
    },
  };
}

const codeOf = async (p: Promise<unknown>): Promise<[number, string]> => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof ApiError, String(err));
    return [err.getStatus(), (err.getResponse() as { error: { code: string } }).error.code];
  }
  assert.fail("it was read");
};

test("the body's digest and each secret's signature are of every byte, and the body is kept while it is no larger than the source takes", async () => {
  const parts = ['{"a":', Buffer.from('"é"}')];
  const whole = Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p)));
  const r = await readBody(fakeRequest(parts), { keep: 1024, secrets: ["k1", "k2"], prefix: "17." });
  assert.equal(r.bytes, whole.length);
  assert.equal(r.digest, createHash("sha256").update(whole).digest("hex"));
  assert.deepEqual(r.macs, ["k1", "k2"].map((k) => createHmac("sha256", k).update("17.").update(whole).digest("hex")));
  assert.deepEqual(r.kept, whole);
  const over = await readBody(fakeRequest(parts), { keep: whole.length - 1, secrets: [], prefix: "" });
  assert.deepEqual([over.kept, over.bytes, over.digest, over.macs], [null, whole.length, r.digest, []]);
});

test("a body past the ceiling is refused once it passes it -- reading stops, and the connection closes after the answer", async () => {
  const req = fakeRequest([Buffer.alloc(600), Buffer.alloc(600), Buffer.alloc(600)]);
  assert.deepEqual(await codeOf(readBody(req, { keep: 100, secrets: ["k"], prefix: "", ceiling: 1000 })), [413, "payload_too_large"]);
  assert.deepEqual(req.stopped, ["close"]);
});

test("a body slower than the deadline is dropped; one that breaks off is incomplete", async () => {
  const slow = fakeRequest([Buffer.from("{")], { hangAfter: true });
  assert.deepEqual(await codeOf(readBody(slow, { keep: 100, secrets: [], prefix: "", deadlineMs: 30 })), [408, "hook_timeout"]);
  assert.deepEqual(slow.stopped, ["drop"]);
  const broken = fakeRequest([Buffer.from("{")], { failAfter: true });
  assert.deepEqual(await codeOf(readBody(broken, { keep: 100, secrets: [], prefix: "" })), [400, "body_incomplete"]);
  assert.deepEqual(broken.stopped, []);
});
