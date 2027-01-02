// What a result comes to and what follows: what has to be shown, by whom it is looked at, how long anything is waited for, what ran
// on the change it proposes, what a colleague says -- and that it goes back a bounded number of times, never for the same thing
// twice, and never for what nobody can mend.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import {
  answered, asItWas, colleagueSays, comesTo, follows, isOverdue, itsOwnersFirst, kept, nextAsked, ranWell, reviewerOf, shownAs, showsOf, then, timesBack, toItsOwner, toMend, toWhoeverDidIt, unheard, wrongIn,
  type Asked, type Finding, type HowLong, type Ran, type RanOn, type WhatIsKnown,
} from "./verification.js";

const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const by = (verification: ResponsibilityDocument["verification"]): Pick<ResponsibilityDocument, "verification"> => ({ verification });
const finding = (over: Partial<Finding> = {}): Finding => ({ of: "criteria", outcome: "PASSED", words: "Every criterion is met.", details: [], missing: [], unmet: [], keys: [], ...over });
const unmet = (...keys: string[]): Finding => finding({ outcome: "FAILED", words: "A criterion is not met.", unmet: keys.map((k) => `${k} is not met`), keys });
const known = (over: Partial<WhatIsKnown> = {}): WhatIsKnown => ({ answers: { criteria: [] }, failing: "a", failedAs: null, sentBack: 0, most: 2, redone: false, ...over });
const long = (over: Partial<HowLong> = {}): HowLong => ({ now: NOW, tries: 0, most: 3, since: null, seed: "x", ...over });
const found = (a: Asked): Finding | null => ("finding" in a ? a.finding : assert.fail(JSON.stringify(a)));

describe("what has to be shown, and who looks at it", () => {
  test("nobody looks for anything where nobody is to; whether it is still so is asked of one thing only", () => {
    const one = { what: "github.issue_opened" };
    const several = { what: "time" };
    assert.equal(showsOf(by({ by: "nobody", reviewerId: null, evidence: ["criteria"] }), one), null);
    assert.deepEqual(showsOf(by({ by: "evidence", reviewerId: null, evidence: ["criteria", "revision"] }), one), ["criteria", "revision"]);
    assert.deepEqual(showsOf(by({ by: "evidence", reviewerId: null, evidence: ["criteria", "revision"] }), several), ["criteria"]);
    // Nothing but that was asked: then there is nothing to look for -- but a colleague looks at it all the same.
    assert.equal(showsOf(by({ by: "evidence", reviewerId: null, evidence: ["revision"] }), several), null);
    assert.deepEqual(showsOf(by({ by: "employee", reviewerId: "b", evidence: ["revision"] }), several), []);
  });

  test("whom a person names now checks it, and work that was to be checked is not let off that", () => {
    const named = (reviewerId: string): Pick<ResponsibilityDocument, "verification"> => by({ by: "employee", reviewerId, evidence: [] });
    const evidence = by({ by: "evidence", reviewerId: null, evidence: ["criteria"] });
    assert.equal(reviewerOf(named("new"), named("old")), "new");
    assert.equal(reviewerOf(evidence, named("old")), "old");
    assert.equal(reviewerOf(null, named("old")), "old");
    assert.equal(reviewerOf(named("new"), evidence), "new");
    assert.equal(reviewerOf(evidence, evidence), null);
  });
});

