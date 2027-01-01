// THE OFFICE (Workforce context): an account's one virtual office -- its company -- its departments, and the roster the
// office shows.
//
// ACTIVATING the company is idempotent (one per account, a unique constraint behind it) and starts it EMPTY: no
// department, employee, mission or CEO. It needs the account's owner, the company's name, governance that can decide,
// one AI connection of the account usable for a function Orbit Web supports, and the resource budget; once active, a
// company stays active whatever happens to its connections (readiness changes, never the company). A department is archived only
// once its members moved -- to another department or to "Unassigned" -- and the move and the archive cannot race: the
// archive holds the department's row to change it, a move into it FOR SHARE, so one waits for the other and the second
// sees what the first did. History keeps the department an assignment was claimed under (its pin), whatever happens
// to the department later.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkUpdateOfficeDefaults,
  FACTORY_DEFAULT_NAME,
  FACTORY_DEFAULT_RESPONSIBILITIES,
  FACTORY_SYSTEM_KIND,
  type ExecutionDefaults,
  checkArchiveDepartment,
  checkCreateDepartment,
  checkSetUpOffice,
  checkUpdateDepartment,
  isWorkforceId,
  needsOwnerAttention,
  OPERATIONAL_STATES,
  OPERATIONS_PAGE,
  RESPONSIBLE_KINDS,
  type AppointmentSummary,
  type ArchiveDepartmentRequest,
  type Department,
  type EmployeeCard,
  type EmployeeProfile,
  type EmployeeTemplate,
  type InboxCounts,
  type Office,
  type OfficeOperations,
  type OperationsCounts,
  type Roster,
  type RosterCounts,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, type Row } from "../../../infra/db/db.js";
import { accepted } from "../../../common/errors.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused, stale, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { resolveExecution } from "../domain/execution-precedence.js";
import { operationalStatusOf } from "../domain/operational-status.js";
import { RevisionsService } from "../../../modules/governance/revisions.service.js";
import { activationOf } from "../../../modules/connections/uses.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { countsOf } from "../../work/infrastructure/decisions.js";
import { AppointmentRepository } from "../infrastructure/appointments.repository.js";
import { connectionOf, ConnectionsReader, employeeUse, usesOf, type ConnectionFacts } from "../infrastructure/connections.reader.js";
import { attemptOf, conversations, deskDecisions, employeeRows, heldDecisions, heldOf, openDecisionKinds, openMissions, queues, teams } from "../infrastructure/operational-facts.js";
import { DepartmentRepository, departmentView, EmployeeRepository, OfficeRepository, type DepartmentRecord } from "../infrastructure/repositories.js";

const PAGE = 100;

// The roster's order, and its keyset cursor: (department position -- no department last --, name, id). A cursor names the
// key it stopped at, never an employee, so it stays valid whatever moved since: the next page starts after that key.
type RosterKey = [number, string, string];
const NO_DEPARTMENT = 1e9;
const compareKeys = (a: RosterKey, b: RosterKey): number => a[0] - b[0] || a[1].localeCompare(b[1]) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
const cursorOf = (k: RosterKey): string => Buffer.from(JSON.stringify(k)).toString("base64url");
function keyOfCursor(cursor: string): RosterKey {
  try {
    const k = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(k) && k.length === 3 && typeof k[0] === "number" && typeof k[1] === "string" && typeof k[2] === "string") return [k[0], k[1], k[2]];
  } catch {
    // refused below
  }
  throw invalid("invalid_cursor", "This page cursor is not one the office gave: read the list again from its start.");
}

// A filter word: an operational state (`executing`, `waiting`, `available`, `not_ready`), 0.8.1's `working` and `ready`
// (executing and available: the same employees the counts name), or a 0.8.1 work label.
function matchesStatus(c: EmployeeCard, status: string | undefined): boolean {
  if (status === undefined || status === "") return true;
  if (status === "working") return c.operational.state === "executing";
  if (status === "ready") return c.operational.state === "available";
  if ((OPERATIONAL_STATES as readonly string[]).includes(status)) return c.operational.state === status;
  return c.workLabel === status;
}

const zeroWaitingFor = (): OperationsCounts["waitingFor"] => Object.fromEntries(RESPONSIBLE_KINDS.map((k) => [k, 0])) as OperationsCounts["waitingFor"];

