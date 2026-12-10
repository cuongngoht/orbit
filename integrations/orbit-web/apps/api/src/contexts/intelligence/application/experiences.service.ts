// OWNER INSPECTION AND MODERATION OF EMPLOYEE EXPERIENCE (0.8.2, P6-4):
//   - List one employee's notes (filtered by state, kind, text, paginated) with per-state counts;
//   - Read one note's full content, evidence, live grant status and immutable state history;
//   - Quarantine an active/published note (removed from desk, no longer recalled);
//   - Retire an accepted/published/active/quarantined note permanently (desk file removed);
//   - Restore a quarantined note back to accepted ONLY while its employee is employed, its desk is neither frozen nor
//     deleted, and every grant it rests on still stands -- from accepted, experience.publish re-runs policy and
//     digest-verified desk publication.
// Every mutation is person-only, holds If-Match optimistic concurrency, records on the audit chain, and emits
// office.changed on the intelligence area.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkExperienceAction,
  EXPERIENCE_KINDS,
  EXPERIENCE_STATES,
  isWorkforceId,
  type ExperienceDetail,
  type ExperienceKind,
  type ExperiencePage,
  type ExperienceState,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";
import { conflictWith, invalid, missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  canQuarantine,
  canRetire,
  checkRestore,
  ownerQuarantineReason,
  ownerRestoreReason,
  ownerRetireReason,
} from "../domain/lifecycle.js";
import { ExperienceRepository } from "../infrastructure/experiences.repository.js";
import { ExperienceGrants } from "./experience-grants.js";
import { ExperiencePublisher } from "./experience-publisher.js";

const EXPERIENCE = "Experience";
const EMPLOYEE = "Employee";

function kindFilter(v: unknown): ExperienceKind | null {
  if (v === undefined || v === null || v === "") return null;
  const kind = String(v);
  if (!(EXPERIENCE_KINDS as readonly string[]).includes(kind)) throw invalid("invalid_request", `kind must be one of ${EXPERIENCE_KINDS.join(", ")}`);
  return kind as ExperienceKind;
}

function queryFilter(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const q = String(v).trim();
  return q.length === 0 ? null : q.slice(0, 120);
}

