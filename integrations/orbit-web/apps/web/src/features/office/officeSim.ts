// THE OFFICE FLOOR'S WALKERS (0.8.2): pure waypoint routing across doorways, corridors, desks, the Pantry and the
// Director's Office, one walker per employee -- never duplicated. WHERE a walker goes is what the records say
// (presence.ts), never a routine of the floor's own: an employee executing, waiting on a colleague, its team, capacity or
// Orbit, paused, available or not ready is at its desk; only a wait on the OWNER -- or on the CEO, whose desk is in the
// Director's Office -- is spent at the Director's Office. Nothing is counted from where a walker stands. Only the
// ILLUSTRATED floor, a person's choice and said as one, lets available employees stroll to the Pantry and back.
import type { EmployeeCard } from "@orbit-web/contracts";
import type { ChibiActivity, ChibiFacing } from "./PixelOfficeArt";
import { presenceOf } from "./presence";

export interface Point {
  x: number;
  y: number;
}

export type WaypointMap = Record<string, Point>;

export type FloorZone = "desk" | "pantry" | "director" | "hallway";

export interface SimEmployee {
  employee: EmployeeCard;
  deptKey: string;
  visitorSlot: number;
}

export interface SimOptions {
  // Available employees stroll between their desk and the Pantry: an illustration, never a state.
  illustrative: boolean;
  // The CEO's employee id: a wait on the CEO, like one on the owner, is spent at the Director's Office.
  ceoId: string | null;
}

export const OPERATIONAL: SimOptions = { illustrative: false, ceoId: null };

export interface WalkerState {
  id: string;
  x: number;
  y: number;
  facing: ChibiFacing;
  walking: boolean;
  stride: 0 | 1;
  activity: ChibiActivity;
  zone: FloorZone;
  targetWp: string;
  targetZone: FloorZone;
  path: Point[];
  dwellMs: number;
  routineStep: number;
  strideClockMs: number;
  // What decided where the walker goes (`spotKeyOf`): when it changes, the walker heads for its new place.
  spotKey: string;
}

const WALK_SPEED_PX_PER_SEC = 76;
const STRIDE_INTERVAL_MS = 175;

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function dedupePath(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const pt of points) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 4) {
      out.push(pt);
    }
  }
  return out;
}

// Whether the employee waits for the owner -- a decision, an answer or an acceptance of theirs, not a pause or a
// suspension the owner chose -- or for the CEO: the two parties the Director's Office stands for.
export function waitsAtDirector(e: EmployeeCard, ceoId: string | null): boolean {
  const p = presenceOf(e);
  if (p.kind !== "waiting" || p.responsible === null) return false;
  if (p.responsible.kind === "owner") return p.tone !== "subtle";
  return p.responsible.kind === "employee" && ceoId !== null && p.responsible.employeeId === ceoId;
}

// What decides where an employee's walker goes: its state, why it waits and whether that wait is at the Director's.
export function spotKeyOf(e: EmployeeCard, options: SimOptions): string {
  const p = presenceOf(e);
  return `${p.kind}:${p.label}:${waitsAtDirector(e, options.ceoId) ? "director" : "desk"}:${options.illustrative ? "i" : "o"}`;
}

export function doorwayForZone(zone: FloorZone, deptKey: string, wps: WaypointMap): Point | null {
  if (zone === "director") return wps["director-door"] ?? null;
  if (zone === "pantry") return wps["pantry-door"] ?? null;
  if (zone === "desk") return deptKey === "director" ? (wps["director-door"] ?? null) : (wps[`dept-door-${deptKey}`] ?? null);
  return null;
}

export function buildRoute(
  from: Point,
  fromZone: FloorZone,
  targetWp: string,
  targetZone: FloorZone,
  deptKey: string,
  wps: WaypointMap,
): Point[] {
  const dest = wps[targetWp];
  if (!dest) return [];

  // Same room short walk (e.g., Pantry coffee counter -> Pantry sofa)
  if (fromZone === targetZone && fromZone !== "hallway") {
    return dedupePath([dest]);
  }

  const hallY = wps["hall-center"]?.y ?? from.y;
  const aisleX = wps["hall-aisle"]?.x ?? wps["hall-center"]?.x ?? from.x;
  const points: Point[] = [];

  // Exit origin room through its doorway into the nearest corridor
  if (fromZone !== "hallway") {
    const exitDoor = doorwayForZone(fromZone, deptKey, wps);
    if (exitDoor) {
      points.push(exitDoor);
      const needsInterRowAisle = fromZone === "desk" && exitDoor.y > hallY + 34;
      if (needsInterRowAisle) {
        const outerY = exitDoor.y - 18;
        points.push({ x: exitDoor.x, y: outerY });
        points.push({ x: aisleX, y: outerY });
        points.push({ x: aisleX, y: hallY });
      } else {
        points.push({ x: exitDoor.x, y: hallY });
      }
    }
  } else {
    points.push({ x: from.x, y: hallY });
  }

  // Enter destination room through its doorway
  const enterDoor = doorwayForZone(targetZone, deptKey, wps);
  if (enterDoor) {
    const needsInterRowAisle = targetZone === "desk" && enterDoor.y > hallY + 34;
    if (needsInterRowAisle) {
      const outerY = enterDoor.y - 18;
      points.push({ x: aisleX, y: hallY });
      points.push({ x: aisleX, y: outerY });
      points.push({ x: enterDoor.x, y: outerY });
    } else {
      points.push({ x: enterDoor.x, y: hallY });
    }
    points.push(enterDoor);
  }

  points.push(dest);
  return dedupePath(points);
}

