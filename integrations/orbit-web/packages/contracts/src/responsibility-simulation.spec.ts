import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkSimulateResponsibility, estimateInWords, simulationInWords, SIMULATED_OUTCOME_TEXT, SIMULATED_OUTCOMES, SIMULATION_LIMITS,
  type SimulatedCounts, type SimulatedEstimate, type SimulatedOutcome,
} from "./responsibility-simulation.js";
import { usualResponsibility } from "./responsibilities.js";

const REPOSITORY = "7d4f1c9e-2b6a-4c3d-9e8f-0a1b2c3d4e5f";
const errors = (body: unknown): string[] => {
  const c = checkSimulateResponsibility(body);
  return c.ok ? [] : c.errors;
};

describe("what somebody asks a simulation", () => {
  test("nothing said is how it is, for a week, with nothing made up", () => {
    for (const body of [undefined, null, {}]) assert.deepEqual(checkSimulateResponsibility(body), { ok: true, value: { document: null, days: null, as: null, examples: [] } });
  });

  test("a document is held to what every document is held to", () => {
    const said = { ...usualResponsibility(), name: "" };
    assert.ok(errors({ document: said }).length > 0);
    assert.ok(errors({ document: "the whole of it" }).length > 0);
  });

  test("as many days as anything is kept, and only what there is to be set to", () => {
    for (const days of [1, SIMULATION_LIMITS.days.max]) assert.deepEqual(errors({ days }), []);
    for (const days of [0, SIMULATION_LIMITS.days.max + 1, 1.5, "7"]) assert.deepEqual(errors({ days }).length, 1, String(days));
    assert.deepEqual(errors({ as: { mode: "recommend", backgroundAllowed: false } }), []);
    for (const as of [{ mode: "free", backgroundAllowed: true }, { mode: "internal" }, { mode: "internal", backgroundAllowed: true, enabled: true }, "internal"]) assert.equal(errors({ as }).length, 1, JSON.stringify(as));
    assert.deepEqual(errors({ activate: true }), ["activate is not a field of this request"]);
    assert.deepEqual(errors([]), ["the body must be a JSON object"]);
  });

  test("something made up is said whole, by the names of what can be known of a thing", () => {
    const made = { event: "github.issue_opened", title: "  Parcels go missing ", workType: "issue", repositoryId: REPOSITORY, at: "2027-01-04T09:00:00+07:00", facts: { labels: ["bug"], open: true, hours: 3, author: "minh", "event.order.total": 12 } };
    const c = checkSimulateResponsibility({ examples: [made, { title: "Only a name" }] });
    assert.ok(c.ok);
    assert.deepEqual(c.value.examples, [{ ...made, title: "Parcels go missing", at: "2027-01-04T02:00:00.000Z" }, { event: null, title: "Only a name", workType: null, repositoryId: null, at: null, facts: {} }]);
  });

  test("and everything that is wrong with it is said at once, by where it is", () => {
    const wrong = errors({
      examples: [
        { title: "two\nlines", event: "github.push", workType: "epic", repositoryId: "acme/tools", at: "tomorrow", facts: { labels: "bug", hours: "3", title: "again", secret: "x", "event.": 1, open: "yes" }, mine: true },
        "a thing",
      ],
    });
    const at = (words: string): number => wrong.filter((e) => e.includes(words)).length;
    for (const words of ["[0].title", "[0].event", "[0].workType", "[0].repositoryId", "[0].at", ".facts.labels", ".facts.hours", ".facts.title is said beside them", ".facts.secret is no field", ".facts.event. names no field", ".facts.open", "mine is not a field", "examples[1] must be an object"]) assert.equal(at(words), 1, `${words}: ${wrong.join("; ")}`);
    assert.equal(errors({ examples: Array.from({ length: SIMULATION_LIMITS.examples + 1 }, () => ({ title: "x" })) }).length, 1);
    assert.equal(errors({ examples: [{ title: "x", facts: Object.fromEntries(Array.from({ length: SIMULATION_LIMITS.exampleFields + 1 }, (_, n) => [`event.f${n}`, n])) }] }).length, 1);
    assert.equal(errors({ examples: [{ title: "x", facts: { author: "x".repeat(SIMULATION_LIMITS.exampleText + 1) } }] }).length, 1);
  });
});