@Injectable()
export class ExperiencesService {
  constructor(
    @Inject(ExperienceRepository) private readonly experiences: ExperienceRepository,
    @Inject(ExperienceGrants) private readonly grants: ExperienceGrants,
    @Inject(ExperiencePublisher) private readonly publisher: ExperiencePublisher,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async page(orbitId: string, employeeId: string, q: Record<string, unknown>): Promise<ExperiencePage> {
    if (!isWorkforceId(employeeId) || !(await this.experiences.employeeExists(orbitId, employeeId))) throw missing(EMPLOYEE);
    const state = stateFilter<ExperienceState>(q.state, EXPERIENCE_STATES);
    const kind = kindFilter(q.kind);
    const text = queryFilter(q.q);
    const paging = pageOf(q);
    const { rows, more, counts } = await this.experiences.page(orbitId, employeeId, { state, kind, q: text }, paging);
    const last = rows.at(-1);
    return {
      items: rows,
      counts,
      nextCursor: nextCursorOf(more, last === undefined ? undefined : { at: last.updatedAt, id: last.id }),
    };
  }

  async detail(orbitId: string, id: string): Promise<ExperienceDetail> {
    const found = isWorkforceId(id) ? await this.experiences.detail(orbitId, id) : null;
    if (found === null) throw missing(EXPERIENCE);
    const ungrantedDependencies = await this.grants.ungranted(orbitId, found.summary.employeeId, found.summary.dependencies);
    return {
      experience: found.summary,
      content: found.content,
      body: found.body,
      evidence: found.evidence,
      ungrantedDependencies,
      history: found.history,
    };
  }

  async quarantine(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ExperienceDetail> {
    const req = accepted(checkExperienceAction(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "experience.quarantine", id, async () => {
      assertPerson(actor, "quarantines an employee's note");
      if (!isWorkforceId(id)) throw missing(EXPERIENCE);
      const owner = await this.experiences.ownerOf(orbitId, id);
      if (owner === null) throw missing(EXPERIENCE);
      await this.governance.holdChain(actor);
      await this.experiences.lockName(orbitId, owner.employeeId, owner.name);
      const note = await this.experiences.toKeep(orbitId, id);
      if (note === null) throw missing(EXPERIENCE);
      if (note.version !== expectedVersion) throw stale("This note changed since you read it: load the latest.", { version: note.version });
      if (!canQuarantine(note.state)) throw conflictWith("experience_not_quarantinable", `Only an active or publishing note can be quarantined (this note is ${note.state}).`);
      await this.governance.authorize(actor, "employee.desk.clean", `employee:${note.employeeId}`, { employee: note.employeeId });
      const at = new Date();
      const v = await this.experiences.move(orbitId, id, ["published", "active"], "quarantined", ownerQuarantineReason(req.reason), actor.command.actor, null, at);
      if (v === null) throw stale("This note changed meanwhile: load the latest.");
      await this.publisher.removeFor(orbitId, id, v);
      await this.outbox.touched(orbitId, ["intelligence"]);
      await this.governance.recorded(actor, "experience.quarantine", "experience", id, v, req.reason);
    });
    return this.detail(orbitId, id);
  }

  async retire(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ExperienceDetail> {
    const req = accepted(checkExperienceAction(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "experience.retire", id, async () => {
      assertPerson(actor, "retires an employee's note");
      if (!isWorkforceId(id)) throw missing(EXPERIENCE);
      const owner = await this.experiences.ownerOf(orbitId, id);
      if (owner === null) throw missing(EXPERIENCE);
      await this.governance.holdChain(actor);
      await this.experiences.lockName(orbitId, owner.employeeId, owner.name);
      const note = await this.experiences.toKeep(orbitId, id);
      if (note === null) throw missing(EXPERIENCE);
      if (note.version !== expectedVersion) throw stale("This note changed since you read it: load the latest.", { version: note.version });
      if (!canRetire(note.state)) throw conflictWith("experience_not_retirable", `This note cannot be retired from state ${note.state}.`);
      await this.governance.authorize(actor, "employee.desk.clean", `employee:${note.employeeId}`, { employee: note.employeeId });
      const at = new Date();
      const v = await this.experiences.move(orbitId, id, ["accepted", "published", "active", "quarantined"], "retired", ownerRetireReason(req.reason), actor.command.actor, null, at);
      if (v === null) throw stale("This note changed meanwhile: load the latest.");
      await this.publisher.removeFor(orbitId, id, v);
      await this.outbox.touched(orbitId, ["intelligence"]);
      await this.governance.recorded(actor, "experience.retire", "experience", id, v, req.reason);
    });
    return this.detail(orbitId, id);
  }

  async restore(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ExperienceDetail> {
    const req = accepted(checkExperienceAction(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "experience.restore", id, async () => {
      assertPerson(actor, "restores an employee's note");
      if (!isWorkforceId(id)) throw missing(EXPERIENCE);
      const owner = await this.experiences.ownerOf(orbitId, id);
      if (owner === null) throw missing(EXPERIENCE);
      await this.governance.holdChain(actor);
      await this.experiences.lockName(orbitId, owner.employeeId, owner.name);
      const note = await this.experiences.toKeep(orbitId, id);
      if (note === null) throw missing(EXPERIENCE);
      if (note.version !== expectedVersion) throw stale("This note changed since you read it: load the latest.", { version: note.version });
      const ungranted = await this.grants.ungranted(orbitId, note.employeeId, note.dependencies);
      const checked = checkRestore({ state: note.state, employment: note.employment, sandbox: note.sandbox, ungranted });
      if (!checked.ok) throw conflictWith(checked.code, checked.message, ungranted.length > 0 ? { ungrantedDependencies: ungranted } : undefined);
      await this.governance.authorize(actor, "intelligence.promote", `experience:${note.id}`, { employee: note.employeeId, experience: note.id, contentDigest: note.digest ?? "" });
      const at = new Date();
      const v = await this.experiences.move(orbitId, id, ["quarantined"], "accepted", ownerRestoreReason(req.reason), actor.command.actor, null, at);
      if (v === null) throw stale("This note changed meanwhile: load the latest.");
      await this.publisher.accepted(orbitId, id, v);
      await this.outbox.touched(orbitId, ["intelligence"]);
      await this.governance.recorded(actor, "experience.restore", "experience", id, v, req.reason);
    });
    return this.detail(orbitId, id);
  }
}