interface TargetSpec {
  wp: string;
  zone: FloorZone;
  activity: ChibiActivity;
  dwellMs: number;
}

// Whether the walker strolls: the illustrated floor, for an available employee, and nothing else.
const strolls = (e: EmployeeCard, options: SimOptions): boolean => options.illustrative && presenceOf(e).kind === "available";

function desiredTargetFor(item: SimEmployee, routineStep: number, wps: WaypointMap, options: SimOptions): TargetSpec {
  const { employee: e, visitorSlot } = item;
  const p = presenceOf(e);
  const desk = `desk-${e.id}`;

  if (p.kind === "executing") return { wp: desk, zone: "desk", activity: "typing", dwellMs: 12_000 };
  if (waitsAtDirector(e, options.ceoId)) {
    // The CEO's own desk is in the Director's Office: it waits there.
    if (item.deptKey === "director") return { wp: desk, zone: "desk", activity: "asking", dwellMs: 12_000 };
    const slotKey = wps[`director-visitor-${visitorSlot % 2}`] ? `director-visitor-${visitorSlot % 2}` : "director-visitor-0";
    return { wp: slotKey, zone: "director", activity: "asking", dwellMs: 12_000 };
  }
  if (!strolls(e, options)) return { wp: desk, zone: "desk", activity: p.kind === "available" ? "pen-spin" : "default", dwellMs: 12_000 };

  // The illustration: an available employee cycles between its desk, the coffee counter, the sofa and the ping-pong corner.
  const h = hashId(e.id);
  const stops: TargetSpec[] = [
    { wp: desk, zone: "desk", activity: "pen-spin", dwellMs: 4200 + (h % 2400) },
    { wp: "pantry-coffee", zone: "pantry", activity: "coffee", dwellMs: 5200 + ((h >>> 3) % 2400) },
    { wp: "pantry-sofa", zone: "pantry", activity: "coffee", dwellMs: 5800 + ((h >>> 6) % 2600) },
    { wp: "pantry-pingpong", zone: "pantry", activity: "default", dwellMs: 4600 + ((h >>> 9) % 2400) },
  ];
  return stops[routineStep % stops.length]!;
}

export function resnapIdleWalkers(prev: WalkerState[], wps: WaypointMap): WalkerState[] {
  return prev.map((w) => {
    if (w.path.length > 0) return w;
    const pt = wps[w.targetWp];
    return pt ? { ...w, x: pt.x, y: pt.y } : w;
  });
}

export function createWalker(item: SimEmployee, wps: WaypointMap, options: SimOptions = OPERATIONAL): WalkerState {
  const h = hashId(item.employee.id);
  const spec = desiredTargetFor(item, 0, wps, options);
  const origin = wps[spec.wp] ?? wps[`desk-${item.employee.id}`] ?? { x: 0, y: 0 };

  return {
    id: item.employee.id,
    x: origin.x,
    y: origin.y,
    facing: "front",
    walking: false,
    stride: 0,
    activity: spec.activity,
    zone: spec.zone,
    targetWp: spec.wp,
    targetZone: spec.zone,
    path: [],
    // A strolling employee starts with a shorter first dwell, so the illustration moves within a few seconds.
    dwellMs: strolls(item.employee, options) ? 2200 + (h % 1800) : spec.dwellMs,
    routineStep: 0,
    strideClockMs: 0,
    spotKey: spotKeyOf(item.employee, options),
  };
}

// Every walker at the place its employee's records give it, at once: what the floor draws when it does not animate
// (reduced motion, animation paused, a hidden page). A strolling walker keeps the stop it is at or heading for.
export function settleWalkers(prev: WalkerState[], items: SimEmployee[], wps: WaypointMap, options: SimOptions = OPERATIONAL): WalkerState[] {
  const prevMap = new Map(prev.map((w) => [w.id, w]));
  return items.map((item) => {
    const cur = prevMap.get(item.employee.id);
    const key = spotKeyOf(item.employee, options);
    const keep = cur !== undefined && cur.spotKey === key;
    const spec = keep ? { wp: cur.targetWp, zone: cur.targetZone, activity: cur.activity, dwellMs: cur.dwellMs } : desiredTargetFor(item, 0, wps, options);
    const at = wps[spec.wp] ?? (cur ? { x: cur.x, y: cur.y } : (wps[`desk-${item.employee.id}`] ?? { x: 0, y: 0 }));
    const base = cur ?? createWalker(item, wps, options);
    return {
      ...base,
      x: at.x,
      y: at.y,
      facing: "front",
      walking: false,
      stride: 0,
      activity: spec.activity,
      zone: spec.zone,
      targetWp: spec.wp,
      targetZone: spec.zone,
      path: [],
      dwellMs: keep ? base.dwellMs : spec.dwellMs,
      routineStep: keep ? base.routineStep : 0,
      strideClockMs: 0,
      spotKey: key,
    };
  });
}