describe("how long anything is waited for", () => {
  test("who could not be asked is asked again so often, and then it is said that they could not", () => {
    const said: Asked = { retry: "GitHub did not answer." };
    const all = [{ of: "revision" as const, said: { finding: finding({ of: "revision" }) } }, { of: "checks" as const, said }];
    const first = answered(all, long());
    assert.ok("until" in first && first.tries === 1 && first.until > NOW && first.since === null);
    const last = answered(all, long({ tries: 3 }));
    assert.ok("findings" in last);
    assert.deepEqual(last.findings.map((f) => [f.of, f.outcome, f.words]), [
      ["revision", "PASSED", "Every criterion is met."],
      ["checks", "BLOCKED", "What ran on what it proposes could not be asked: GitHub did not answer."],
    ]);
    // With no tries to spare it is said at once.
    assert.ok("findings" in answered(all, long({ most: 0 })));
  });

  test("what has not ended is waited for a day, and looked at less and less often", () => {
    const all = [{ of: "checks" as const, said: { waits: "what runs on acme/tools#1 at abc has not ended" } }];
    const first = answered(all, long());
    assert.ok("until" in first);
    assert.deepEqual([first.until - NOW, first.since, first.tries], [MINUTE, NOW, 0]);
    const later = answered(all, long({ since: NOW - 40 * MINUTE, tries: 2 }));
    assert.ok("until" in later);
    // (That somebody could be asked again begins their tries anew.)
    assert.deepEqual([later.until - NOW, later.tries, later.since], [10 * MINUTE, 0, NOW - 40 * MINUTE]);
    const given = answered(all, long({ since: NOW - 24 * HOUR }));
    assert.ok("findings" in given);
    assert.deepEqual(given.findings.map((f) => [f.outcome, f.words]), [["BLOCKED", "What runs on acme/tools#1 at abc has not ended, and nobody waits for that longer than a day."]]);
  });

  test("it is never looked at after the day is over, but once more right then", () => {
    assert.equal(nextAsked(NOW, NOW), NOW + MINUTE);
    assert.equal(nextAsked(NOW - 2 * HOUR, NOW), NOW + 15 * MINUTE);
    assert.equal(nextAsked(NOW - 24 * HOUR + 5 * MINUTE, NOW), NOW + 5 * MINUTE);
    assert.equal(isOverdue(NOW - 24 * HOUR, NOW), true);
    assert.equal(isOverdue(NOW - 24 * HOUR + 1, NOW), false);
  });
});

describe("what it is about", () => {
  const was = { asked: true, itsOwn: false };
  test("that it is so is said where it was asked; that it is not so any more always", () => {
    assert.equal(found(asItWas({ so: true }, "Freight", was))?.outcome, "PASSED");
    assert.equal(found(asItWas({ so: true }, "Freight", { ...was, asked: false })), null);
    for (const asked of [true, false]) {
      const f = found(asItWas({ so: false, why: "somebody closed it" }, "Freight", { asked, itsOwn: false }));
      assert.deepEqual([f?.outcome, f?.words, f?.missing, f?.keys], ["FAILED", 'What it is about, "Freight", is not so any more: somebody closed it', [], ["revision"]]);
    }
  });

  test("what its own work changed is no news to it", () => {
    assert.equal(found(asItWas({ so: false }, "Freight", { asked: true, itsOwn: true }))?.outcome, "PASSED");
    assert.equal(found(asItWas({ so: false }, "Freight", { asked: false, itsOwn: true })), null);
  });

  test("who cannot be asked is asked again, and who may not be is said", () => {
    assert.deepEqual(asItWas({ failing: "GitHub did not answer." }, "Freight", was), { retry: "GitHub did not answer." });
    assert.deepEqual(asItWas({ failing: "GitHub did not answer." }, "Freight", { ...was, asked: false }), { finding: null });
    assert.equal(found(asItWas({ barred: "it may not read that any more." }, "Freight", was))?.outcome, "BLOCKED");
  });
});