// One scope's counts from its cards, each in its own unit.
function scopeCounts(cards: readonly EmployeeCard[], openMissions: number): OperationsCounts {
  const waitingFor = zeroWaitingFor();
  for (const c of cards) if (c.operational.waiting !== null) waitingFor[c.operational.waiting.responsible.kind] += 1;
  return {
    employees: cards.length,
    executing: cards.filter((c) => c.operational.state === "executing").length,
    waiting: cards.filter((c) => c.operational.state === "waiting").length,
    available: cards.filter((c) => c.operational.state === "available").length,
    notReady: cards.filter((c) => c.operational.state === "not_ready").length,
    waitingFor,
    attention: cards.filter(needsOwnerAttention).length,
    heldAssignments: cards.filter((c) => c.holding !== null).length,
    queuedAssignments: cards.reduce((n, c) => n + c.queued, 0),
    openMissions,
  };
}

// THE OFFICE AS OF ONE SNAPSHOT: every card of the account in roster order, with what the counts need.
interface OfficeSnapshot {
  office: Office | null;
  ceo: AppointmentSummary | null;
  departments: Department[];
  cards: EmployeeCard[];
  keys: Map<string, RosterKey>;
  decisions: InboxCounts;
  openMissions: Map<string | null, number>;
  version: number;
  asOf: string;
}

// Starting points a hire may copy. Data, not roles: every field is the owner's to change, and a new template never
// changes an employee already hired.
const TEMPLATE_PROFILES: { id: string; name: string; description: string; title: string; duties: string; skills: string[] }[] = [
  { id: "accountant", name: "Accountant", description: "Bookkeeping, reconciliations and period reports with every figure traced to its document.", title: "Accountant", duties: "Prepare reconciliations and period reports. Trace every figure to the document it comes from; say plainly what has no document.", skills: ["bookkeeping", "reconciliation", "spreadsheets"] },
  { id: "legal-assistant", name: "Legal assistant", description: "Reads contracts and policies, summarizes obligations and flags open questions.", title: "Legal assistant", duties: "Read the documents given, summarize obligations and deadlines, quote the clauses relied on, and list what needs a lawyer's decision.", skills: ["contract review", "summaries"] },
  { id: "sales-assistant", name: "Sales assistant", description: "Prepares account notes, proposals and follow-ups from the sources given.", title: "Sales assistant", duties: "Prepare account notes, proposals and follow-up drafts from the sources given; never invent a price or a commitment.", skills: ["proposals", "account research"] },
  { id: "researcher", name: "Researcher", description: "Answers questions from sources, cites passages, says what is not supported.", title: "Research analyst", duties: "Answer from the sources given and public sources; cite each claim; mark what is not supported.", skills: ["research", "citations", "python"] },
  { id: "developer", name: "Software developer", description: "Writes and tests code in its own workspace.", title: "Software developer", duties: "Write, run and test code in your workspace; hand in the files and how they were tested.", skills: ["python", "node", "git", "testing"] },
];

export interface RosterQuery {
  department?: string;
  q?: string;
  status?: string;
  // Only employees waiting on this party (owner, employee, team, capacity, orbit): what the Overview's counts link to.
  waitingFor?: string;
  cursor?: string;
}

