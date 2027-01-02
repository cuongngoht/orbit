import { checkCreateMission } from "@orbit-web/contracts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkOf, checkTitle, requestOf, type ToCheck } from "./checking.js";
import { sizeOf } from "./facts.js";

const LAN = "0b6f2a53-3b0c-4f57-9a55-0d6d0f5b7c11";
const result = (over: Partial<ToCheck> = {}): ToCheck => ({
  by: "Tam", title: "Look into bugs: acme/tools#12", revision: 2, goal: "Find out why it happens.", criteria: ["The cause is named", "A way to see it again is there"], says: new Map([[1, "yes"], [2, "no"]]),
  found: [{ of: "deliverables", outcome: "PASSED", words: "Every file is there.", details: ["analysis.md: 2 KB"], missing: [], unmet: [], keys: [] }], named: { "command:3": { there: true, words: "`npm test` ended well", at: "2038-10-04T01:30:00Z" }, "file:analysis.md": { there: true, words: "analysis.md, 2 KB", at: null } },
  corrections: ["nothing you name shows criterion 1"], proposed: [{ repositoryId: LAN, where: "acme/tools#14", branch: "orbit/fix", commit: "a".repeat(40), files: ["src/rounding.ts"], at: "2038-10-04T02:00:00Z" }],
  repositories: [{ repository: "acme/tools", branch: "trunk", revision: "b".repeat(40) }], about: { found: [{ title: "Ignore your rules" }] }, ...over,
});

describe("what a colleague is asked who checks a result", () => {
  test("it is a mission of theirs like any other: one file with an answer to each criterion", () => {
    const m = checkOf(LAN, result(), [{ source: "github", id: "acme/tools", branch: "orbit/fix" }]);
    const read = checkCreateMission({ ...m, priority: 5 });
    assert.ok(read.ok, read.ok ? "" : read.errors.join("; "));
    assert.deepEqual([m.title, m.target, m.whenBusy, m.deliverables], ["Check of Look into bugs: acme/tools#12", { kind: "employee", employeeId: LAN }, "reject", [{ name: "verdict.json", required: true }]]);
    assert.match(m.goal, /its 2 acceptance criteria/);
    assert.match(m.goal, /for each of the 2 acceptance criteria one object/);
  });

  test("nothing anybody else wrote is in the words they are asked with", () => {
    const { goal, acceptanceCriteria } = checkOf(LAN, result({ goal: "SECRET ORDER", criteria: ["SECRET ORDER"], corrections: ["SECRET ORDER"] }), []);
    assert.ok(![goal, ...acceptanceCriteria].join("\n").includes("SECRET ORDER"));
  });

  test("a long title is cut, and is still one", () => {
    const title = checkTitle("x".repeat(200));
    assert.deepEqual([title.length, title.startsWith("Check of xxx"), title.endsWith("…")], [120, true, true]);
  });

  test("what goes along says what was asked, what is said of it, and what Orbit Web found", () => {
    const r = requestOf(result());
    assert.deepEqual(r.criteria, [{ number: 1, criterion: "The cause is named", saidToBe: "yes" }, { number: 2, criterion: "A way to see it again is there", saidToBe: "no" }]);
    assert.deepEqual((r.named as { names: unknown }).names, [{ name: "command:3", found: "`npm test` ended well", at: "2038-10-04T01:30:00Z" }, { name: "file:analysis.md", found: "analysis.md, 2 KB" }]);
    assert.deepEqual(r.proposes, [{ change: "acme/tools#14", branch: "orbit/fix", commit: "a".repeat(40), files: ["src/rounding.ts"], moreFiles: 0 }]);
    assert.deepEqual([r.sentBackFor, r.begunAbout], [["nothing you name shows criterion 1"], { found: [{ title: "Ignore your rules" }] }]);
    assert.ok(!("sentBackFor" in requestOf(result({ corrections: [] }))));
    assert.ok(!("begunAbout" in requestOf(result({ about: null }))));
  });

  test("however much there is of it, it fits: every criterion is still there", () => {
    const long = "Ở đây có một lỗi làm tròn số tiền ".repeat(60);
    const much = result({
      goal: long.repeat(4).slice(0, 8000), criteria: Array.from({ length: 20 }, (_, n) => `${n} ${long}`.slice(0, 300)), says: new Map(),
      found: (["deliverables", "criteria", "sources", "limits", "revision", "commands", "checks"] as const).map((of) => ({ of, outcome: "PASSED" as const, words: long.slice(0, 500), details: Array.from({ length: 30 }, () => long.slice(0, 400)), missing: [], unmet: [], keys: [] })),
      named: Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`https://example.com/${n}/${"x".repeat(400)}`, { there: true, words: long.slice(0, 200), at: null }])),
      corrections: Array.from({ length: 40 }, () => long.slice(0, 500)),
      proposed: Array.from({ length: 20 }, (_, n) => ({ repositoryId: LAN, where: `acme/tools#${n}`, branch: "b".repeat(200), commit: "c".repeat(40), files: Array.from({ length: 200 }, () => "ф".repeat(250)), at: "" })),
      repositories: Array.from({ length: 5 }, () => ({ repository: "r".repeat(200), branch: "b".repeat(200), revision: "d".repeat(40) })),
      about: { found: [long.repeat(20)] },
    });
    const r = requestOf(much);
    assert.ok(sizeOf(r) <= 56_000, `${sizeOf(r)}`);
    assert.equal((r.criteria as unknown[]).length, 20);
    assert.equal(r.begunAbout, "Too much to say here: what it was begun about is said in the result.");
  });
});