describe("what ran on what it proposes", () => {
  const COMMIT = "a".repeat(40);
  const on = (n: number, ago = HOUR): RanOn["on"] => ({ repositoryId: "r", where: `acme/tools#${n}`, branch: `fix-${n}`, commit: COMMIT, files: ["freight.mjs"], at: new Date(NOW - ago).toISOString() });
  const ran = (name: string, stands: Ran["stands"], over: Partial<Ran> = {}): Ran => ({ name, stands, said: stands, mark: null, words: null, ...over });
  const ask = { asked: true, waiting: 0, refused: 0, now: NOW };

  test("everything went well", () => {
    const f = found(ranWell([{ on: on(1), ran: [ran("CI", "well"), ran("Lint", "well")] }], ask));
    assert.deepEqual([f?.outcome, f?.words, f?.details, f?.keys], ["PASSED", "Everything that ran on what it proposes went well.", ["acme/tools#1 at aaaaaaaaaaaa: CI went well", "acme/tools#1 at aaaaaaaaaaaa: Lint went well"], []]);
  });

  test("what failed is to be mended, and is known by what went wrong", () => {
    const f = found(ranWell([{ on: on(1), ran: [ran("CI", "badly", { mark: "m1", words: "rounds freight failed" }), ran("Lint", "well")] }], { ...ask, asked: false }));
    assert.deepEqual([f?.outcome, f?.missing, f?.keys], ["FAILED", ["on acme/tools#1 at aaaaaaaaaaaa, CI failed: rounds freight failed"], ["check:m1"]]);
  });

  test("what has not ended, or may not have begun, is waited for", () => {
    for (const x of [{ on: on(1), ran: [ran("CI", "runs")] }, { on: on(1, 4 * MINUTE), ran: [] }, { on: on(1, MINUTE / 2), ran: [ran("CI", "well")] }]) {
      assert.deepEqual(ranWell([x], ask), { waits: "what runs on acme/tools#1 at aaaaaaaaaaaa has not ended" });
    }
  });

  test("where nothing ran nothing is shown -- and where nobody asked, nothing is said", () => {
    const silent = [{ on: on(1), ran: [] }];
    const f = found(ranWell(silent, ask));
    assert.deepEqual([f?.outcome, f?.missing, f?.keys], ["INSUFFICIENT_EVIDENCE", [], ["checks"]]);
    assert.equal(found(ranWell(silent, { ...ask, asked: false })), null);
    const half = found(ranWell([{ on: on(1), ran: [ran("CI", "well"), ran("Deploy", "stopped", { said: "cancelled" })] }], ask));
    assert.deepEqual([half?.outcome, half?.words], ["PARTIAL", "Not everything that should show it did: on acme/tools#1 at aaaaaaaaaaaa, Deploy did not come to an end (cancelled)."]);
  });

  test("who proposed nothing is asked to, but not where that was not approved or waits for it", () => {
    const f = found(ranWell([], ask));
    assert.deepEqual([f?.outcome, f?.missing.length], ["INSUFFICIENT_EVIDENCE", 1]);
    assert.equal(found(ranWell([], { ...ask, asked: false })), null);
    assert.deepEqual(ranWell([], { ...ask, waiting: 1 }), { waits: "a change it wants to propose waits for approval" });
    const refused = found(ranWell([], { ...ask, refused: 1 }));
    assert.deepEqual([refused?.outcome, refused?.missing], ["BLOCKED", []]);
  });
});

describe("what a colleague says", () => {
  const criteria = ["Freight is rounded", "A test says so"];
  const says = (met: ("yes" | "partly" | "no" | "cannot_tell")[], corrections: string[] = []): Finding =>
    colleagueSays({ criteria: met.map((m, i) => ({ n: i + 1, met: m, why: `because ${i + 1}` })), corrections, summary: "Read it." }, criteria, "Vy");

  test("every criterion met is a pass, and what they would still change is said and asked of nobody", () => {
    const f = says(["yes", "yes"], ["Name the test better"]);
    assert.deepEqual([f.outcome, toMend([f]), f.details.at(-1)], ["PASSED", [], "Vy would still change: Name the test better"]);
  });

  test("what is not met goes back with what they ask for", () => {
    const f = says(["no", "yes"], ["Round before adding"]);
    assert.deepEqual([f.outcome, f.keys], ["PARTIAL", ["colleague:1"]]);
    assert.deepEqual(toMend([f]), ['criterion 1 ("Freight is rounded") is not met, says Vy, who checked it: because 1', "Vy asks for this to change: Round before adding"]);
    assert.equal(says(["no", "no"]).outcome, "FAILED");
  });

  test("what they cannot tell shows nothing", () => {
    const f = says(["yes", "cannot_tell"]);
    assert.deepEqual([f.outcome, f.missing.length, f.keys], ["INSUFFICIENT_EVIDENCE", 1, ["colleague:2"]]);
  });
});