@Injectable()
export class OfficeService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeRepository) private readonly offices: OfficeRepository,
    @Inject(DepartmentRepository) private readonly departments: DepartmentRepository,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(RevisionsService) private readonly policies: RevisionsService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(AppointmentRepository) private readonly appointments: AppointmentRepository,
  ) {}

  templates(): EmployeeTemplate[] {
    return TEMPLATE_PROFILES.map((t) => ({ id: t.id, name: t.name, description: t.description, profile: this.templateProfile(t) }));
  }

  templateProfile(t: (typeof TEMPLATE_PROFILES)[number]): EmployeeProfile {
    return {
      title: t.title,
      duties: t.duties,
      instructions: "",
      skills: [...t.skills],
      languages: ["English"],
      knowledge: [],
      execution: { runtime: "claude", connectionId: null, model: "sonnet", effort: "medium", webSearch: false, orbitPlugin: false },
      handoffStandard: "Hand in every required deliverable as a file, with a summary of what was done and how it was checked.",
      reportingRule: "Say what is not supported by a source, and ask when something blocks the work.",
      canDelegate: false,
      // A lead (the CEO, a department's manager) engages up to this many temporary assistants at once; 0 turns it off.
      maxAssistants: 2,
      canHirePermanent: false,
    };
  }

  // Activates the company -- or answers the one already active (a refresh, a retry, a second tab: one office, one
  // OfficeSetUp). Its checks, in this order, inside one transaction: no example departments, the owner, a name, the
  // policy in effect (provisioned once if missing, BEFORE the decision: with none every decision is a deny), the policy's
  // decision, then -- only for a company not yet active -- a usable AI connection and the budget made from the capacity.
  async activate(actor: Actor, body: unknown): Promise<Office> {
    const req = accepted(checkSetUpOffice(body));
    if (req.departments.length > 0)
      throw unprocessable("departments_not_accepted", "A company is activated empty: departments are made after it is (New department), never with its activation.", { departments: req.departments });
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "office.setup", orbitId, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner activates its company.");
      const name = (req.name ?? (await this.offices.companyName(orbitId)) ?? "").trim();
      if (name === "") throw unprocessable("company_name_required", "Name the company first: type its name, or set it in Settings → Account.");
      if ((await this.policies.ensureReady(orbitId)) === "invalid")
        throw conflictWith("governance_not_ready", "The account's policy in effect no longer reads as valid, so nothing can be decided: publish a valid revision in Governance → Policy first.");
      await this.governance.authorize(actor, "office.department.manage", orbitId, { account: orbitId });
      const existing = await this.offices.get(orbitId);
      if (existing !== null) return existing;
      const activation = activationOf((await this.connections.all(orbitId)).map(usesOf));
      if (!activation.ready) throw conflictWith("connection_required", activation.reason ?? "Connect an AI CLI first (Settings → AI Connections).", { where: activation.where, uses: activation.uses });
      await this.resources.budget(orbitId);
      const at = new Date().toISOString();
      const { office, created } = await this.offices.ensure(orbitId, randomUUID(), name, actor.command.actor, at);
      if (!created) return office;
      await this.outbox.append(actor.command, [{ type: "OfficeSetUp", aggregateType: "office", aggregateId: office.id, aggregateVersion: 1, payload: { name: office.name } }]);
      await this.outbox.touched(orbitId, ["roster"]);
      const usable = Object.entries(activation.uses)
        .filter(([, ok]) => ok)
        .map(([use]) => use)
        .join(", ");
      await this.governance.recorded(actor, "office.setup", "office", office.id, 1, `activated; a connection usable for ${usable}`);
      return office;
    });
  }

  // Atomically ensures the built-in SOFTWARE_FACTORY department and its single default engineer position exist.
  async ensureBuiltInFactory(actor: Actor, at: string): Promise<{ department: DepartmentRecord; positionId: string; created: boolean }> {
    const orbitId = actor.command.orbitId;
    const { department, created } = await this.departments.ensureSystem(orbitId, randomUUID(), FACTORY_SYSTEM_KIND, FACTORY_DEFAULT_NAME, FACTORY_DEFAULT_RESPONSIBILITIES, at);
    const posId = randomUUID();
    await this.db.query(
      `INSERT INTO factory.positions (id, account_id, department_id, position_kind, resource_strategy, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'SOFTWARE_FACTORY_ENGINEER', 'MAX_AUTHORIZED', $4, $5, $5)
       ON CONFLICT (account_id, position_kind) DO NOTHING`,
      [posId, orbitId, department.id, actor.command.actor, at],
    );
    const pos = await this.db.one("SELECT id FROM factory.positions WHERE account_id = $1 AND position_kind = 'SOFTWARE_FACTORY_ENGINEER'", [orbitId]);
    if (created) {
      await this.outbox.append(actor.command, [{ type: "DepartmentCreated", aggregateType: "department", aggregateId: department.id, aggregateVersion: department.version, payload: { name: department.name, systemKind: FACTORY_SYSTEM_KIND } }]);
    }
    return { department, positionId: String(pos?.id ?? posId), created };
  }

  async createDepartment(actor: Actor, body: unknown): Promise<Department> {
    const req = accepted(checkCreateDepartment(body));
    return this.governance.command(actor, "department.create", actor.command.orbitId, async () => {
      await this.requireOffice(actor.command.orbitId);
      await this.governance.authorize(actor, "office.department.manage", actor.command.orbitId, { account: actor.command.orbitId });
      const at = new Date().toISOString();
      const position = (await this.departments.list(actor.command.orbitId)).filter((x) => x.systemKind === null).length;
      const d: DepartmentRecord = { id: randomUUID(), orbitId: actor.command.orbitId, name: req.name, position, responsibilities: "", systemKind: null, archivedAt: null, version: 1 };
      await this.departments.insert(d, at);
      await this.outbox.append(actor.command, [{ type: "DepartmentCreated", aggregateType: "department", aggregateId: d.id, aggregateVersion: 1, payload: { name: d.name } }]);
      await this.outbox.touched(actor.command.orbitId, ["roster"]);
      await this.governance.recorded(actor, "department.create", "department", d.id, 1, d.name);
      return departmentView(d, 0);
    });
  }

  async updateDepartment(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<Department> {
    const req = accepted(checkUpdateDepartment(body));
    return this.governance.command(actor, "department.update", id, async () => {
      await this.governance.authorize(actor, "office.department.manage", actor.command.orbitId, { account: actor.command.orbitId });
      const d = await this.department(actor.command.orbitId, id, "update");
      if (d.archivedAt !== null) throw conflictWith("department_archived", "This department is archived.");
      if (d.version !== expectedVersion) throw stale("This department changed since it was read: read it again.");
      if (req.defaults !== undefined) await this.checkDefaults(actor.command.orbitId, req.defaults);
      const next = { ...d, name: req.name ?? d.name, position: req.position ?? d.position, responsibilities: req.responsibilities ?? d.responsibilities, ...(req.defaults !== undefined ? { defaults: req.defaults } : {}) };
      const version = await this.departments.save(next, expectedVersion, new Date().toISOString());
      await this.outbox.append(actor.command, [{ type: "DepartmentChanged", aggregateType: "department", aggregateId: d.id, aggregateVersion: version, payload: { name: next.name, position: next.position, defaults: req.defaults !== undefined, responsibilities: req.responsibilities !== undefined } }]);
      await this.outbox.touched(actor.command.orbitId, ["roster"]);
      await this.governance.recorded(actor, "department.update", "department", d.id, version, next.name);
      return departmentView({ ...next, version }, (await this.departments.members(actor.command.orbitId)).get(d.id) ?? 0, (await this.appointments.incumbents(actor.command.orbitId)).managers.get(d.id) ?? null);
    });
  }

  // Archive: refused while members remain, unless they are moved first (to another department, or Unassigned) in the
  // same transaction. Holding the row serializes it with every move into this department.
  async archiveDepartment(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<Department> {
    const req: ArchiveDepartmentRequest = accepted(checkArchiveDepartment(body));
    return this.governance.command(actor, "department.archive", id, async () => {
      await this.governance.authorize(actor, "office.department.manage", actor.command.orbitId, { account: actor.command.orbitId });
      const d = await this.department(actor.command.orbitId, id, "update");
      if (d.archivedAt !== null) throw conflictWith("department_archived", "This department is already archived.");
      if (d.version !== expectedVersion) throw stale("This department changed since it was read: read it again.");
      const manager = await this.appointments.incumbent(actor.command.orbitId, { role: "manager", departmentId: id });
      const members = await this.employees.inDepartment(actor.command.orbitId, id);
      if (d.systemKind === FACTORY_SYSTEM_KIND && (manager !== null || members.length > 0)) {
        throw conflictWith("factory_use_disable", "Software Factory currently has an engineer configured: disable Software Factory from Factory settings instead of moving members out.");
      }
      if (manager !== null) throw conflictWith("department_has_manager", "This department has a manager: revoke (or end) the appointment before archiving it -- a manager is never moved out by an archive.", { appointmentId: manager.id });
      if (members.length > 0 && req.moveTo === undefined) throw conflictWith("department_not_empty", `This department still has ${members.length} employee(s): choose where they go first (another department, or Unassigned).`, { members: members.length });
      const at = new Date().toISOString();
      if (req.moveTo !== undefined && req.moveTo !== null) {
        if (req.moveTo === id) throw conflictWith("department_archived", "Members cannot move into the department being archived.");
        const target = await this.department(actor.command.orbitId, req.moveTo, "share");
        if (target.archivedAt !== null) throw conflictWith("department_archived", "The department to move the members to is archived.");
      }
      for (const e of members) {
        const before = e.data.version;
        e.moveToDepartment(req.moveTo ?? null, at);
        const v = await this.employees.save(e, before);
        await this.outbox.append(actor.command, e.pullEvents().map((x) => ({ ...x, aggregateVersion: v })));
      }
      const version = await this.departments.save({ ...d, archivedAt: at }, expectedVersion, at);
      await this.outbox.append(actor.command, [{ type: "DepartmentArchived", aggregateType: "department", aggregateId: d.id, aggregateVersion: version, payload: { movedTo: req.moveTo ?? null, members: members.length } }]);
      await this.outbox.touched(actor.command.orbitId, ["roster"]);
      await this.governance.recorded(actor, "department.archive", "department", d.id, version, `${members.length} member(s) moved`);
      return departmentView({ ...d, archivedAt: at, version }, 0);
    });
  }

  // The company's execution defaults (whole), against the version read: what an employee of a runtime runs on where its
  // profile and its department leave a field to the company. Work already claimed keeps what it pinned.
  async updateDefaults(actor: Actor, body: unknown, expectedVersion: number): Promise<Office> {
    const req = accepted(checkUpdateOfficeDefaults(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "office.defaults", orbitId, async () => {
      const office = await this.requireOffice(orbitId);
      await this.governance.authorize(actor, "office.roster.manage", office.id, { account: orbitId });
      await this.checkDefaults(orbitId, req.defaults);
      const version = await this.offices.setDefaults(orbitId, req.defaults, expectedVersion, new Date().toISOString());
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(actor, "office.defaults", "office", office.id, version, Object.keys(req.defaults).join(", ") || "none");
      return { ...office, defaults: req.defaults, version };
    });
  }

  // A default names a connection of this account of its own runtime (its model is held to that connection's catalog
  // when work is claimed, never here: a catalog moves).
  private async checkDefaults(orbitId: string, defaults: ExecutionDefaults): Promise<void> {
    for (const [runtime, d] of Object.entries(defaults)) {
      if (d?.connectionId === undefined || d.connectionId === null) continue;
      const c = await this.connections.get(orbitId, d.connectionId);
      if (c === null) throw unprocessable("default_connection", `The ${runtime} default names a connection this account does not have.`);
      if (c.runtime !== runtime) throw unprocessable("default_connection", `The ${runtime} default names a ${c.runtime} connection: a default never switches an employee's provider.`);
    }
  }

  // THE ROSTER: one read of the account's office -- departments, employee cards with what each is doing now, the
  // company's counts (each in its own unit, whatever the filter) -- filtered, and paged by a keyset cursor over
  // (department position, name, id).
  async roster(orbitId: string, q: RosterQuery): Promise<Roster> {
    return this.db.snapshot(async () => this.rosterOf(await this.snapshot(orbitId), q));
  }

  private rosterOf(snap: OfficeSnapshot, q: RosterQuery): Roster {
    const counts = this.rosterCounts(snap);
    if (snap.office === null) return { office: null, ceo: null, departments: [], employees: [], nextCursor: null, version: snap.version, asOf: snap.asOf, counts, filteredTotal: 0 };
    const text = (q.q ?? "").trim().toLowerCase();
    const filtered = snap.cards
      .filter((c) => q.department === undefined || (q.department === "none" ? c.departmentId === null : c.departmentId === q.department))
      .filter((c) => text === "" || c.name.toLowerCase().includes(text) || c.title.toLowerCase().includes(text))
      .filter((c) => matchesStatus(c, q.status))
      .filter((c) => q.waitingFor === undefined || q.waitingFor === "" || c.operational.waiting?.responsible.kind === q.waitingFor);
    const { page, nextCursor } = this.pageOf(snap, filtered, q.cursor, PAGE);
    return { office: snap.office, ceo: snap.ceo, departments: snap.departments, employees: page, nextCursor, version: snap.version, asOf: snap.asOf, counts, filteredTotal: filtered.length };
  }

  // The page after the cursor's key (none: the first), in roster order.
  private pageOf(snap: OfficeSnapshot, cards: readonly EmployeeCard[], cursor: string | undefined, size: number): { page: EmployeeCard[]; nextCursor: string | null } {
    const after = cursor === undefined || cursor === "" ? null : keyOfCursor(cursor);
    const start = after === null ? 0 : cards.findIndex((c) => compareKeys(snap.keys.get(c.id) as RosterKey, after) > 0);
    const from = start < 0 ? cards.length : start;
    const page = cards.slice(from, from + size);
    const last = page.at(-1);
    return { page, nextCursor: from + size < cards.length && last !== undefined ? cursorOf(snap.keys.get(last.id) as RosterKey) : null };
  }

  private rosterCounts(snap: OfficeSnapshot): RosterCounts {
    const c = scopeCounts(snap.cards, 0);
    const d = snap.decisions;
    return { employees: c.employees, ready: c.available, busy: c.heldAssignments, working: c.executing, waiting: c.waiting, notReady: c.notReady, queued: c.queuedAssignments, inbox: d.total, reviews: d.reviews, clarifications: d.clarifications, otherInbox: d.other, notices: d.notices };
  }

  // THE OPERATIONS SNAPSHOT (0.8.2): what the Overview and the floor draw -- every employee's operational status, the
  // company's and each department's counts, the owner's open decisions -- from ONE read. The counts are always the whole
  // company's; beyond OPERATIONS_PAGE employees the cards page by the roster's keyset cursor.
  async operations(orbitId: string, cursor?: string): Promise<OfficeOperations> {
    return this.operationsOf(orbitId, cursor, OPERATIONS_PAGE);
  }

  // The same read with EVERY card, for a reader inside Orbit Web that must see all of them (the CEO's records), never a
  // route: a page a browser asks for stays bounded.
  async everyone(orbitId: string): Promise<OfficeOperations> {
    return this.operationsOf(orbitId, undefined, Number.MAX_SAFE_INTEGER);
  }

  private async operationsOf(orbitId: string, cursor: string | undefined, size: number): Promise<OfficeOperations> {
    return this.db.snapshot(async () => {
      const snap = await this.snapshot(orbitId);
      const { page, nextCursor } = this.pageOf(snap, snap.cards, cursor, size);
      const inDepartment = (id: string | null) => snap.cards.filter((c) => c.departmentId === id);
      const total = [...snap.openMissions.values()].reduce((n, x) => n + x, 0);
      const d = snap.decisions;
      return {
        office: snap.office,
        ceo: snap.ceo,
        departments: snap.departments.filter((x) => !x.archived).map((x) => ({ ...x, counts: scopeCounts(inDepartment(x.id), snap.openMissions.get(x.id) ?? 0) })),
        employees: snap.office === null ? [] : page,
        nextCursor: snap.office === null ? null : nextCursor,
        counts: { ...scopeCounts(snap.cards, total), decisions: d.total, reviews: d.reviews, clarifications: d.clarifications, otherDecisions: d.other, notices: d.notices, unassigned: scopeCounts(inDepartment(null), snap.openMissions.get(null) ?? 0) },
        version: snap.version,
        asOf: snap.asOf,
      };
    });
  }

  // The office as of now, for the caller's snapshot: the office, its departments, every card in roster order.
  private async snapshot(orbitId: string): Promise<OfficeSnapshot> {
    const office = await this.offices.get(orbitId);
    const version = await this.outbox.version(orbitId);
    const asOf = new Date().toISOString();
    const decisions = countsOf(await openDecisionKinds(this.db, orbitId));
    // Of a company being deleted nobody works, and nothing waits for anybody: what is left of it is on its way out.
    if (office === null || office.deletion !== null) return { office, ceo: null, departments: [], cards: [], keys: new Map(), decisions: countsOf([]), openMissions: new Map(), version, asOf };
    const records = await this.departments.list(orbitId);
    const incumbents = await this.appointments.incumbents(orbitId);
    const members = await this.departments.members(orbitId);
    const cards = await this.cardsOf(orbitId, null, office, records);
    const position = new Map(records.map((d) => [d.id, d.position]));
    const keys = new Map(cards.map((c) => [c.id, [c.departmentId === null ? NO_DEPARTMENT : (position.get(c.departmentId) ?? NO_DEPARTMENT), c.name, c.id] as RosterKey]));
    cards.sort((a, b) => compareKeys(keys.get(a.id) as RosterKey, keys.get(b.id) as RosterKey));
    return {
      office,
      ceo: incumbents.ceo,
      departments: records.map((d) => departmentView(d, members.get(d.id) ?? 0, incumbents.managers.get(d.id) ?? null)),
      cards,
      keys,
      decisions,
      openMissions: await openMissions(this.db, orbitId),
      version,
      asOf,
    };
  }

  // Every employee card of the account (archived ones are not on the roster), or the one asked for.
  async cards(orbitId: string, only: string | null = null): Promise<EmployeeCard[]> {
    return this.db.snapshot(async () => this.cardsOf(orbitId, only, await this.offices.get(orbitId), await this.departments.list(orbitId)));
  }

  // The cards, from the facts read set-based (operational-facts.ts) and derived by the one function the claim path's
  // readiness shares (operational-status.ts): the execution each employee's work would run on is resolved as a claim
  // resolves it -- profile, else department, else company -- and so is its connection.
  private async cardsOf(orbitId: string, only: string | null, office: Office | null, departments: readonly DepartmentRecord[]): Promise<EmployeeCard[]> {
    const rows = await employeeRows(this.db, orbitId, only);
    const all = await this.connections.all(orbitId);
    const talks = await conversations(this.db, orbitId, only);
    const queued = await queues(this.db, orbitId, only);
    const team = await teams(this.db, orbitId, only);
    const decided = await heldDecisions(this.db, orbitId, only);
    const desks = await deskDecisions(this.db, orbitId, only);
    const byId = new Map(departments.map((d) => [d.id, d]));
    const now = Date.now();
    return rows.map((r) => this.cardOf(r, { office, byId, all, talks, queued, team, decided, desks, now }));
  }

  private cardOf(
    r: Row,
    x: {
      office: Office | null;
      byId: Map<string, DepartmentRecord>;
      all: readonly ConnectionFacts[];
      talks: Awaited<ReturnType<typeof conversations>>;
      queued: Awaited<ReturnType<typeof queues>>;
      team: Awaited<ReturnType<typeof teams>>;
      decided: Map<string, string>;
      desks: Map<string, string>;
      now: number;
    },
  ): EmployeeCard {
    const id = String(r.id);
    const name = String(r.name);
    const profile = r.profile as EmployeeProfile;
    const departmentId = r.department_id === null ? null : String(r.department_id);
    const resolved = resolveExecution({ override: null, profile: profile.execution, department: (departmentId === null ? null : x.byId.get(departmentId)?.defaults) ?? null, company: x.office?.defaults ?? null });
    const use = employeeUse(connectionOf(x.all, profile.execution.runtime, resolved.execution.connectionId));
    const expiresAt = r.expires_at === null ? null : String(r.expires_at);
    const employment = String(r.employment) as EmployeeCard["employment"];
    const queue = x.queued.get(id) ?? { claimable: 0, gated: 0 };
    const status = operationalStatusOf(
      {
        readiness: { name, employment, expiresAt, sandbox: r.sandbox_state === null ? null : { state: String(r.sandbox_state) as never, reason: r.sandbox_reason === null ? null : String(r.sandbox_reason) }, unresolved: resolved.unresolved, connection: { ready: use.ready, reason: use.reason } },
        held: heldOf(r, x.team, x.decided),
        attempt: attemptOf(r),
        conversation: x.talks.get(id) ?? null,
        queue,
        deskDecisionId: x.desks.get(id) ?? null,
      },
      x.now,
    );
    return {
      id,
      name,
      title: profile.title,
      kind: String(r.kind) as EmployeeCard["kind"],
      departmentId,
      managerId: r.manager_id === null ? null : String(r.manager_id),
      employment,
      availability: status.availability,
      workLabel: status.label,
      operational: { state: status.state, activity: status.activity, waiting: status.waiting, part: status.part, queue: status.queue },
      notReadyReason: status.notReadyReason,
      holding: r.held_id === null ? null : { assignmentId: String(r.held_id), missionId: String(r.held_mission), title: String(r.held_title), state: String(r.held_state) as never, since: String(r.held_since ?? r.updated_at) },
      queued: queue.claimable + queue.gated,
      execution: profile.execution,
      connectionWarning: status.connectionWarning,
      expiresAt,
      role: r.appointed_role === null || r.appointed_role === undefined ? null : (String(r.appointed_role) as EmployeeCard["role"]),
      version: Number(r.version),
      updatedAt: String(r.updated_at),
    };
  }

  private async requireOffice(orbitId: string): Promise<Office> {
    const office = await this.offices.get(orbitId);
    if (office === null) throw conflictWith("office_not_set_up", "Set up the office first.");
    return office;
  }

  private async department(orbitId: string, id: string, lock: "update" | "share"): Promise<DepartmentRecord> {
    const d = isWorkforceId(id) ? await this.departments.get(orbitId, id, lock) : null;
    if (d === null) throw missing("Department");
    return d;
  }
}
