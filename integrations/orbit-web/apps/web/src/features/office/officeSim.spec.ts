import { describe, expect, test } from "vitest";
import type { EmployeeCard } from "@orbit-web/contracts";
import { operationalFor } from "../../testing/officeFixtures";
import { buildRoute, createWalker, doorwayForZone, settleWalkers, stepWalkers, waitsAtDirector, walkersMoving, type SimEmployee, type SimOptions, type WaypointMap } from "./officeSim";

const ILLUSTRATED: SimOptions = { illustrative: true, ceoId: "ceo-1" };
const OPERATIONAL_FLOOR: SimOptions = { illustrative: false, ceoId: "ceo-1" };

const WAYPOINTS: WaypointMap = {
  "hall-center": { x: 300, y: 200 },
  "hall-aisle": { x: 300, y: 100 },
  "director-door": { x: 150, y: 140 },
  "pantry-door": { x: 450, y: 140 },
  "pantry-coffee": { x: 430, y: 90 },
  "pantry-sofa": { x: 470, y: 90 },
  "pantry-pingpong": { x: 510, y: 90 },
  "director-visitor-0": { x: 180, y: 90 },
  "desk-ceo-1": { x: 110, y: 90 },
  "dept-door-d1": { x: 150, y: 260 },
  "desk-emp-1": { x: 110, y: 310 },
};

function card(over: Partial<EmployeeCard> = {}): EmployeeCard {
  return {
    id: "ceo-1",
    name: "Eve",
    title: "Director",
    kind: "permanent",
    departmentId: null,
    managerId: null,
    employment: "active",
    availability: "available",
    workLabel: "ready",
    notReadyReason: null,
    holding: null,
    queued: 0,
    execution: { runtime: "claude", connectionId: "conn-1", model: "sonnet", effort: "medium", webSearch: false, orbitPlugin: false },
    connectionWarning: null,
    expiresAt: null,
    role: "ceo",
    version: 1,
    updatedAt: "2026-11-24T00:00:00.000Z",
    operational: operationalFor(over.workLabel ?? "ready"),
    ...over,
  };
}

describe("officeSim: CEO in Director's Office", () => {
  test("doorwayForZone maps the director desk key to director-door", () => {
    expect(doorwayForZone("desk", "director", WAYPOINTS)).toEqual(WAYPOINTS["director-door"]);
    expect(doorwayForZone("desk", "d1", WAYPOINTS)).toEqual(WAYPOINTS["dept-door-d1"]);
  });

  test("a waiting CEO stays at their executive desk in Director's Office rather than moving to a visitor slot", () => {
    const waitingCeo: SimEmployee = {
      employee: card({ workLabel: "waiting_review", availability: "busy" }),
      deptKey: "director",
      visitorSlot: 0,
    };
    const w = createWalker(waitingCeo, WAYPOINTS);
    expect(w.targetWp).toBe("desk-ceo-1");
    expect(w.zone).toBe("desk");
    expect(w.activity).toBe("asking");

    const waitingStaff: SimEmployee = {
      employee: card({ id: "emp-1", name: "Ana", role: null, departmentId: "d1", workLabel: "waiting_review", availability: "busy" }),
      deptKey: "d1",
      visitorSlot: 0,
    };
    const staffWalker = createWalker(waitingStaff, WAYPOINTS);
    expect(staffWalker.targetWp).toBe("director-visitor-0");
    expect(staffWalker.zone).toBe("director");
  });

  test("on the illustrated floor, a ready CEO walks out through director-door into the hallway toward the Pantry", () => {
    const readyCeo: SimEmployee = {
      employee: card({ workLabel: "ready", availability: "available" }),
      deptKey: "director",
      visitorSlot: 0,
    };
    const route = buildRoute(WAYPOINTS["desk-ceo-1"]!, "desk", "pantry-coffee", "pantry", "director", WAYPOINTS);
    expect(route).toEqual([
      WAYPOINTS["director-door"],
      { x: WAYPOINTS["director-door"]!.x, y: WAYPOINTS["hall-center"]!.y },
      { x: WAYPOINTS["pantry-door"]!.x, y: WAYPOINTS["hall-center"]!.y },
      WAYPOINTS["pantry-door"],
      WAYPOINTS["pantry-coffee"],
    ]);

    const initial = { ...createWalker(readyCeo, WAYPOINTS, ILLUSTRATED), dwellMs: 10 };
    const [stepped] = stepWalkers([initial], [readyCeo], WAYPOINTS, 20, null, ILLUSTRATED);
    expect(stepped?.targetZone).toBe("pantry");
    expect(stepped?.targetWp).toBe("pantry-coffee");
    expect(stepped?.path[0]).toEqual(WAYPOINTS["director-door"]);
  });
});

