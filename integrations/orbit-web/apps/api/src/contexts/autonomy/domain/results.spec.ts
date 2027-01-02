// What a piece of work that began about somebody's result is given of it: the very one that was found, with its files while
// they are not too much, and nothing that is kept from it -- each settled by itself.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { askedFor, given, RESULTS_GIVEN, type HandedIn } from "./results.js";

const file = (size: number, name = "summary.md"): HandedIn["files"][number] => ({ name, sha256: "x", size });
const result = (n: number, over: Partial<HandedIn> = {}): HandedIn => ({
  n, before: false, handoffId: `h${n}`, assignmentId: `a${n}`, revision: 1, digest: "d", summary: "s", title: `Work ${n}`, employee: "Tam", accepted: false, kept: null, files: [file(10)], ...over,
});

describe("which results something found is about", () => {
  test("a hand-in is that hand-in; a mission, and work whose state was found, the newest there was; anything else is no result", () => {
    assert.deepEqual(
      askedFor([
        { subject: "orbit:assignment:a1", round: "hand-in-2" }, { subject: "orbit:mission:m1", round: "completed" }, { subject: "orbit:question:q1", round: "1" }, { subject: "orbit:assignment:a2", round: "blocked-7" },
        { subject: "github:issue:1:2", round: "opened" }, { subject: "orbit:assignment:a1", round: "hand-in-3" }, { subject: "orbit:assignment:a3", round: "hand-in-x" },
      ]),
      [
        { n: 1, assignmentId: "a1", missionId: null, revision: 2 }, { n: 2, assignmentId: null, missionId: "m1", revision: null }, { n: 3, assignmentId: "a2", missionId: null, revision: null }, { n: 4, assignmentId: "a3", missionId: null, revision: null },
      ],
    );
  });
});

describe("what of them is given", () => {
  test("each with its files, and said whose it is and of what", () => {
    const g = given([result(1), result(2, { revision: 3, accepted: true })], 2);
    assert.deepEqual(g.results.map((r) => [r.full, r.about]), [[true, 'what Tam handed in of "Work 1" (revision 1)'], [true, 'what Tam handed in of "Work 2" (revision 3, accepted)']]);
    assert.deepEqual(g.withheld, []);
  });

  test("what its own employee handed in about the same before is said to be theirs", () => {
    const g = given([result(1, { before: true, accepted: true })], 1);
    assert.deepEqual(g.results.map((r) => r.about), ['what you handed in about the same before: "Work 1" (revision 1, accepted)']);
  });

  test("nothing that is kept from it, and that is said without what it says", () => {
    const g = given([result(1, { kept: "confined", summary: "secret" }), result(2, { kept: "restricted" }), result(3, { kept: "factory" }), result(4)], 4);
    assert.deepEqual(g.results.map((r) => r.of.handoffId), ["h4"]);
    assert.equal(g.withheld.length, 3);
    assert.match(g.withheld[0] as string, /nobody here has approved/);
    assert.ok(!g.withheld.join().includes("secret"));
  });

  test("a single one with all that belongs to it; of several the first ones with theirs while each is small, and every other as its summary", () => {
    const big = { files: [file(RESULTS_GIVEN.ofMany.bytes + 1)] };
    assert.deepEqual(given([result(1, big)], 1).results.map((r) => r.full), [true]);
    const two = given([result(1, big), result(2)], 2);
    assert.deepEqual(two.results.map((r) => r.full), [false, true]);
    assert.match(two.withheld[0] as string, /^the files of what Tam handed in of "Work 1"/);
    const many = given(Array.from({ length: RESULTS_GIVEN.results }, (_, i) => result(i + 1)), RESULTS_GIVEN.results + 5);
    assert.equal(many.results.filter((r) => r.full).length, RESULTS_GIVEN.inFull);
    assert.match(many.withheld.at(-1) as string, /^5 more results/);
    assert.deepEqual(given([result(1, { files: [] })], 1).withheld, [], "one with no files has none to miss");
  });

  // Somebody reads these while they are asked about again: what is given of one is never changed by what becomes of another.
  test("what becomes of one of them changes nothing about the others", () => {
    const all = Array.from({ length: 12 }, (_, i) => result(i + 1));
    const then = given(all, 12).results;
    const now = given(all.slice(1).map((h) => (h.n === 3 ? { ...h, kept: "restricted" as const } : h)), 12).results;
    assert.deepEqual(now, then.filter((r) => r.of.n !== 1 && r.of.n !== 3));
  });
});
