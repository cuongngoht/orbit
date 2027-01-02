// What a lead is told of whoever it may give a part to: what the records say, in one line, and nothing they do not say.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ENOUGH_RESULTS, knownOf, knownOfDepartment, type KnownDepartment, type KnownPerson } from "./team-facts.js";

const person = (over: Partial<KnownPerson> = {}): KnownPerson => ({ away: null, skills: [], looksAfter: [], repositories: [], holds: 0, waiting: 0, results: null, ...over });
const department = (over: Partial<KnownDepartment> = {}): KnownDepartment => ({ does: "", people: 1, skills: [], repositories: [], holds: 0, waiting: 0, results: null, ...over });

describe("what is known of a person", () => {
  test("everything the records say, in one line", () => {
    const line = knownOf(person({
      skills: ["TypeScript", "PostgreSQL"], looksAfter: [{ name: "Look into new bugs", repositories: ["acme/tools"] }, { name: "Weekly report", repositories: [] }],
      repositories: [{ name: "acme/tools", access: "writes", accepted: 12, last: "2037-12-20T04:00:00.000Z", inHand: 1 }, { name: "acme/pricing", access: "none", accepted: 0, last: null, inHand: 0 }],
      holds: 1, waiting: 2, results: { resolved: 16, accepted: 14, atOnce: 12 },
    }));
    assert.equal(line, [
      "skills: TypeScript, PostgreSQL", 'looks after "Look into new bugs" (acme/tools)', 'looks after "Weekly report"',
      "acme/tools: may read and change it, 12 results of theirs there accepted (the last on 2037-12-20), 1 in hand there now", "acme/pricing: may not read it",
      "1 piece of work in hand, 2 more waiting", "last 90 days: 14 of 16 results accepted, 12 as first handed in",
    ].join("; "));
  });

  test("who could take nothing now says so first, and why", () => {
    assert.match(knownOf(person({ away: "Its connection\nneeds a new sign-in.", skills: ["Sales"] })), /^cannot take work now: Its connection needs a new sign-in\.; skills: Sales; nothing in hand$/);
  });

  test("too few results say nothing of anybody, and neither do none that may be told", () => {
    const few = { resolved: ENOUGH_RESULTS - 1, accepted: 0, atOnce: 0 };
    for (const results of [null, few]) assert.equal(knownOf(person({ results })), "nothing in hand");
    assert.match(knownOf(person({ results: { ...few, resolved: ENOUGH_RESULTS } })), /0 of 5 results accepted/);
  });

  test("it is a line, whatever somebody wrote into a skill or a name", () => {
    const line = knownOf(person({ skills: Array.from({ length: 40 }, (_, i) => `skill ${i} ${"x".repeat(200)}`), looksAfter: Array.from({ length: 9 }, () => ({ name: "a\nb\n".repeat(80), repositories: [] })) }));
    assert.ok(line.length <= 900 && !line.includes("\n"), String(line.length));
    assert.match(line, /, and 28 more; looks after/);
  });
});

test("what is known of a department: what it is there for, who could do something there, and what its manager has in hand", () => {
  assert.equal(
    knownOfDepartment(department({ does: "Runs the warehouse.\nAnswers carriers.", people: 4, skills: ["Logistics"], repositories: [{ name: "acme/tools", readers: 0 }, { name: "acme/web", readers: 2 }], holds: 2, results: { resolved: 30, accepted: 28, atOnce: 20 } })),
    "is there for: Runs the warehouse. Answers carriers.; 4 people work there; skills: Logistics; acme/tools: nobody there may read it; acme/web: 2 there may read it; its manager has 2 pieces of work in hand; last 90 days: 28 of 30 results accepted, 20 as first handed in",
  );
  assert.equal(knownOfDepartment(department()), "1 person works there; its manager has nothing in hand");
});