describe("what follows", () => {
  test("the worst of what was found is what it comes to", () => {
    assert.equal(comesTo([finding(), unheard("checks", "Nobody knows.")]), "BLOCKED");
    assert.equal(comesTo([unheard("checks", "Nobody knows."), unmet("criterion:1")]), "FAILED");
    assert.equal(comesTo([]), "INSUFFICIENT_EVIDENCE");
    assert.equal(comesTo([finding()]), "PASSED");
  });

  test("a result that shows what was asked is its owner's", () => {
    assert.deepEqual(follows([finding()], known({ failing: null })).code, "passed");
  });

  test("what is wrong goes back, at most so often, and never for the same twice", () => {
    const wrong = [unmet("criterion:1")];
    const t = follows(wrong, known());
    assert.deepEqual([t.to, t.code, t.words], ["employee", "sent_back", "It went back to whoever did it, the first of at most 2 times."]);
    assert.deepEqual(follows(wrong, known({ sentBack: 1, failedAs: "b" })).to, "employee");
    assert.deepEqual(follows(wrong, known({ sentBack: 1, failedAs: "a" })).code, "same_again");
    assert.deepEqual(follows(wrong, known({ sentBack: 2, failedAs: "b" })).code, "revisions_spent");
    assert.deepEqual(follows(wrong, known({ redone: true })).code, "revisions_spent");
    assert.deepEqual(follows(wrong, known({ most: 0 })).words, "What its employee hands in goes back to it by your word alone.");
    // (It was sent back by a person in between: what was wrong before that does not count.)
    assert.deepEqual(follows(wrong, known({ sentBack: 0, failedAs: "a" })).to, "employee");
  });

  test("what a person sends back begins the count anew", () => {
    const of = (...to: ("owner" | "employee" | null)[]): Parameters<typeof timesBack>[0] => to.map((x, i) => ({ handoffRevision: to.length - i, then: x === null ? null : { to: x } }));
    assert.equal(timesBack(of(), 1), 0);
    assert.equal(timesBack(of("employee", "employee"), 3), 2);
    // (The third is what is looked at now.)
    assert.equal(timesBack(of(null, "employee", "employee"), 3), 2);
    assert.equal(timesBack(of("employee", "owner", "employee"), 4), 1);
    assert.equal(timesBack(of("owner", "employee"), 3), 0);
    // One in between that nobody looked at was a person's.
    assert.equal(timesBack([{ handoffRevision: 3, then: { to: "employee" } }, { handoffRevision: 1, then: { to: "employee" } }], 4), 1);
  });

  test("what cannot be met, and what is not so any more, is its owner's whatever else is wrong", () => {
    const answers = { criteria: [{ n: 1, met: "cannot" as const, how: "There is no such system.", shownBy: [] }] };
    assert.deepEqual(follows([unmet("criterion:1", "criterion:2")], known({ answers })).code, "cannot");
    const moved = finding({ of: "revision", outcome: "FAILED", words: "It was closed.", keys: ["revision"] });
    assert.deepEqual([follows([moved, unmet("criterion:1")], known()).code, itsOwnersFirst([moved], null)?.words], ["moved_on", "It was closed."]);
    assert.equal(itsOwnersFirst([unmet("criterion:1")], { criteria: [] }), null);
  });

  test("what nobody can mend is not sent back", () => {
    assert.deepEqual(follows([finding(), unheard("checks", "It was not approved.")], known()), then("owner", "not_to_be_had", "It was not approved."));
    assert.deepEqual(follows([finding(), unheard("colleague", "Vy is away.")], known()), then("owner", "no_reviewer", "Vy is away."));
  });

  test("the same wrong things have one name, whatever order they are found in", () => {
    assert.deepEqual(wrongIn([unmet("b", "a"), unmet("a")]), ["a", "b"]);
    assert.deepEqual(wrongIn([finding()]), []);
  });
});

