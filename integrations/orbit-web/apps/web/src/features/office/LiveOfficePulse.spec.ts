// THE LIVE PULSE: each change between two reads of the office is one event, kept newest first -- and one employee moving
// back and forth between the same two states is a new event each time, never one already listed under another name.
import { renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { employeeCard } from "../../testing/officeFixtures";
import { useOfficePulse } from "./LiveOfficePulse";

describe("useOfficePulse", () => {
  test("an employee executing, waiting between attempts and executing again: three events, each its own", () => {
    const executing = [employeeCard({ workLabel: "working" })];
    const between = [employeeCard({ workLabel: "waiting_resources" })];
    const { result, rerender } = renderHook(({ employees, asOf }) => useOfficePulse(employees, asOf, false), { initialProps: { employees: [employeeCard()], asOf: "2026-11-21T09:00:00.000Z" } });
    rerender({ employees: executing, asOf: "2026-11-21T09:01:00.000Z" });
    rerender({ employees: between, asOf: "2026-11-21T09:02:00.000Z" });
    rerender({ employees: [employeeCard({ workLabel: "working" })], asOf: "2026-11-21T09:03:00.000Z" });
    expect(result.current.map((e) => e.presence.kind)).toEqual(["executing", "waiting", "executing"]);
    expect(new Set(result.current.map((e) => e.id)).size).toBe(3);
  });
});
