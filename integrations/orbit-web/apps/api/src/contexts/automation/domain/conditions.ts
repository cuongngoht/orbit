// WHETHER AN EVENT SAYS WHAT A RULE ASKS (pure). A rule's conditions are a finite vocabulary (contracts: CONDITION_OPS)
// over an event's projected fields, grouped by `all` and `any` a few deep. The dispatcher and a simulation evaluate them
// the same way, and both keep a trace of every condition: what it asked, what the event said, whether it held.
//
//   - A condition on a field the event lacks, or holds null for, does not hold. Only `exists: false` does, so a rule
//     never fires on an event that does not say what it is about (`neq` included).
//   - eq, neq, in, startsWith, gt and lt ask about one value. On a field that is a list they do not hold; `contains` is
//     the condition for a list.
//   - Values are compared as they are: the text "42" is not the number 42, and "Bug" is not "bug".
//   - An empty `all` holds; an empty `any` does not.
import type { ConditionGroup, ConditionNode, ConditionTrace, EventProjection, FieldCondition, ProjectedScalar, ProjectedValue } from "@orbit-web/contracts";
import { fieldOf } from "./projection.js";

const isGroup = (n: ConditionNode): n is ConditionGroup => Object.hasOwn(n, "all") || Object.hasOwn(n, "any");

// Whether one value a condition names holds of the event's value: a scalar (never a list).
function holdsOfScalar(op: Exclude<FieldCondition["op"], "exists" | "contains">, actual: ProjectedScalar, value: FieldCondition["value"]): boolean {
  switch (op) {
    case "eq":
      return actual === value;
    case "neq":
      return actual !== value;
    case "in":
      return Array.isArray(value) && value.some((v) => v === actual);
    case "startsWith":
      return typeof actual === "string" && typeof value === "string" && actual.startsWith(value);
    case "gt":
      return typeof actual === "number" && typeof value === "number" && actual > value;
    case "lt":
      return typeof actual === "number" && typeof value === "number" && actual < value;
  }
}

function holds(c: FieldCondition, actual: ProjectedValue | undefined): boolean {
  const present = actual !== undefined && actual !== null;
  if (c.op === "exists") return present === (c.value !== false);
  if (!present) return false;
  if (c.op === "contains") {
    if (Array.isArray(actual)) return actual.some((v) => v !== null && v === c.value);
    return typeof actual === "string" && typeof c.value === "string" && actual.includes(c.value);
  }
  return !Array.isArray(actual) && holdsOfScalar(c.op, actual, c.value);
}

function evaluateNode(n: ConditionNode, p: EventProjection, trace: ConditionTrace[]): boolean {
  if (isGroup(n)) {
    // Every condition is evaluated and traced, whatever an earlier one decided: a simulation shows them all.
    const children = "all" in n ? n.all : n.any;
    const results = children.map((child) => evaluateNode(child, p, trace));
    return "all" in n ? results.every(Boolean) : results.some(Boolean);
  }
  const actual = fieldOf(p, n.field);
  const held = holds(n, actual);
  trace.push({ field: n.field, op: n.op, value: n.value, actual: actual ?? null, present: actual !== undefined, holds: held });
  return held;
}

export function evaluateConditions(group: ConditionGroup, projection: EventProjection): { holds: boolean; trace: ConditionTrace[] } {
  const trace: ConditionTrace[] = [];
  const result = evaluateNode(group, projection, trace);
  return { holds: result, trace };
}
