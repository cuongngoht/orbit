// WHAT GIVING AN ITEM WOULD MEAN, worked out from everything it stands on as that is now (Orbit Today, F5). A preview shows it.
// The confirmation works it out again, in the transaction that makes the mission and with whoever receives it held, and goes
// on only when it is what was shown. One function for both: what a person confirms is what is made.
//
// What goes with the work is held to the RECEIVER's own access -- the employee who will read it, not the person who gives it,
// and not what the department may read in general. Nothing is read from a provider here: what had to be was read before.
import { Inject, Injectable } from "@nestjs/common";
import {
  ACCESS_CONNECTOR_LABELS,
  checkTemplateInput,
  type CreateMissionRequest,
  type ExpectedAssignee,
  type MissionRepositoryRequest,
  type MissionRepositoryView,
  type MissionTarget,
  type ResourceProfile,
  type TemplateInput,
  type TodayBasis,
  type TodayDelegationAsk,
  type TodayDelegationPreview,
  type TodaySharedField,
  type TodayTrouble,
} from "@orbit-web/contracts";
import { EffectiveAccessService, repositoryNamed, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { readsAt } from "../../../modules/employee-access/mission-repositories.js";
import { conflictWith, refused, unprocessable } from "../../shared/domain.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { MissionsService } from "../../work/application/missions.service.js";
import type { TemplatePin } from "../../work/domain/origin.js";
import { instantiate } from "../../work/domain/template.js";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import { AssignmentRepository, MissionRepository } from "../../work/infrastructure/repositories.js";
import { EmployeeEligibility, type Eligibility } from "../../workforce/application/eligibility.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import { localOf } from "../domain/day.js";
import { deadlineOf, factsGiven, filled, givenAs, inputOf, messagesGiven, placeTitle, type CompanyPlace, type SaidMessage } from "../domain/delegation.js";
import { itemKey } from "../domain/entry.js";
import { TodayLinkRepository, type KeptLink } from "../infrastructure/links.repository.js";
import type { ShownItem } from "./board.service.js";
import { isRegistered, mayRead, placeOfItem } from "./delegation-receivers.js";

export interface TermsAsked {
  item: ShownItem;
  ask: TodayDelegationAsk;
  // What was read before, from whoever has it: the messages chosen of a conversation; whether Orbit Web's own sign-in, which
  // makes the copies, reaches the repository the item is in.
  said: readonly SaidMessage[];
  reachable: boolean;
  now: number;
}

export interface Terms {
  // All that is shown of it, but for what speaks for its department.
  shown: Omit<TodayDelegationPreview, "fit">;
  // The mission as it is asked for, the input that goes with it, and the template revision it is made from (null: its words
  // are the person's own).
  mission: CreateMissionRequest;
  input: TemplateInput;
  template: TemplatePin | null;
  // The link of the mission this one follows.
  follows: string | null;
}

// The work before anybody receives it.
interface Work {
  mission: CreateMissionRequest;
  target: MissionTarget;
  template: { pin: TemplatePin; name: string; digest: string; fill: (own: readonly TodaySharedField[]) => TemplateInput; takes: (name: string) => boolean } | null;
  // What the person said of it: with a template, the revision and what they typed.
  said: unknown;
}

// Whoever receives it, and what they may read.
interface Receiver {
  shown: TodayDelegationPreview["receiver"];
  expected: ExpectedAssignee;
  el: Eligibility;
  map: AccessMap;
  limits: TodayDelegationPreview["limits"];
}

const NOTHING_HELD: AccessMap = { repositories: [], mcpServers: [], mailboxes: [], teams: [] };

@Injectable()
export class TodayDelegationTerms {
  constructor(
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(AssignmentRepository) private readonly assignments: AssignmentRepository,
    @Inject(MissionRepository) private readonly kept: MissionRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(TodayLinkRepository) private readonly links: TodayLinkRepository,
  ) {}

  // `hold`: who receives it is not to change before the caller's transaction ends.
  async of(orbitId: string, a: TermsAsked, hold: boolean): Promise<Terms> {
    const { record, preferences } = a.item;
    const { found } = record;
    const { timezone } = preferences;
    const standing = await this.links.standing(orbitId, found.id);
    const before = standing.find((l) => l.purpose === "delegation" && l.round === found.round.number) ?? null;
    if (before?.mission?.state === "open") throw conflictWith("already_delegated", `It was given already: "${before.mission.title}" is at work on it.`, { missionId: before.mission.id, title: before.mission.title });
    const work = a.ask.template === null ? ownWork(a, timezone) : await this.templateWork(orbitId, a.ask.template, a.now);
    const to = await this.receiver(orbitId, work.target, hold);
    const place = placeOfItem(a.item);
    const registered = place !== null && isRegistered(to.map.repositories.map((r) => r.entry), place);
    const reads = place !== null && mayRead(to.map, place);
    const own = whatGoes(a, to, place, { registered, reads });
    const input = work.template === null ? inputOf(own.fields) : work.template.fill(own.fields);
    const shared = givenAs(input);
    const takesNone = work.template !== null && own.withheld === null && !own.fields.some((f) => work.template?.takes(f.name));
    const copied = a.ask.copy ? copyOf(a, to, place) : NO_COPY;
    const copies = copied.asked.map((r, i) => ({ source: r.source, fullName: copied.names[i] as string, branch: r.branch }));
    const access = { place: place === null ? null : placeTitle(place), registered, reads, copies, notCopied: copied.why };
    const { title, goal, deliverables, acceptanceCriteria, deadline = null } = work.mission;
    const basis: TodayBasis = {
      // As its provider says it is, whatever of that goes along. Of a conversation, what is given is what was chosen in it:
      // that somebody wrote there since changes nothing of that.
      source: requestDigest({ item: found.id, round: found.round.number, ended: found.round.ended !== null, is: found.talk === null ? { revision: record.revision, facts: factsGiven(record, timezone) } : null }),
      shared: requestDigest(shared),
      receiver: requestDigest({ kind: work.target.kind, department: to.shown.department?.id ?? null, ...to.expected }),
      work: requestDigest(work.said),
      access: requestDigest(access),
      limits: requestDigest(to.limits),
      standing: requestDigest(standing.map(standsOf)),
    };
    return {
      shown: {
        key: itemKey(found.id),
        day: localOf(timezone, a.now).day,
        timezone,
        round: found.round.number,
        receiver: to.shown,
        starts: await this.starts(orbitId, to.el),
        work: { title: title ?? "", goal, deliverables, acceptanceCriteria, deadline },
        template: work.template === null ? null : { id: work.template.pin.id, name: work.template.name, revision: work.template.pin.revision },
        shared,
        withheld: takesNone ? { code: "no_field", message: "The template asks for nothing that is known of it." } : own.withheld,
        access,
        limits: to.limits,
        follows: before?.mission ? { missionId: before.mission.id, title: before.mission.title, state: before.mission.state } : null,
        checkedAt: a.said.length > 0 ? new Date(a.now).toISOString() : found.checkedAt,
        basis,
        asOf: new Date(a.now).toISOString(),
      },
      mission: { ...work.mission, expectedAssignee: to.expected, repositories: copied.asked },
      input,
      template: work.template?.pin ?? null,
      follows: before?.id ?? null,
    };
  }

  // A template's own words and receiver, as its revision in force has them: the one that was shown.
  private async templateWork(orbitId: string, asked: NonNullable<TodayDelegationAsk["template"]>, now: number): Promise<Work> {
    const t = await this.templates.get(orbitId, asked.id);
    if (t.state !== "active") throw conflictWith("template_retired", `The template "${t.name}" is retired: it makes no mission.`);
    if (t.revision !== asked.revision) throw conflictWith("template_changed", `The template "${t.name}" was changed since you read it: look at it again.`, { revision: t.revision });
    const { inputSchema: schema, target } = t.document;
    return {
      mission: instantiate(t.document, new Date(now).toISOString()),
      target,
      template: {
        pin: { id: t.id, revision: t.revision },
        name: t.name,
        digest: t.digest,
        takes: (name) => Object.hasOwn(schema.properties, name),
        fill: (own) => {
          const checked = checkTemplateInput(schema, filled(schema, asked.input, own));
          if (!checked.ok) throw unprocessable("input_invalid", `The template's fields are not filled in as it needs them: ${checked.errors.join("; ")}`, { errors: checked.errors });
          return checked.value;
        },
      },
      said: { template: t.id, revision: t.revision, digest: t.digest, input: asked.input },
    };
  }

  private async receiver(orbitId: string, target: MissionTarget, hold: boolean): Promise<Receiver> {
    if (hold) await this.org.slot(orbitId, target, true);
    const { responsible, code, reason } = await this.missions.preview(orbitId, target);
    if (responsible === null) throw code === "factory_transfer_required" ? refused(code, reason ?? "") : conflictWith(code ?? "not_working", reason ?? "", { target });
    const el = (await this.eligibility.of(orbitId, responsible.employeeId, hold)) as Eligibility;
    const { cpuMillis, memoryMiB, timeoutMinutes } = (await this.employees.resources(orbitId, el.employeeId, el.resourceRevision)) as ResourceProfile;
    const { runtime, model, effort } = el.execution;
    const department = target.kind === "department" ? { id: target.departmentId, name: responsible.departmentName ?? "" } : el.departmentId === null ? null : { id: el.departmentId, name: el.departmentName ?? "" };
    return {
      shown: { kind: target.kind, department, employee: { id: el.employeeId, name: el.name } },
      expected: { employeeId: responsible.employeeId, appointmentId: responsible.appointmentId, appointmentRevision: responsible.appointmentRevision },
      el,
      map: (await this.access.ofEmployee(orbitId, el.employeeId))?.map ?? NOTHING_HELD,
      limits: { runtime, model, effort, minutes: timeoutMinutes, cpuMillis, memoryMiB },
    };
  }

  // Whether it is taken up at once; else what is before it, or what keeps its receiver from work.
  private async starts(orbitId: string, el: Eligibility): Promise<TodayDelegationPreview["starts"]> {
    const held = await this.assignments.heldBy(orbitId, el.employeeId);
    const busy = held === null ? null : ((await this.kept.get(orbitId, held.data.missionId))?.data.title ?? "");
    return { now: held === null && el.eligible, behind: busy, notReady: el.eligible ? null : el.reason };
  }
}

const standsOf = (l: KeptLink): unknown => ({ id: l.id, mission: l.mission?.state ?? null, requirement: l.requirement?.state ?? null, order: l.orderId });

// The person's own words, for a department.
function ownWork({ ask, now }: TermsAsked, timezone: string): Work {
  const { departmentId, due, ...words } = ask.work as NonNullable<TodayDelegationAsk["work"]>;
  const target: MissionTarget = { kind: "department", departmentId };
  const said = { ...words, deadline: deadlineOf(due, timezone, now) };
  return { mission: { ...said, target, whenBusy: "enqueue", acceptanceMode: "owner_review" }, target, template: null, said };
}

// What of the item goes with it: nothing, unless the person lets it and its receiver may read the place it is in. Of a
// conversation, which is nobody's to read but its person's: what they chose.
function whatGoes(a: TermsAsked, to: Receiver, place: CompanyPlace | null, { registered, reads }: { registered: boolean; reads: boolean }): { fields: TodaySharedField[]; withheld: TodayTrouble | null } {
  const { record, preferences } = a.item;
  const nothing = (code: string, message: string) => ({ fields: [], withheld: { code, message } });
  if (!a.ask.share) return nothing("turned_off", "You chose that nothing of it goes with the work.");
  if (place === null) return a.said.length === 0 ? nothing("no_message", "No message of the conversation goes with it: choose those that say what it is about.") : { fields: messagesGiven(record.found.provider, a.said, preferences.timezone), withheld: null };
  if (!registered) return nothing("not_registered", `The company has not registered ${placeTitle(place)}, so nobody in it may read it: register it in Company settings → Repositories, or say in your own words what it is about.`);
  if (!reads) return nothing("not_readable", `${to.el.name} may not read ${placeTitle(place)}: change that on their department's Access page, or say in your own words what it is about.`);
  return { fields: factsGiven(record, preferences.timezone), withheld: null };
}

interface Copied {
  asked: MissionRepositoryRequest[];
  names: MissionRepositoryView["fullName"][];
  why: TodayTrouble | null;
}

const NO_COPY: Copied = { asked: [], names: [], why: null };

// The copy of the repository it is in: of a pull request, at the branch it goes into -- never the code it proposes.
function copyOf(a: TermsAsked, to: Receiver, place: CompanyPlace | null): Copied {
  const none = (code: string, message: string): Copied => ({ ...NO_COPY, why: { code, message } });
  if (place?.name === undefined) return none("no_repository", "It is in no one repository: there is none to copy.");
  const held = repositoryNamed(to.map, place.connector, { owner: place.owner, project: place.project, name: place.name });
  if (held === null) return none("not_registered", `The company has not registered ${placeTitle(place)}: no copy of it can be brought along.`);
  const { entry } = held;
  const branch = a.item.record.baseRef;
  if (!readsAt(to.map, entry.id, branch ?? entry.defaultBranch)) return none("not_readable", `${to.el.name} may not read ${branch ?? entry.defaultBranch ?? "the default branch"} of ${entry.fullName}: no copy of it is brought along.`);
  if (!a.reachable) return none("not_reachable", `Orbit Web's own sign-in at ${ACCESS_CONNECTOR_LABELS[entry.source]} (Settings → Connectors) does not reach ${entry.fullName}: no copy of it can be brought along.`);
  return { asked: [{ source: entry.source, id: entry.externalId, branch }], names: [entry.fullName], why: null };
}
