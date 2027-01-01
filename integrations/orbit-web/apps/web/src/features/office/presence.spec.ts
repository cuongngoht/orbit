// ONE VOCABULARY FOR WHAT AN EMPLOYEE IS DOING (0.8.2): what every Office surface says is derived here from the operational
// status the API read from records -- executing only with a live run, every wait with its reason and who must act, and
// only the owner's waits as the owner's to act on.
import { OPERATIONAL_STATES, RESPONSIBLE_KINDS, WAIT_REASONS, type ActivityKind, type EmployeeCard, type OperationalStatus, type Responsible, type WaitReason } from "@orbit-web/contracts";
import { describe, expect, test } from "vitest";
import { employeeCard } from "../../testing/officeFixtures";
import { deskPoseOf, needsAttention, presenceOf, presenceSentence, stateWord } from "./presence";

const SINCE = "2026-11-21T08:00:00.000Z";
const base = { part: false, queue: { claimable: 0, gated: 0 } };

const waiting = (reason: WaitReason, responsible: Responsible, detail: string | null = null): EmployeeCard =>
  employeeCard({ operational: { ...base, state: "waiting", activity: null, waiting: { reason, responsible, since: SINCE, detail } } as OperationalStatus });


const owner: Responsible = { kind: "owner", decisionId: null };
const lead: Responsible = { kind: "employee", employeeId: "e1000000-0000-4000-8000-000000000009", name: "Minh" };

describe("presence: what an employee is doing, from its operational status", () => {
  test("each state has one word, and every wait reason a sentence of its own", () => {
    expect(OPERATIONAL_STATES.map(stateWord)).toEqual(["Executing", "Waiting", "Available", "Not ready"]);
    const labels = WAIT_REASONS.map((r) => presenceOf(waiting(r, owner)).label);
    expect(new Set(labels).size).toBe(WAIT_REASONS.length);
    for (const label of labels) expect(label).not.toMatch(/^office\./);
  });

  test("executing is a live run and nothing else: what the run is, and since when it started", () => {
    const run = (kind: ActivityKind) =>
      presenceOf(employeeCard({ operational: { ...base, state: "executing", activity: { kind, runId: "c2000000-0000-4000-8000-000000000001", since: SINCE }, waiting: null } }));
    expect(run("work")).toMatchObject({ kind: "executing", word: "Executing", label: "Executing its work", since: SINCE, ownerActs: false, who: null });
    expect(run("review").label).toBe("Reviewing its team's parts");
    expect(run("answer").label).toBe("Answering its team");
    expect(run("conversation").label).toBe("Answering in CEO Chat");
    expect(run("reading").label).toBe("Reading what was found");
    // Holding work is not executing it: an assignment held with no live run is a wait, with its reason.
    const held = waiting("between_attempts", { kind: "orbit" });
    expect(held.holding).toBeNull();
    expect(presenceOf(held)).toMatchObject({ kind: "waiting", label: "Its next attempt is being started", who: "Orbit", ownerActs: false });
  });

  test("a wait names who must act, and only the owner's waits are the owner's to act on", () => {
    expect(presenceSentence(presenceOf(waiting("manager_review", lead)))).toBe("Waiting for its lead's review (Minh)");
    expect(presenceSentence(presenceOf(waiting("subordinates", { kind: "team", employees: [{ employeeId: "e1", name: "Lan" }, { employeeId: "e2", name: "Oanh" }] })))).toBe("Waiting for its team (Lan, Oanh)");
    expect(presenceSentence(presenceOf(waiting("subordinates", { kind: "team", employees: [] })))).toBe("Waiting for its team");
    expect(presenceSentence(presenceOf(waiting("queued_admission", { kind: "capacity", code: null })))).toBe("Waiting for an execution slot");
    expect(presenceSentence(presenceOf(waiting("information_owner", owner)))).toBe("Waiting for your answer");
    for (const kind of RESPONSIBLE_KINDS) {
      const responsible: Responsible = kind === "owner" ? owner : kind === "employee" ? lead : kind === "team" ? { kind: "team", employees: [] } : kind === "capacity" ? { kind: "capacity", code: null } : { kind: "orbit" };
      expect(presenceOf(waiting("between_attempts", responsible)).ownerActs).toBe(kind === "owner");
    }
  });

  test("attention is what the owner must act on: a decision or answer of theirs, a failure, work that cannot start, an employee not ready -- never a colleague's review, capacity, Orbit, or a pause the owner chose", () => {
    expect(needsAttention(waiting("owner_acceptance", owner))).toBe(true);
    expect(needsAttention(waiting("information_owner", owner))).toBe(true);
    expect(needsAttention(waiting("failed_attempt", owner))).toBe(true);
    expect(needsAttention(waiting("unschedulable", owner))).toBe(true);
    // Accepted work its desk could not take: the owner's to publish or let go; while Orbit publishes it, nobody's.
    expect(needsAttention(waiting("desk_publication", owner))).toBe(true);
    expect(presenceSentence(presenceOf(waiting("desk_publication", owner)))).toBe("Waiting for accepted work to reach its desk");
    expect(needsAttention(waiting("desk_publication", { kind: "orbit" }))).toBe(false);
    expect(needsAttention(employeeCard({ workLabel: "not_ready", notReadyReason: "its connection is signed out" }))).toBe(true);
    expect(needsAttention(employeeCard({ connectionWarning: "Its connection needs to sign in again." }))).toBe(true);
    expect(needsAttention(waiting("manager_review", lead))).toBe(false);
    expect(needsAttention(waiting("subordinates", { kind: "team", employees: [] }))).toBe(false);
    expect(needsAttention(waiting("queued_admission", { kind: "capacity", code: null }))).toBe(false);
    expect(needsAttention(waiting("recovering", { kind: "orbit" }))).toBe(false);
    expect(needsAttention(waiting("paused", owner))).toBe(false);
    expect(needsAttention(waiting("suspended", owner))).toBe(false);
    expect(needsAttention(employeeCard())).toBe(false);
  });

  test("the floor's pose is the same state: never 'working' without a run, and a pause or suspension rests", () => {
    expect(deskPoseOf(presenceOf(employeeCard({ workLabel: "working" })))).toBe("working");
    expect(deskPoseOf(presenceOf(employeeCard()))).toBe("ready");
    expect(deskPoseOf(presenceOf(employeeCard({ workLabel: "not_ready" })))).toBe("offline");
    expect(deskPoseOf(presenceOf(waiting("between_attempts", { kind: "orbit" })))).toBe("waiting");
    expect(deskPoseOf(presenceOf(waiting("owner_acceptance", owner)))).toBe("waiting");
    expect(deskPoseOf(presenceOf(waiting("paused", owner)))).toBe("paused");
    expect(deskPoseOf(presenceOf(waiting("suspended", owner)))).toBe("paused");
  });

  test("not ready says why, in the engine's words", () => {
    const p = presenceOf(employeeCard({ workLabel: "not_ready", notReadyReason: "its connection is signed out" }));
    expect(p).toMatchObject({ kind: "not_ready", tone: "danger", since: null });
    expect(presenceSentence(p)).toBe("Not ready: its connection is signed out");
  });
});
