import assert from "node:assert/strict";
import { test } from "node:test";
import { newest, PLAIN, soonest, troublesOf, type Trouble } from "./troubles.js";

const trouble = (o: Partial<Trouble> & Pick<Trouble, "group">): Trouble => ({ ...PLAIN, name: null, code: "x", why: "Something.", remedy: "wait", place: null, ...o });

test("one cause is one trouble, with everything it stands in the way of", () => {
  const signedOut = (name: string): Trouble => trouble({ group: "connection:1", name, remedy: "sign_in" });
  const [one, ...more] = troublesOf([
    { feature: "sending", troubles: [signedOut("ann@acme.example")] },
    { feature: "teams", troubles: [signedOut("ann@acme.example")] },
    { feature: "rules", troubles: [signedOut("ann@acme.example")] },
  ]);
  assert.deepEqual(more, []);
  assert.deepEqual(one?.features, ["teams", "rules", "sending"], "in the order the features are told in");
  assert.deepEqual([one?.names, one?.more], [["ann@acme.example"], 0]);
});

test("several things that stand still for one reason are named together, the first few of them", () => {
  const of = (name: string, since: string, tries: number, nextAt: string): Trouble => trouble({ group: "source:1:wait:rate_limited", name, since, tries, nextAt });
  const [one] = troublesOf([
    {
      feature: "reading",
      troubles: [of("octo/two", "2026-12-26T06:00:00.000Z", 1, "2026-12-26T09:00:00.000Z"), of("octo/one", "2026-12-26T05:00:00.000Z", 4, "2026-12-26T10:00:00.000Z"), of("octo/ten", "2026-12-26T07:00:00.000Z", 2, "2026-12-26T08:30:00.000Z"), of("octo/six", "2026-12-26T07:00:00.000Z", 2, "2026-12-26T08:45:00.000Z")],
    },
  ]);
  assert.deepEqual([one?.names, one?.more], [["octo/one", "octo/six", "octo/ten"], 1]);
  assert.deepEqual([one?.since, one?.tries, one?.nextAt], ["2026-12-26T05:00:00.000Z", 4, "2026-12-26T08:30:00.000Z"], "since the first of them stood still, and until the first of them goes on");
});

test("what a person can put right comes first, and of that what has stood still the longest", () => {
  const told = troublesOf([
    { feature: "reading", troubles: [trouble({ group: "waits", since: "2026-12-01T00:00:00.000Z" }), trouble({ group: "nobody knows since when", remedy: "access" })] },
    { feature: "rules", troubles: [trouble({ group: "new", remedy: "change", since: "2026-12-26T00:00:00.000Z" })] },
    { feature: null, troubles: [trouble({ group: "old", remedy: "again", since: "2026-12-20T00:00:00.000Z" })] },
  ]);
  assert.deepEqual(told.map((t) => t.key), ["old", "new", "nobody knows since when", "waits"]);
  assert.deepEqual(told[0]?.features, [], "work of the office that no feature has a name for");
});

test("the newest and the soonest of times, of those that are known", () => {
  assert.deepEqual([newest([null, "2026-12-01", "2026-12-03", null]), soonest([null, "2026-12-03", "2026-12-01"])], ["2026-12-03", "2026-12-01"]);
  assert.deepEqual([newest([]), soonest([null])], [null, null]);
});