// Whether any walker still has somewhere to go, or a dwell that will send it somewhere: the floor animates only then. The
// figure held still under the pointer or the preview (`heldId`) goes nowhere until it is let go.
export function walkersMoving(walkers: WalkerState[], items: SimEmployee[], options: SimOptions = OPERATIONAL, heldId: string | null = null): boolean {
  if (walkers.some((w) => w.id !== heldId && (w.walking || w.path.length > 0))) return true;
  return items.some((item) => item.employee.id !== heldId && strolls(item.employee, options));
}

export function stepWalkers(
  prev: WalkerState[],
  items: SimEmployee[],
  wps: WaypointMap,
  dtMs: number,
  pausedId: string | null,
  options: SimOptions = OPERATIONAL,
): WalkerState[] {
  const prevMap = new Map(prev.map((w) => [w.id, w]));

  return items.map((item) => {
    const e = item.employee;
    const cur = prevMap.get(e.id);
    if (!cur) return createWalker(item, wps, options);

    // Politely pause walking when user opens desk dialogue with this colleague
    if (pausedId === e.id) {
      return { ...cur, walking: false, facing: "front" };
    }

    let next = { ...cur };

    // What the records say moved: the walker heads for its new place along the hallway and doorways.
    const key = spotKeyOf(e, options);
    if (key !== next.spotKey) {
      const spec = desiredTargetFor(item, 0, wps, options);
      const route = buildRoute(next, next.zone, spec.wp, spec.zone, item.deptKey, wps);
      next = {
        ...next,
        spotKey: key,
        routineStep: 0,
        targetWp: spec.wp,
        targetZone: spec.zone,
        zone: route.length > 0 && spec.zone !== next.zone ? "hallway" : next.zone,
        activity: spec.activity,
        path: route,
        dwellMs: spec.dwellMs,
      };
    }

    // Move along path if there are waypoints left
    if (next.path.length > 0) {
      const targetPt = next.path[0]!;
      const dx = targetPt.x - next.x;
      const dy = targetPt.y - next.y;
      const dist = Math.hypot(dx, dy);
      const stepDist = (WALK_SPEED_PX_PER_SEC * Math.min(dtMs, 80)) / 1000;

      if (dist <= Math.max(1.5, stepDist)) {
        next.x = targetPt.x;
        next.y = targetPt.y;
        next.path = next.path.slice(1);

        if (next.path.length === 0) {
          next.walking = false;
          next.facing = "front";
          next.zone = next.targetZone;
          next.strideClockMs = 0;
        } else if (next.targetZone !== next.zone) {
          next.zone = "hallway";
        }
      } else {
        const vx = dx / dist;
        const vy = dy / dist;
        next.x += vx * stepDist;
        next.y += vy * stepDist;
        next.walking = true;
        next.facing = Math.abs(dx) >= Math.abs(dy) * 0.45 ? (dx < 0 ? "left" : "right") : "front";
        next.strideClockMs += dtMs;
        if (next.strideClockMs >= STRIDE_INTERVAL_MS) {
          next.strideClockMs %= STRIDE_INTERVAL_MS;
          next.stride = next.stride === 0 ? 1 : 0;
        }
      }
      return next;
    }

    // At its place. Only a strolling walker (the illustrated floor) moves on to its next stop.
    next.walking = false;
    next.facing = "front";
    next.zone = next.targetZone;

    if (strolls(e, options)) {
      next.dwellMs -= dtMs;
      if (next.dwellMs <= 0) {
        const nextStep = (next.routineStep + 1) % 4;
        const spec = desiredTargetFor(item, nextStep, wps, options);
        const route = buildRoute(next, next.zone, spec.wp, spec.zone, item.deptKey, wps);
        next.routineStep = nextStep;
        next.targetWp = spec.wp;
        next.targetZone = spec.zone;
        next.zone = route.length > 0 && spec.zone !== cur.zone ? "hallway" : cur.zone;
        next.activity = spec.activity;
        next.dwellMs = spec.dwellMs;
        next.path = route;
      }
    }

    return next;
  });
}

// What a walker looks like at a moment, beyond where it is: a render is needed only when this changes.
export const walkerFrameKey = (w: WalkerState): string => `${w.id}:${w.walking ? 1 : 0}${w.facing}${w.stride}${w.activity}${w.zone}${w.path.length > 0 ? 1 : 0}`;
