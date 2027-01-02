// THE MISSION: what a person wants done -- its goal, the inputs it may use, what must be handed in, how it is judged,
// its deadline and who accepts it. Its assignments carry the responsibility; the mission is completed only when the
// required results were accepted, and cancelled or failed only by a valid decision.
//
// (0.8.2) It keeps where it came from (domain/origin.ts), and its completion is ONE fact: MissionCompleted, raised in the
// transaction that accepted its root assignment's hand-in -- naming that hand-in (its id, revision and digest), who
// accepted it, and the origin and template it was made from -- for whatever acts on an accepted outcome.
//
// (0.8.2) A mission given from a CEO's plan of several departments keeps the plan the owner confirmed (`delegation`): its
// root gives parts only to those departments (domain/authority.ts). It is fixed when the mission is made.
//
// (0.9.0) One about something nobody here has approved is `confined`: what its work may have is less, for every employee who
// has part in it, whatever their own standing gives them. That is fixed when it is made, too.
//
// (0.9.1) One an employee began by itself keeps how long an attempt of it may take (`runCeiling`), as its responsibility said
// when it began -- and whether a person had marked that as critical: everything in it comes before everything else then. And
// what its employee has to show with each result (`shows`; contracts/verification.ts): null where nobody looks at a result
// before its owner does.
import type { AcceptanceMode, Confinement, Deliverable, EvidenceKind, MissionDelegation, MissionState, RunCeiling } from "@orbit-web/contracts";
import { AccountOwned, conflictWith, type OrbitId, type RaisedEvent } from "../../shared/domain.js";
import type { OriginRecord } from "./origin.js";

// The root's hand-in the owner accepted.
export interface AcceptedResult {
  assignmentId: string;
  handoffId: string;
  revision: number;
  digest: string;
  acceptedBy: string;
}

export interface MissionData {
  id: string;
  orbitId: OrbitId;
  title: string;
  goal: string;
  state: MissionState;
  createdBy: string;
  acceptanceMode: AcceptanceMode;
  acceptanceCriteria: string[];
  deliverables: Deliverable[];
  researchWorkspaceId: string | null;
  sourceRevisionIds: string[];
  deadline: string | null;
  priority: number;
  planRevision: number;
  origin: OriginRecord;
  delegation: MissionDelegation | null;
  confined: Confinement | null;
  runCeiling: Pick<RunCeiling, "timeoutMinutes"> | null;
  critical: boolean;
  shows: readonly EvidenceKind[] | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export class Mission extends AccountOwned {
  private readonly raised: RaisedEvent[] = [];

  private constructor(private d: MissionData) {
    super(d.orbitId);
  }

  static restore(d: MissionData): Mission {
    return new Mission({ ...d });
  }

  static create(o: Omit<MissionData, "state" | "planRevision" | "updatedAt" | "version" | "delegation" | "confined" | "runCeiling" | "critical" | "shows"> & { delegation?: MissionDelegation | null; confined?: Confinement | null; runCeiling?: MissionData["runCeiling"]; critical?: boolean; shows?: MissionData["shows"] }): Mission {
    const m = new Mission({ ...o, delegation: o.delegation ?? null, confined: o.confined ?? null, runCeiling: o.runCeiling ?? null, critical: o.critical === true, shows: o.shows ?? null, state: "open", planRevision: 1, updatedAt: o.createdAt, version: 0 });
    m.raise("MissionCreated", { title: o.title, deadline: o.deadline, scheduleId: o.origin.scheduleId, occurrenceId: o.origin.occurrenceId, originKind: o.origin.kind, templateId: o.origin.template?.id ?? null, templateRevision: o.origin.template?.revision ?? null });
    return m;
  }

  get data(): Readonly<MissionData> {
    return this.d;
  }

  get id(): string {
    return this.d.id;
  }

  pullEvents(): RaisedEvent[] {
    return this.raised.splice(0, this.raised.length);
  }

  // The root assignment's hand-in was accepted: the mission is done.
  complete(result: AcceptedResult, at: string): void {
    if (this.d.state !== "open") throw conflictWith("invalid_transition", `This mission is ${this.d.state}.`);
    const o = this.d.origin;
    this.raise("MissionCompleted", {
      rootAssignmentId: result.assignmentId,
      handoffId: result.handoffId,
      handoffRevision: result.revision,
      handoffDigest: result.digest,
      acceptedBy: result.acceptedBy,
      originKind: o.kind,
      originRef: o.ref,
      externalRef: o.externalRef,
      causalDepth: o.causalDepth,
      templateId: o.template?.id ?? null,
      templateRevision: o.template?.revision ?? null,
      scheduleId: o.scheduleId,
      occurrenceId: o.occurrenceId,
    });
    this.d = { ...this.d, state: "completed", updatedAt: at };
  }

  // A colleague's check of somebody's result is over once it says something of it: nobody accepts that, and nothing acts on it as
  // on an accepted outcome.
  conclude(at: string): void {
    if (this.d.state !== "open") throw conflictWith("invalid_transition", `This mission is ${this.d.state}.`);
    this.d = { ...this.d, state: "completed", updatedAt: at };
  }

  end(state: "cancelled" | "failed", at: string): void {
    if (this.d.state !== "open") return;
    this.d = { ...this.d, state, updatedAt: at };
  }

  private raise(type: RaisedEvent["type"], payload: RaisedEvent["payload"]): void {
    this.raised.push({ type, aggregateType: "mission", aggregateId: this.d.id, aggregateVersion: this.d.version + 1, missionId: this.d.id, payload });
  }
}
