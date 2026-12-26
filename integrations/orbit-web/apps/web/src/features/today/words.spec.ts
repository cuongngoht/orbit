import { describe, expect, test } from "vitest";
import { t } from "../../i18n";
import { dueText, exactly, fitTexts, localIn, momentIn, momentText, slotText, waitsText, weekday } from "./words";

// What this browser writes between the hour and AM or PM is a space of its own.
const plain = (s: string): string => s.replace(/\s/g, " ");
const HCM = momentIn("2026-11-20T01:00:00.000Z", "Asia/Ho_Chi_Minh");
const say = (at: string, m = HCM) => plain(momentText(at, m, t));

describe("times are said by the person's own clock, whatever zone the browser is in", () => {
  test("the day they are in is their zone's, and a time is named from it", () => {
    expect(HCM.day).toBe("2026-11-20");
    expect(momentIn("2026-11-20T17:00:00.000Z", "Asia/Ho_Chi_Minh").day).toBe("2026-11-21");
    expect(say("2026-11-20T06:30:00.000Z")).toBe("1:30 PM");
    expect(say("2026-11-20T17:30:00.000Z")).toBe("tomorrow, 12:30 AM");
    expect(say("2026-11-19T10:00:00.000Z")).toBe("yesterday, 5:00 PM");
    expect(say("2026-11-23T01:00:00.000Z")).toBe("Mon, Nov 23, 8:00 AM");
    expect(plain(slotText({ start: "2026-11-21T06:30:00.000Z", end: "2026-11-21T07:00:00.000Z" }, HCM, t))).toBe("tomorrow, 1:30 PM–2:00 PM");
    expect(plain(exactly("2026-11-20T17:30:00.000Z", "Asia/Ho_Chi_Minh"))).toBe("Nov 21, 2026, 12:30 AM");
  });

  test("the hour is right on both sides of a change of the clocks", () => {
    const before = momentIn("2026-10-24T08:00:00.000Z", "Europe/Paris");
    expect(say("2026-10-24T06:00:00.000Z", before)).toBe("8:00 AM");
    expect(say("2026-10-25T07:00:00.000Z", before)).toBe("tomorrow, 8:00 AM");
    expect(localIn("2026-10-25T07:00:00.000Z", "Europe/Paris")).toEqual({ day: "2026-10-25", time: "08:00" });
    // Midnight is the beginning of a day, never its 24th hour.
    expect(localIn("2026-11-20T17:00:00.000Z", "Asia/Ho_Chi_Minh")).toEqual({ day: "2026-11-21", time: "00:00" });
  });

  test("a due date with an hour is over once that has passed; one without is due the whole day", () => {
    const due = (at: string | null) => plain(dueText({ day: "2026-11-20", at, from: null }, HCM, t));
    expect(due(null)).toBe("due today");
    expect(due("2026-11-20T10:00:00.000Z")).toBe("due today at 5:00 PM");
    expect(due("2026-11-20T00:30:00.000Z")).toBe("was due today at 7:30 AM");
  });

  test("a zone this browser does not know is read by its own clock, and nothing breaks", () => {
    const m = momentIn("2026-11-20T01:00:00.000Z", "Mars/Olympus_Mons");
    expect(localIn("2026-11-20T01:00:00.000Z", "Mars/Olympus_Mons").day).toMatch(/^2026-11-(19|20)$/);
    expect(momentText("2026-11-20T01:00:00.000Z", m, t)).not.toBe("");
  });

  test("a week begins on Monday", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(weekday)).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
  });
});

describe("work made of a thing is told in words of its person's", () => {
  test("a department has in hand what there is of, and what there is none of is not said", () => {
    const fit = { reads: true, words: ["login", "session"], open: 2, executing: 0, waiting: 1, reviews: 3 };
    expect(fitTexts(fit, "acme/app", t)).toEqual(["May read acme/app.", "Answers for: login, session.", "In hand: 2 open, 1 waiting, 3 to review."]);
    expect(fitTexts({ ...fit, reads: null, words: [], open: 0, waiting: 0, reviews: 0 }, null, t)).toEqual(["Has nothing in hand."]);
  });

  test("whom a mission waits for is said where that is known; a word nobody here knows is never shown", () => {
    expect(["owner_review", "information", "owner", "team", "security_review"].map((w) => waitsText(w, t))).toEqual(["waits for you to accept what was handed in", "waits for your answer", "waits for your decision", "waits for its team", "waits for a security review"]);
    for (const w of [null, "run_stop", "reconciliation"]) expect(waitsText(w, t)).toBeNull();
  });
});
