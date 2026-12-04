// ORBIT WEB'S OWN WEBHOOK SIGNATURE, ONE FORMAT BOTH WAYS: what a delivery signs is what a generic webhook source of Orbit
// Web reads and checks -- the same text before the body, the same key, the same header -- with a second v1 while a
// replaced secret still signs.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { readHeaders } from "../../automation/infrastructure/signatures.js";
import { signatureHeader, signatureOf, signedPrefix } from "./orbit-signature.js";

test("what a delivery signs, a generic webhook source of Orbit Web reads back: its event, its text and each secret's v1", () => {
  const t = 1_790_000_000;
  const body = Buffer.from(JSON.stringify({ deliveryId: "d-1", type: "MissionCompleted", mission: { title: "Q3 — résumé" } }));
  const said = ["d-1", "MissionCompleted", "2", "mission:m-1"];
  const prefix = signedPrefix(t, said);
  assert.equal(prefix, `${t}\nd-1\nMissionCompleted\n2\nmission:m-1\n`);
  const current = signatureOf("orbdl_new", prefix, body);
  const previous = signatureOf("orbdl_old", prefix, body);
  assert.equal(current, createHmac("sha256", "orbdl_new").update(`${prefix}${body.toString("utf8")}`).digest("hex"));
  assert.equal(signatureOf("orbdl_new", prefix, body.toString("utf8")), current, "a string body is signed as its UTF-8 bytes");
  const read = readHeaders("generic_webhook", {
    "orbit-event-id": "d-1",
    "orbit-event-type": "MissionCompleted",
    "orbit-causal-depth": "2",
    "orbit-correlation-id": "mission:m-1",
    "orbit-signature": signatureHeader(t, [current, previous]),
  });
  assert.equal(read.problem, null);
  assert.deepEqual(read.generic, { t, v1: [current, previous] });
  assert.equal(read.signedPrefix, prefix);
  assert.equal(read.externalEventId, "d-1");
  assert.equal(read.causalDepth, 2);
  // Signed by what it says: the same body under another id, type or depth is another text.
  assert.notEqual(signatureOf("orbdl_new", signedPrefix(t, ["d-2", ...said.slice(1)]), body), current);
  assert.notEqual(signatureOf("orbdl_new", signedPrefix(t, [said[0] ?? "", said[1] ?? "", "1", said[3] ?? ""]), body), current);
});

test("a header that is not sent is an empty line, and one v1 is written as one", () => {
  assert.equal(signedPrefix(7, ["e", "t", null, null]), "7\ne\nt\n\n\n");
  assert.equal(signatureHeader(7, ["ab"]), "t=7,v1=ab");
});