describe("what came of it, in words", () => {
  const counts = (over: Partial<Record<SimulatedOutcome, number>> = {}): SimulatedCounts["counts"] => ({ ...(Object.fromEntries(SIMULATED_OUTCOMES.map((o) => [o, 0])) as SimulatedCounts["counts"]), ...over });
  const all = (over: Partial<SimulatedCounts>): SimulatedCounts => {
    const c = over.counts ?? counts();
    return { basis: "told", days: 7, looked: Object.values(c).reduce((n, x) => n + x, 0) + (over.unasked ?? 0), unasked: 0, unread: 0, piece: null, ...over, counts: c };
  };

  test("everything that was looked at, and what it comes to: as many as there are of each, and none that are not there", () => {
    assert.equal(
      simulationInWords(all({ counts: counts({ begins: 7, handled: 3, asks: 2, off_hours: 1, not_matching: 33 }) })),
      "46 things came in the last 7 days. Work would begin: 7. You would be asked first: 2. Came outside working time: work would begin once its employee works again: 1. Taken care of already: 3. Does not match: 33.",
    );
    assert.equal(simulationInWords(all({ counts: counts({ begins: 1 }), days: 1, unasked: 1 })), "2 things came in the last day. Work would begin: 1. 1 more matches, and was asked nothing further.");
    assert.equal(simulationInWords(all({ basis: "so", days: null })), "There is nothing to look at now.");
    assert.equal(simulationInWords(all({ basis: "so", days: null, counts: counts({ noted: 1 }) })), "1 thing there is now was looked at. Would be noted, and nothing begun: 1.");
  });

  test("what could not be read is not known, and never nothing", () => {
    assert.equal(simulationInWords(all({})), "Nothing came in the last 7 days.");
    assert.equal(simulationInWords(all({ unread: 1 })), "One of its sources could not be read, or not all of it: what is there is not known.");
    assert.equal(simulationInWords(all({ unread: 2, counts: counts({ begins: 1 }) })), "1 thing came in the last 7 days. 2 of its sources could not be read, or not all of it: what is there is not known. Work would begin: 1.");
  });

  test("one piece of work that is about several things, or about none", () => {
    const piece = (over: Partial<NonNullable<SimulatedCounts["piece"]>>): NonNullable<SimulatedCounts["piece"]> => ({ outcome: "begins", reason: { code: "begins", words: "" }, given: 0, leftOut: 0, ...over });
    const given = (p: SimulatedCounts["piece"], c: Partial<Record<SimulatedOutcome, number>> = {}): string => simulationInWords(all({ basis: "given", days: null, counts: counts(c), piece: p }));
    assert.equal(given(piece({ given: 2, leftOut: 1 }), { given: 2, waits: 1 }), "There are 3 things its next piece of work could be about. Would go into its next piece of work: 2. Would wait: 1. One piece of work would begin, about 2 things (1 more waits for the next).");
    assert.equal(given(piece({})), "One piece of work would begin.", "one that looks nowhere");
    assert.equal(given(piece({ outcome: "nothing" })), "There is nothing for it to look at now. No work would begin.");
    assert.equal(given(piece({ outcome: "asks" })), "You would be asked whether one piece of work may begin.");
  });

  test("there are words for each thing that can come of one", () => {
    assert.deepEqual(Object.keys(SIMULATED_OUTCOME_TEXT).sort(), [...SIMULATED_OUTCOMES].sort());
  });
});

describe("what is reckoned, in words", () => {
  const estimate = (over: Partial<SimulatedEstimate> = {}): SimulatedEstimate => ({
    days: 7, pieces: 9, busiest: { day: "2027-01-04", pieces: 4 }, behind: 0, most: { piecesADay: 5, resultsAtOnce: 3, minutesAnAttempt: 60, minutesADay: 240 }, attempt: { cpuMillis: 1500, memoryMiB: 3072 }, readings: 0, measured: null, ...over,
  });

  test("is about what it would be, and says what it is reckoned from", () => {
    const [first, ...rest] = estimateInWords("told", estimate({ behind: 2, readings: 1, measured: { attempts: 3, minutesEach: 12.5 } }));
    assert.equal(first, "About 9 pieces of work would have begun in 7 days, at most 4 in one of them.");
    assert.ok(rest.includes("2 more would have waited for a day with room."));
    assert.ok(rest.includes("An attempt takes at most 60 minutes, with 1.5 vCPU and 3072 MiB of memory to itself."));
    assert.ok(rest.includes("Its 3 attempts until now took 12.5 minutes on average."));
    assert.ok(rest.includes("Its employee's AI would be asked what 1 of them is first."));
  });

  test("and nobody is told what anything costs who does not know it", () => {
    for (const basis of ["told", "so", "given"] as const) assert.equal(estimateInWords(basis, estimate()).at(-1), "What its AI costs for that is not known beforehand.");
    assert.equal(estimateInWords("given", estimate({ pieces: 1, busiest: null }))[0], "Its time comes once in the next 7 days.");
    assert.equal(estimateInWords("given", estimate({ pieces: 0, busiest: null }))[0], "It begins when you have it run.");
    assert.equal(estimateInWords("so", estimate({ pieces: 1 }))[0], "About 1 piece of work would begin on the first day.");
    assert.equal(estimateInWords("told", estimate({ attempt: null })).some((w) => w.includes("vCPU")), false);
  });
});
