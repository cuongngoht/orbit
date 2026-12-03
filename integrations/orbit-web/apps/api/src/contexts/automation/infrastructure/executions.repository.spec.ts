// An execution's view says when what it says last moved -- the execution's row, or the work that carries it out (a
// retry moves only the work): a page that keeps the newer of two copies of a record never keeps one read before it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { viewOf, type DispatchWork } from "./executions.repository.js";

const row = {
  id: "e1000000-0000-4000-8000-000000000001",
  rule_id: "r1000000-0000-4000-8000-000000000001",
  rule_revision: 2,
  rule_name: "Severe tickets",
  incoming_event_id: "e5000000-0000-4000-8000-000000000001",
  event_type: "ticket.created",
  source_id: "s1000000-0000-4000-8000-000000000001",
  source_name: "Help desk hook",
  grant_id: "g1000000-0000-4000-8000-000000000001",
  grant_name: "Help desk work",
  template_id: "t1000000-0000-4000-8000-000000000001",
  template_revision: 1,
  department_id: null,
  causal_depth: 0,
  input: null,
  state: "pending",
  mission_id: null,
  approval_id: null,
  decision_id: null,
  reason_code: null,
  reason: null,
  decided_at: null,
  created_at: new Date("2026-11-20T09:00:00.000Z"),
  updated_at: new Date("2026-11-20T09:00:00.000Z"),
  version: 1,
};

const work = (state: string, updatedAt: string): DispatchWork => ({ id: "j1", state, attempts: state === "dead" ? 8 : 0, lastError: "the database was away", updatedAt });

test("the view's time is the later of the execution's and its work's, and the work is shown without its own time", () => {
  const dead = viewOf(row, work("dead", "2026-11-20T09:30:00.000Z"));
  const retried = viewOf(row, work("ready", "2026-11-20T10:00:00.000Z"));
  assert.equal(dead.updatedAt, "2026-11-20T09:30:00.000Z");
  assert.equal(retried.updatedAt, "2026-11-20T10:00:00.000Z");
  assert.ok(retried.updatedAt > dead.updatedAt);
  assert.deepEqual(retried.job, { id: "j1", state: "ready", attempts: 0, lastError: "the database was away" });
  // Work last moved before the execution did: the execution's own time.
  assert.equal(viewOf({ ...row, updated_at: new Date("2026-11-20T11:00:00.000Z") }, work("ready", "2026-11-20T10:00:00.000Z")).updatedAt, "2026-11-20T11:00:00.000Z");
  // Decided, no work shown: the execution's own time.
  const decided = viewOf({ ...row, state: "started" }, null);
  assert.deepEqual([decided.job, decided.updatedAt], [null, "2026-11-20T09:00:00.000Z"]);
});
