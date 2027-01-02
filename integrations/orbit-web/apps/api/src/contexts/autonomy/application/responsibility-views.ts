// RESPONSIBILITIES, READ (0.9.1, ADR 0069): what each says and how it stands now, what it rests on, what its work could
// reach, and what switching it on would do. Everything is worked out when it is asked for, from what is there then, and
// nothing here writes.
import { Inject, Injectable } from "@nestjs/common";
import {
  AUTONOMY_ACTIVITY_FILTERS, checkPreviewResponsibility, isWorkforceId,
  type AccessResourceKind, type AutonomyMode, type AutonomyOccurrencePage, type ResponsibilityAccess, type ResponsibilityDependencies, type ResponsibilityDocument, type ResponsibilityGrantView, type ResponsibilityHistory, type ResponsibilityList,
  type ResponsibilityPreview, type ResponsibilityProblem, type ResponsibilityResources, type ResponsibilityView,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { EffectiveAccessService, viewsOf, type AccessMap } from "../../../modules/employee-access/effective-access.service.js";
import { pageOf, stateFilter } from "../../shared/application/paging.js";
import { invalid, missing } from "../../shared/domain.js";
import { standingOf } from "../domain/profile.js";
import { shareTheirWork } from "../domain/purpose.js";
import { changedParts, covers, responsibilityStanding, type Responsibility } from "../domain/responsibility.js";
import { dayBegan } from "../domain/working-time.js";
import { AutonomyReader, type ResponsibilityFacts } from "../infrastructure/autonomy.reader.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository, type Authorization } from "../infrastructure/responsibilities.repository.js";
import { SourceReadsRepository } from "../infrastructure/source-reads.repository.js";
import { digestOf, purposeNameOf } from "./digest.js";
import { EmployeePolicy, NOTHING_HELD } from "./employee-policy.js";
import { ResponsibilityFitness, type TakenAs } from "./fitness.service.js";
import { Leads } from "./leads.js";

const grantViewOf = (a: Authorization): ResponsibilityGrantView => ({
  id: a.id, once: a.once, revision: a.revision, actions: a.actions, resources: a.scope.resources, sources: a.scope.sources, grantedBy: a.grantedBy, grantedAt: a.grantedAt, expiresAt: a.expiresAt, endedAt: a.endedAt, endedBy: a.endedBy, endReason: a.endReason,
});

// Of what an employee holds, what a responsibility names.
const named = (m: AccessMap, r: ResponsibilityResources): AccessMap => ({
  repositories: m.repositories.filter((x) => r.repositories.includes(x.entry.id)),
  mcpServers: m.mcpServers.filter((x) => r.mcpServers.includes(x.server.id)),
  mailboxes: m.mailboxes.filter((x) => r.mailboxes.includes(x.connection.id)),
  teams: m.teams.filter((x) => r.teamsAccounts.includes(x.connection.id)),
  databases: (m.databases ?? []).filter((x) => r.databases.includes(x.database.id)),
});
const KINDS: Record<Exclude<keyof ResponsibilityResources, "recipients" | "departments">, AccessResourceKind> = { repositories: "repository", mcpServers: "mcp_server", databases: "database", mailboxes: "mailbox", teamsAccounts: "teams_account" };

// How many others that do the same are named.
const NAMED = 3;
const NOTHING_YET: ResponsibilityFacts = { use: { startedToday: 0, atWork: 0, resultsWaiting: 0, started: 0 }, last: null };

@Injectable()
export class ResponsibilityViews {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(ResponsibilityFitness) private readonly fitness: ResponsibilityFitness,
    @Inject(EmployeePolicy) private readonly policy: EmployeePolicy,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(Leads) private readonly leads: Leads,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async known(orbitId: string, id: string): Promise<Responsibility> {
    const r = isWorkforceId(id) ? await this.responsibilities.get(orbitId, id) : null;
    if (r === null) throw missing("Responsibility");
    return r;
  }

  async employee(orbitId: string, id: string): Promise<EmployeeOfProfile> {
    const e = isWorkforceId(id) ? await this.profiles.employee(orbitId, id) : null;
    if (e === null) throw missing("Employee");
    return e;
  }

  async view(orbitId: string, id: string): Promise<ResponsibilityView> {
    return (await this.of(orbitId, [await this.known(orbitId, id)]))[0] as ResponsibilityView;
  }

  // What an employee looks after, or (`state=retired`) what of it is over.
  async list(orbitId: string, employeeId: string, q: Record<string, unknown>): Promise<ResponsibilityList> {
    if (q.state !== undefined && q.state !== "retired") throw invalid("invalid_state", "state is retired, or left out.");
    const e = await this.employee(orbitId, employeeId);
    const [rows, counts] = await Promise.all([this.responsibilities.ofEmployee(orbitId, e.id, { retired: q.state === "retired" }), this.responsibilities.counts(orbitId, e.id)]);
    return { employeeId: e.id, items: await this.of(orbitId, rows), retired: counts.retired };
  }

  // How each of these stands, as of now.
  async of(orbitId: string, rows: readonly Responsibility[]): Promise<ResponsibilityView[]> {
    if (rows.length === 0) return [];
    const now = this.clock.now().getTime();
    const whose = [...new Set(rows.map((r) => r.employeeId))];
    const ids = rows.map((r) => r.id);
    const [employees, profiles, stop, zone, grants, reads] = await Promise.all([
      this.profiles.employees(orbitId, whose), this.profiles.all(orbitId, whose), this.profiles.stop(orbitId), this.profiles.accountZone(orbitId), this.responsibilities.inForce(orbitId, ids), this.reads.of(orbitId, ids),
    ]);
    const of = new Map(employees.map((e) => {
      const p = profiles.get(e.id) ?? null;
      return [e.id, { e, standing: standingOf(p, e, stop.since !== null, now), dayBegan: new Date(dayBegan(p?.settings.timezone ?? zone, now)).toISOString() }];
    }));
    const facts = await this.reader.ofResponsibilities(orbitId, rows.map((r) => ({ id: r.id, dayBegan: (of.get(r.employeeId) as { dayBegan: string }).dayBegan })));
    return rows.map((r) => {
      const { e, standing } = of.get(r.employeeId) as NonNullable<ReturnType<typeof of.get>>;
      const { use, last } = facts.get(r.id) ?? NOTHING_YET;
      const grant = grants.get(r.id) ?? null;
      const granted = covers(grant, r.digest, now);
      // (Of one that is off nothing is read, and so nothing fails.)
      const sources = r.state === "enabled" || r.state === "paused" ? (reads.get(r.id) ?? []).map(({ source, readAt, failing, missing }) => ({ source, readAt, failing, missing })) : [];
      return {
        id: r.id, employeeId: e.id, employeeName: e.name, state: r.state,
        standing: responsibilityStanding(r, standing, { ...use, granted, failing: sources.some((x) => x.failing !== null) }, now),
        pause: r.pause, revision: r.revision, document: r.document, digest: r.digest, grant: grant === null ? null : grantViewOf(grant),
        nextLookAt: standing.state === "off" || standing.state === "stopped" || standing.state === "expired" ? null : r.nextLookAt, lookedAt: r.lookedAt,
        sources, use, last,
        copiedFrom: r.copiedFrom, template: r.template, createdBy: r.createdBy, createdAt: r.createdAt, updatedBy: r.updatedBy, updatedAt: r.updatedAt, version: r.version,
      };
    });
  }

  // What it said and whose it was, and every yes it was given, newest first.
  async history(orbitId: string, id: string): Promise<ResponsibilityHistory> {
    const r = await this.known(orbitId, id);
    const [revisions, grants] = await Promise.all([this.responsibilities.revisions(orbitId, r.id), this.responsibilities.authorizations(orbitId, r.id)]);
    const names = new Map((await this.profiles.employees(orbitId, [...new Set(revisions.map((x) => x.employeeId))])).map((e) => [e.id, e.name]));
    return {
      responsibilityId: r.id,
      revisions: revisions.map(({ by, at, ...x }) => ({ ...x, employeeName: names.get(x.employeeId) ?? "", createdBy: by, createdAt: at })),
      grants: grants.map(grantViewOf),
    };
  }

  async activity(orbitId: string, id: string, q: Record<string, unknown>): Promise<AutonomyOccurrencePage> {
    const r = await this.known(orbitId, id);
    const state = stateFilter(q.state, AUTONOMY_ACTIVITY_FILTERS);
    const asOf = this.clock.now().toISOString();
    return { ...(await this.reader.occurrences(orbitId, { responsibilityId: r.id, state }, pageOf(q))), asOf };
  }

  async dependencies(orbitId: string, id: string): Promise<ResponsibilityDependencies> {
    const r = await this.known(orbitId, id);
    const { uses } = await this.fitness.of(orbitId, await this.employee(orbitId, r.employeeId), r.document, await this.started(orbitId, r.id));
    return { responsibilityId: r.id, revision: r.revision, uses };
  }

  // What its work could reach now, of what it names: the same answers it would get, asked without deciding.
  async effective(orbitId: string, id: string): Promise<ResponsibilityAccess> {
    const r = await this.known(orbitId, id);
    const e = await this.employee(orbitId, r.employeeId);
    const [profile, grant] = await Promise.all([this.profiles.get(orbitId, e.id), this.responsibilities.authorization(orbitId, r.id)]);
    const mode = profile?.enabled === true ? profile.settings.mode : null;
    return { responsibilityId: r.id, employeeId: e.id, revision: r.revision, mode, granted: covers(grant, r.digest, this.clock.now().getTime()), ...(await this.accessOf(orbitId, e, r.document, mode)) };
  }

  // The same of what a document names, kept or not, in the mode its employee has or would have.
  async accessOf(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, mode: AutonomyMode | null): Promise<Omit<ResponsibilityAccess, "responsibilityId" | "employeeId" | "revision" | "mode" | "granted">> {
    const { departments, recipients } = d.resources;
    const [resolved, begins, led] = await Promise.all([this.access.ofEmployee(orbitId, e.id), this.policy.begins(orbitId, e), this.leads.of(orbitId, e.id, departments)]);
    const gets = new Map(led.map((x) => [x.id, { name: x.name, people: x.factory || !x.theirs ? 0 : x.people }]));
    const map = named(resolved?.map ?? NOTHING_HELD, d.resources);
    const resources = viewsOf(map);
    const there = new Set(resources.map((x) => x.resourceId));
    return {
      begins,
      actions: await this.policy.actions(orbitId, e, map, [...gets.values()].some((x) => x.people > 0), mode, d.actions),
      resources,
      gone: (Object.keys(KINDS) as (keyof typeof KINDS)[]).flatMap((k) => d.resources[k].filter((x) => !there.has(x)).map((x) => ({ kind: KINDS[k], id: x }))),
      departments: departments.map((x) => ({ id: x, name: gets.get(x)?.name ?? null, people: gets.get(x)?.people ?? 0 })),
      recipients,
    };
  }

  // What switching it on would do: as it is, or as it would be with this document.
  async preview(orbitId: string, id: string, body: unknown): Promise<ResponsibilityPreview> {
    const asked = accepted(checkPreviewResponsibility(body));
    const r = await this.known(orbitId, id);
    return this.previewOf(orbitId, await this.employee(orbitId, r.employeeId), asked.document ?? r.document, r);
  }

  // The same of one that is not kept yet.
  async previewNew(orbitId: string, employeeId: string, body: unknown): Promise<ResponsibilityPreview> {
    const { document } = accepted(checkPreviewResponsibility(body));
    if (document === null) throw invalid("document_required", "Send the document to preview: there is none kept yet.");
    return this.previewOf(orbitId, await this.employee(orbitId, employeeId), document, null);
  }

  // What this document would do for an employee. (`r`: what it would change; null: it is a new one. `set`: how its employee is
  // taken to be set, where that is not how they are.)
  async previewOf(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, r: Responsibility | null, set: TakenAs = null): Promise<ResponsibilityPreview> {
    const [{ next, problems, warnings, approvals }, shared] = await Promise.all([this.fitness.of(orbitId, e, d, r === null ? 0 : await this.started(orbitId, r.id), set), this.sharedWith(orbitId, e, d, r?.id ?? null)]);
    const digest = digestOf(e.id, d);
    const fields = r === null ? [] : changedParts(r.document, d);
    return { digest, grant: { actions: d.actions, resources: d.resources, expiresAt: d.expiry.at }, next, problems, warnings: [...warnings, ...shared], approvals, change: fields.length === 0 ? null : { material: digest !== r?.digest, fields } };
  }

  // Who else looks for the same work in the same place: nobody does it twice, and a person should know that before.
  private async sharedWith(orbitId: string, e: EmployeeOfProfile, d: ResponsibilityDocument, id: string | null): Promise<ResponsibilityProblem[]> {
    if (d.independent) return [];
    const purpose = purposeNameOf({ id: id ?? "", document: d });
    const others = (await this.responsibilities.ofKind(orbitId, d.kind)).filter((r) => r.id !== id && r.problems.length === 0 && purposeNameOf(r) === purpose && shareTheirWork({ employeeId: e.id, document: d }, r));
    if (others.length === 0) return [];
    const names = new Map((await this.profiles.employees(orbitId, [...new Set(others.map((r) => r.employeeId))])).map((x) => [x.id, x.name]));
    const who = others.slice(0, NAMED).map((r) => `"${r.document.name}" of ${names.get(r.employeeId) ?? "somebody else"}`).join(", ");
    const more = others.length > NAMED ? ` and ${others.length - NAMED} more` : "";
    return [{ at: "independent", code: "shared_purpose", words: `${who}${more} would do the same with the same things: what one of them has begun, the others leave to it. Make it independent where you want both.` }];
  }

  // How many pieces of work it has begun, ever.
  async started(orbitId: string, id: string): Promise<number> {
    return (await this.reader.ofResponsibilities(orbitId, [{ id, dayBegan: this.clock.now().toISOString() }])).get(id)?.use.started ?? 0;
  }
}