describe("what each is told", () => {
  test("its owner: what it came to, what is wrong, and why it is theirs", () => {
    assert.equal(toItsOwner([finding()], then("owner", "passed"), { checked: false }), "Everything that was looked for was found. Nobody judged whether it is right.");
    assert.equal(toItsOwner([finding(), finding({ of: "colleague", words: "Vy finds every criterion met." })], then("owner", "passed"), { checked: true }), "Everything that was looked for was found. Vy finds every criterion met.");
    assert.equal(toItsOwner([unmet("criterion:1")], then("owner", "same_again"), { checked: false }), "Something that was looked for is not so. A criterion is not met. The same is still wrong after it went back: it is not tried again by itself.");
    // (What is wrong is why: it is said once.)
    assert.equal(toItsOwner([unheard("checks", "It was not approved.")], then("owner", "not_to_be_had", "It was not approved."), { checked: false }), "Something could not be looked at. It was not approved.");
    assert.ok(toItsOwner(Array.from({ length: 9 }, () => unheard("checks", "x".repeat(400))), then("owner", "not_to_be_had"), { checked: false }).length <= 1000);
  });

  test("whoever did it: what to mend, which hand-in of which attempt, what was found, and what is left for it", () => {
    const back = { revision: 1, attempt: 2, nth: 1, most: 2, minutes: 41, proposed: false };
    const words = toWhoeverDidIt([unmet("criterion:1"), finding({ of: "deliverables", words: "Every file is there.", details: ["summary.md (5 bytes)"] })], back);
    assert.match(words, /^Orbit Web looked for what shows your hand-in 1 \(your attempt 2\), and it comes to FAILED\. It goes back to you by itself, the first of at most 2 times\./);
    assert.match(words, /Mend this, and hand in again:\n- criterion:1 is not met\n/);
    assert.match(words, /You have about 41 minutes left today/);
    assert.match(words, /What was found:\n- criteria: FAILED\. A criterion is not met\.\n- deliverables: PASSED\. Every file is there\.\n {2}- summary\.md \(5 bytes\)$/);
    assert.ok(!words.includes("a branch of its own"));
    assert.ok(toWhoeverDidIt([unmet("criterion:1")], { ...back, proposed: true }).includes("a branch of its own"));
    assert.ok(!toWhoeverDidIt([unmet("criterion:1")], { ...back, minutes: null }).includes("left today"));
    assert.ok(toWhoeverDidIt(Array.from({ length: 200 }, (_, n) => unmet(`criterion ${n} ${"x".repeat(200)}`)), back).length <= 8000);
  });

  test("what is kept is bounded, and no character is cut in half", () => {
    const f = kept(finding({ words: "w".repeat(900), details: Array.from({ length: 50 }, () => "😀".repeat(400)), missing: ["m".repeat(900)], keys: ["k".repeat(400)] }));
    assert.deepEqual([f.words.length, f.details.length, f.missing[0]?.length, f.keys[0]?.length], [500, 30, 500, 200]);
    assert.ok(f.details.every((d) => d.length <= 400 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(d)));
  });

  test("of what it names is kept what was found there and when, as much as there is room for, and the first of it first", () => {
    const at = "2027-01-04T02:00:00.000Z";
    assert.deepEqual(shownAs([{ ref: "command:1", there: true, words: "`npm test` ended well", at }, { ref: "what I know", there: null, words: "nothing Orbit Web can look for", at: null }]), {
      "command:1": { there: true, words: "`npm test` ended well", at }, "what I know": { there: null, words: "nothing Orbit Web can look for", at: null },
    });
    const much = shownAs(Array.from({ length: 1000 }, (_, n) => ({ ref: `${n} ${"😀".repeat(240)}`, there: null, words: "😀".repeat(150), at: null })));
    assert.ok(Buffer.byteLength(JSON.stringify(much)) < 420_000, String(Buffer.byteLength(JSON.stringify(much))));
    assert.deepEqual([Object.keys(much).length > 150, Object.keys(much)[0]?.slice(0, 2)], [true, "0 "]);
    assert.equal(kept(finding({ asOf: at })).asOf, at);
  });
});
