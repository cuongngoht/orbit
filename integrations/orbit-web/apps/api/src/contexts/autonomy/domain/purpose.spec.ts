import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { RESPONSIBILITY_KINDS, type ResponsibilityDocument, type ResponsibilityKind, type ResponsibilitySource } from "@orbit-web/contracts";
import { document } from "../../../testing/autonomy-rows.js";
import { doesEach, isDoneWithIt, purposeOf, shareTheirWork, type Beside } from "./purpose.js";

const hash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const named = (over: Partial<ResponsibilityDocument>, id = "r1"): string => purposeOf({ id, document: document(over) }, hash);
const handsIn = (...names: string[]): ResponsibilityDocument["work"] => ({ ...document().work, deliverables: names.map((name) => ({ name, required: true })) });

describe("what work is for, in one name", () => {
  test("two who investigate do the same, whoever they are and whatever they call it", () => {
    assert.equal(named({ kind: "investigate", objective: "Find the cause" }), named({ kind: "investigate", objective: "Look into it", work: handsIn("cause.md") }, "r2"));
  });

  test("who investigates, who verifies and who reviews do three things", () => {
    assert.equal(new Set((["investigate", "verify", "review"] as const).map((kind) => named({ kind }))).size, 3);
  });

  test("a kind that says little is told apart by what it is to come to and what it hands in, not by how that is written", () => {
    for (const kind of ["report", "monitor", "custom"] as const) {
      const daily = { kind, objective: "Everybody knows where things stand", work: handsIn("daily.md", "numbers.csv") };
      assert.equal(named(daily), named({ ...daily, objective: "  everybody KNOWS\nwhere things stand ", work: handsIn("Numbers.csv", "daily.md") }, "r2"), kind);
      assert.notEqual(named(daily), named({ ...daily, objective: "Nobody is surprised by a cost" }), kind);
      assert.notEqual(named(daily), named({ ...daily, work: handsIn("weekly.md") }), kind);
    }
  });

  test("where its owner asked for an independent look, nobody else's stands for it", () => {
    assert.notEqual(named({ kind: "investigate", independent: true }), named({ kind: "investigate" }));
    assert.notEqual(named({ kind: "investigate", independent: true }), named({ kind: "investigate", independent: true }, "r2"));
  });

  test("it is never longer than is kept", () => {
    const id = "00000000-0000-4000-8000-000000000000";
    for (const kind of RESPONSIBILITY_KINDS) for (const independent of [true, false]) assert.ok(named({ kind, independent, objective: "x".repeat(500) }, id).length <= 120, kind);
  });
});

test("what a person gave somebody stands for what is done with the thing, and of a pull request for its review -- never for a check, a report or an eye on it", () => {
  const of = (workType: string): ResponsibilityKind[] => RESPONSIBILITY_KINDS.filter((k) => isDoneWithIt(k, workType));
  assert.deepEqual(of("issue").sort(), ["business_analysis", "custom", "customer_support", "investigate", "maintenance", "research"]);
  assert.deepEqual(of("pull_request").sort(), ["business_analysis", "custom", "customer_support", "investigate", "maintenance", "research", "review"]);
});

test("whoever reports, keeps an eye on things or asks after them is given all of it", () => {
  assert.deepEqual(RESPONSIBILITY_KINDS.filter((k) => !doesEach(k)).sort(), ["custom", "follow_up", "monitor", "report"]);
});

describe("whether two look for the same work in the same place", () => {
  const SOURCE = "00000000-0000-4000-8000-0000000000aa";
  const hears = (...repositories: string[]): ResponsibilitySource => ({ kind: "event_source", sourceId: SOURCE, repositories });
  const orbit = (reach: "own" | "team"): ResponsibilitySource => ({ kind: "orbit", reach });
  const one = (over: Partial<ResponsibilityDocument>, employeeId = "david"): Beside => ({ employeeId, document: document({ kind: "investigate", workTypes: [], sources: [hears("a")], ...over }) });
  const share = (a: Beside, b: Beside): boolean => {
    assert.equal(shareTheirWork(a, b), shareTheirWork(b, a), "whoever is asked about whom");
    return shareTheirWork(a, b);
  };

  test("the same repository, wherever it is heard of; or the same place with no repositories", () => {
    assert.equal(share(one({}), one({}, "linh")), true);
    assert.equal(share(one({}), one({ sources: [hears("b")] }, "linh")), false);
    assert.equal(share(one({}), one({ sources: [{ kind: "today", repositories: ["a"] }] }, "linh")), true);
    assert.equal(share(one({ sources: [hears()] }), one({ sources: [hears()] }, "linh")), true, "a mailbox, a hook of one's own");
    assert.equal(share(one({ sources: [hears()] }), one({ sources: [{ ...hears(), sourceId: "00000000-0000-4000-8000-0000000000bb" } as ResponsibilitySource] }, "linh")), false);
  });

  test("the same kinds of work", () => {
    assert.equal(share(one({ workTypes: ["issue"] }), one({ workTypes: ["pull_request"] }, "linh")), false);
    assert.equal(share(one({ workTypes: ["issue"] }), one({ workTypes: [] }, "linh")), true);
  });

  test("of Orbit Web itself: one employee's own work is nobody else's", () => {
    assert.equal(share(one({ sources: [orbit("own")] }), one({ sources: [orbit("own")] }, "linh")), false);
    assert.equal(share(one({ sources: [orbit("own")] }), one({ sources: [orbit("own")] })), true);
    assert.equal(share(one({ sources: [orbit("own")] }), one({ sources: [orbit("team")] }, "linh")), true);
    assert.equal(share(one({ sources: [orbit("team")] }), one({}, "linh")), false);
  });

  test("not where nothing is left to anybody: two reports of the same, each by the hour", () => {
    const hourly = { kind: "report" as const, trigger: { kind: "time" as const, rule: { kind: "daily" as const, at: "09:00" }, timezone: null, missed: "skip" as const, catchUp: 1 } };
    assert.equal(share(one(hourly), one(hourly, "linh")), false);
    assert.equal(share(one({ ...hourly, kind: "investigate" }), one({}, "linh")), true, "but of what it does something with");
  });
});
