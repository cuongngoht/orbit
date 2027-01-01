// THE COMPANY'S RECORDS FOR CEO CHAT (Executive, application; ADR 0062): read from the owners' own read models -- the
// roster (office, departments, people and what they hold), the open missions, Needs me, the approvals that wait, the
// resources -- scoped by the account the session belongs to, never by anything a request or a model says. No model
// writes any of it: a quick action shows it as Orbit's report, and a CEO's answer is given it to stand on.
import { Inject, Injectable } from "@nestjs/common";
import { WAIT_REASON_TEXT, type AccountResourceBudget, type ActivityKind, type EmployeeCard, type ExecutiveReport, type ExecutiveReportKind } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { MissionQueries } from "../../work/application/mission.queries.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import { recordLines, reportOf, type CompanyRecords, type PersonRecord } from "../domain/records.js";

const DOING: Record<ActivityKind, string> = { work: "Executing its work", review: "Reviewing its team's parts", answer: "Answering its team", conversation: "Answering in CEO Chat", reading: "Reading what one of its responsibilities found" };

// What the office says an employee is doing now, from its operational status (0.8.2): executing only with a live run.
export function employeeState(e: EmployeeCard): string {
  const o = e.operational;
  if (o.activity !== null) return DOING[o.activity.kind];
  if (o.waiting !== null) {
    const r = o.waiting.responsible;
    const who = r.kind === "employee" ? ` (${r.name})` : r.kind === "team" && r.employees.length > 0 ? ` (${r.employees.map((x) => x.name).join(", ")})` : "";
    return `${WAIT_REASON_TEXT[o.waiting.reason]}${who}`;
  }
  return o.state === "available" ? "Available" : "Not ready";
}

const person = (e: EmployeeCard): PersonRecord => ({ name: e.name, state: employeeState(e), work: e.holding?.title ?? null });

const vcpu = (m: number): string => `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)} vCPU`;

@Injectable()
export class ExecutiveReports {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(MissionQueries) private readonly missions: MissionQueries,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(MissionsService) private readonly giving: MissionsService,
  ) {}

  // One snapshot of the records, as of now: EVERY employee and the company's counts from one read of the office (0.8.2:
  // before, the roster's first page -- a CEO past it was missing, and the counts were a page's), and the missions,
  // Needs me and the runs read in the SAME snapshot, so a count and the list beside it never disagree. The budget is
  // read first: its first read writes its row, which a read-only snapshot refuses.
  async records(orbitId: string): Promise<CompanyRecords> {
    const budget = await this.resources.budget(orbitId);
    return this.db.snapshot(() => this.recordsAsOfNow(orbitId, budget));
  }

  private async recordsAsOfNow(orbitId: string, budget: AccountResourceBudget): Promise<CompanyRecords> {
    const ops = await this.office.everyone(orbitId);
    const ceoId = ops.ceo?.employeeId ?? null;
    const cards = ops.employees;
    const ceoCard = cards.find((e) => e.id === ceoId) ?? null;
    const departments = ops.departments.map((d) => ({ name: d.name, systemKind: d.systemKind, manager: d.manager?.name ?? null, counts: { employees: d.counts.employees, executing: d.counts.executing, waiting: d.counts.waiting }, people: cards.filter((e) => e.departmentId === d.id).map(person) }));
    const open = await this.missions.list(orbitId, { state: "open" });
    const inbox = await this.missions.inbox(orbitId, { open: true, cursor: null });
    const reserved = await this.resources.reserved(orbitId);
    const waiting = await this.db.one("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources')", [orbitId]);
    // Who would take work given to the CEO now (the preview the owner's own form reads), or why nobody would.
    const ceoSlot = await this.giving.preview(orbitId, { kind: "ceo" });
    const c = ops.counts;
    return {
      at: new Date().toISOString(),
      company: ops.office?.name ?? "The company",
      counts: { employees: c.employees, executing: c.executing, waiting: c.waiting, openMissions: c.openMissions, decisions: c.decisions, notices: c.notices },
      ceo: ceoCard === null || ops.ceo === null ? null : { ...person(ceoCard), appointment: ops.ceo.state === "suspended" ? "suspended" : "active" },
      departments,
      unassigned: cards.filter((e) => e.departmentId === null && e.id !== ceoId).map(person),
      missions: open.missions.map((m) => ({ title: m.title, state: m.assignment.state.toLowerCase().replace(/_/g, " "), next: m.nextAction, responsible: m.assignment.employeeName, deadline: m.deadline, href: `#/office/mission/${m.id}` })),
      needsYou: inbox.items.map((i) => ({ title: i.title, detail: i.reason.slice(0, 300), href: `#/office/mission/${i.missionId}` })),
      approvals: await this.approvals.pendingCount(orbitId),
      resources: { running: reserved.running, maxConcurrent: budget.maxConcurrent, waiting: Number(waiting?.n ?? 0), cpu: `${vcpu(reserved.cpuMillis)} of ${vcpu(budget.cpuMillis)}`, memory: `${reserved.memoryMiB} of ${budget.memoryMiB} MiB` },
      assign: { ok: ceoSlot.responsible !== null, reason: ceoSlot.responsible !== null ? null : ceoSlot.reason },
    };
  }

  async report(orbitId: string, kind: ExecutiveReportKind): Promise<ExecutiveReport> {
    return reportOf(kind, await this.records(orbitId));
  }

  async lines(orbitId: string): Promise<string[]> {
    return recordLines(await this.records(orbitId));
  }
}