// The operational floor (0.8.2) places a walker where the records put the employee, and nowhere else.
describe("officeSim: the operational floor", () => {
  const staff = (over: Partial<EmployeeCard>): SimEmployee => ({
    employee: card({ id: "emp-1", name: "Ana", role: null, departmentId: "d1", ...over }),
    deptKey: "d1",
    visitorSlot: 0,
  });
  const run = (item: SimEmployee, ms: number) => {
    let walkers = [createWalker(item, WAYPOINTS, OPERATIONAL_FLOOR)];
    for (let t = 0; t < ms; t += 50) walkers = stepWalkers(walkers, [item], WAYPOINTS, 50, null, OPERATIONAL_FLOOR);
    return walkers[0]!;
  };

  test("an available employee stays at its desk: idle stays idle", () => {
    const w = run(staff({ workLabel: "ready" }), 60_000);
    expect(w.targetWp).toBe("desk-emp-1");
    expect(w.zone).toBe("desk");
    expect(w.path).toEqual([]);
    expect(walkersMoving([w], [staff({ workLabel: "ready" })], OPERATIONAL_FLOOR)).toBe(false);
  });

  test.each([
    ["waiting_team", "its team"],
    ["waiting_resources", "capacity"],
    ["paused", "a pause the owner chose"],
    ["reconciling", "Orbit"],
    ["not_ready", "not ready"],
  ] as const)("a %s employee (%s) is at its desk, never at the Director's Office or the Pantry", (workLabel, _waitsOn) => {
    const item = staff({ workLabel });
    expect(waitsAtDirector(item.employee, OPERATIONAL_FLOOR.ceoId)).toBe(false);
    const w = run(item, 30_000);
    expect(w.targetWp).toBe("desk-emp-1");
    expect(w.zone).toBe("desk");
  });

  test.each(["waiting_review", "waiting_info"] as const)("a %s employee waits for the owner at the Director's Office", (workLabel) => {
    const w = run(staff({ workLabel }), 30_000);
    expect(w.targetWp).toBe("director-visitor-0");
    expect(w.zone).toBe("director");
    expect(w.activity).toBe("asking");
  });

  test("a wait on the CEO is spent at the Director's Office; a wait on another colleague at the desk", () => {
    const waitingOn = (employeeId: string, name: string): SimEmployee =>
      staff({
        workLabel: "waiting_review",
        operational: { state: "waiting", activity: null, waiting: { reason: "manager_review", responsible: { kind: "employee", employeeId, name }, since: null, detail: null }, part: true, queue: { claimable: 0, gated: 0 } },
      });
    expect(run(waitingOn("ceo-1", "Eve"), 30_000).zone).toBe("director");
    expect(run(waitingOn("lead-2", "Minh"), 30_000).zone).toBe("desk");
  });

  test("a change in the records sends the walker to its new place; settling puts it there at once", () => {
    const executing = staff({ workLabel: "working" });
    const waiting = staff({ workLabel: "waiting_info" });
    const atDesk = createWalker(executing, WAYPOINTS, OPERATIONAL_FLOOR);
    const [heading] = stepWalkers([atDesk], [waiting], WAYPOINTS, 16, null, OPERATIONAL_FLOOR);
    expect(heading?.targetWp).toBe("director-visitor-0");
    expect(heading?.path.length).toBeGreaterThan(0);
    expect(walkersMoving([heading!], [waiting], OPERATIONAL_FLOOR)).toBe(true);

    const [settled] = settleWalkers([atDesk], [waiting], WAYPOINTS, OPERATIONAL_FLOOR);
    expect(settled).toMatchObject({ targetWp: "director-visitor-0", zone: "director", walking: false, path: [] });
    expect({ x: settled?.x, y: settled?.y }).toEqual(WAYPOINTS["director-visitor-0"]);
    expect(walkersMoving([settled!], [waiting], OPERATIONAL_FLOOR)).toBe(false);
  });

  test("a figure held still under the pointer or the preview has nowhere to go: alone, it asks for no frame", () => {
    const waiting = staff({ workLabel: "waiting_info" });
    const [heading] = stepWalkers([createWalker(staff({ workLabel: "working" }), WAYPOINTS, OPERATIONAL_FLOOR)], [waiting], WAYPOINTS, 16, null, OPERATIONAL_FLOOR);
    expect(walkersMoving([heading!], [waiting], OPERATIONAL_FLOOR)).toBe(true);
    expect(walkersMoving([heading!], [waiting], OPERATIONAL_FLOOR, heading!.id)).toBe(false);
    // A stroll the illustrated floor would take is held too.
    const ready = staff({ workLabel: "ready" });
    const strolling = createWalker(ready, WAYPOINTS, ILLUSTRATED);
    expect(walkersMoving([strolling], [ready], ILLUSTRATED, strolling.id)).toBe(false);
    // Another figure with somewhere to go keeps the floor moving.
    expect(walkersMoving([heading!, { ...heading!, id: "emp-2" }], [waiting, { ...waiting, employee: { ...waiting.employee, id: "emp-2" } }], OPERATIONAL_FLOOR, heading!.id)).toBe(true);
  });

  test("only the illustrated floor lets an available employee stroll, and it keeps the floor moving", () => {
    const ready = staff({ workLabel: "ready" });
    expect(walkersMoving([createWalker(ready, WAYPOINTS, ILLUSTRATED)], [ready], ILLUSTRATED)).toBe(true);
    let walkers = [createWalker(ready, WAYPOINTS, ILLUSTRATED)];
    for (let t = 0; t < 8_000; t += 50) walkers = stepWalkers(walkers, [ready], WAYPOINTS, 50, null, ILLUSTRATED);
    expect(walkers[0]?.targetZone).toBe("pantry");
  });
});
