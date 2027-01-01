import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { finding } from "../../../testing/autonomy-rows.js";
import { cameOf, type OutsideWrite } from "./came-of.js";
import type { Found } from "./occurrence.js";

const NOW = Date.parse("2027-01-04T02:00:00Z");
const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();
const TAM = { id: "r1", employeeId: "tam", kind: "maintenance" as const };
const REPOSITORY = "00000000-0000-4000-8000-0000000000a1";
const own = { kind: "responsibility", ref: "r1", employeeId: "tam", work: "maintenance", workers: ["tam"] };
const wrote = (over: Partial<OutsideWrite> = {}): OutsideWrite => ({ repositoryId: REPOSITORY, branch: "fix/login", number: 12, thing: null, state: null, at: at(0), missionId: "m1", origin: own, causalDepth: 1, correlationId: "the-issue", ...over });
const pull = (over: Partial<Found> = {}): Found => finding(12, { subject: "github:pull:7:12", workType: "pull_request", round: "aaaa", repositories: [REPOSITORY], facts: { number: 12, branch: "fix/login", fork: false }, ...over });
const run = (over: Partial<Found> = {}): Found => finding(3, { subject: "github:check:7:fix/login:build", workType: "check", round: "aaaa", repositories: [REPOSITORY], facts: { branch: "fix/login", fork: false }, ...over });

describe("what came of an employee's own doing outside", () => {
  test("the pull request its work opened, and whatever ran on its branch, is its own -- one step further from a person, and goes by what that work came of", () => {
    for (const f of [pull(), run()]) {
      const it = cameOf(f, TAM, [wrote()]);
      assert.deepEqual([it.facts.ownWork, it.causalDepth, it.correlationId], [true, 2, "the-issue"], f.subject);
      assert.equal(it.facts.branch, "fix/login", "and everything else is as it was found");
    }
  });

  test("before its number is known its branch says it", () => {
    assert.equal(cameOf(pull(), TAM, [wrote({ number: null })]).facts.ownWork, true);
  });

  test("somebody else's pull request of that number elsewhere, or of that branch in a fork, is not", () => {
    assert.equal(cameOf(pull({ repositories: ["00000000-0000-4000-8000-0000000000b2"] }), TAM, [wrote()]).facts.ownWork, undefined);
    assert.equal(cameOf(run({ facts: { branch: "fix/login", fork: true } }), TAM, [wrote()]).facts.ownWork, undefined);
    assert.equal(cameOf(pull({ facts: { number: 13, branch: "fix/logout", fork: false } }), TAM, [wrote()]).causalDepth, finding(12).causalDepth);
  });

  test("for a colleague it is work like any other -- only further from a person", () => {
    const linh = { id: "r9", employeeId: "linh", kind: "review" as const };
    const it = cameOf(pull(), linh, [wrote()]);
    assert.deepEqual([it.facts.ownWork, it.causalDepth, it.correlationId], [undefined, 2, "the-issue"]);
    const given = cameOf(pull(), linh, [wrote({ origin: { kind: null, ref: null, employeeId: null, work: null, workers: ["tam"] }, causalDepth: 0, correlationId: null })]);
    assert.deepEqual([given.facts.ownWork, given.causalDepth, given.correlationId], [undefined, 1, "mission:m1"], "what a person gave somebody wrote it");
  });

  test("a state it set itself is its own where the thing came to it just then, and what somebody does with it afterwards is theirs", () => {
    const item = (state: string, round: string): Found => finding(5, { subject: "azure:work_item:fabrikam:5", workType: "bug", round, repositories: [], facts: { state } });
    const set = wrote({ repositoryId: null, branch: null, number: null, thing: "azure:work_item:fabrikam:5", state: "Resolved" });
    assert.equal(cameOf(item("Resolved", `resolved-${at(0.1)}`), TAM, [set]).facts.ownWork, true);
    assert.equal(cameOf(item("Resolved", `resolved-${at(60)}`), TAM, [set]).facts.ownWork, undefined, "somebody set it again an hour later");
    assert.equal(cameOf(item("Active", `reopened-${at(0.1)}`), TAM, [set]).facts.ownWork, undefined, "another state");
    assert.equal(cameOf(item("Resolved", "opened"), TAM, [set]).facts.ownWork, undefined);
  });

  test("one of several things is marked as well, and is given no name it does not have", () => {
    const { correlationId: _c, entry: _e, ...item } = pull();
    const it = cameOf(item, TAM, [wrote()]);
    assert.deepEqual([it.facts.ownWork, "correlationId" in it], [true, false]);
  });

  test("whoever had a part in it does not review it, whoever gave them that", () => {
    const given = wrote({ origin: { kind: null, ref: null, employeeId: null, work: null, workers: ["mai", "tam"] }, correlationId: null });
    const reviews = (employeeId: string, kind: "review" | "verify" | "monitor") => cameOf(pull(), { id: "r7", employeeId, kind }, [given]).facts.ownWork;
    assert.deepEqual([reviews("tam", "review"), reviews("tam", "verify"), reviews("linh", "review"), reviews("tam", "monitor")], [true, true, undefined, undefined], "a colleague may, and keeping an eye on it judges nothing");
  });

  test("the last that wrote it is who it came of, and nobody's doing leaves it as it was", () => {
    const linhs = wrote({ origin: { kind: "responsibility", ref: "r9", employeeId: "linh", work: "review", workers: ["linh"] }, correlationId: "another" });
    assert.equal(cameOf(pull(), TAM, [linhs, wrote()]).correlationId, "another");
    const f = pull();
    assert.equal(cameOf(f, TAM, []), f);
  });
});
