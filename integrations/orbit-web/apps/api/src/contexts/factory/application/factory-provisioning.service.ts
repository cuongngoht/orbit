// SOFTWARE FACTORY PROVISIONING, SINGLE ENGINEER SETUP & LIFECYCLE (Factory context, ADR 0065 §4):
// - Idempotent owner-only provisioning for compatible companies;
// - Explicit single permanent Software Factory Engineer creation (no fake employee, no silent subscription binding,
//   maxAssistants = 0, canDelegate = false, canHirePermanent = false, manager appointment on SOFTWARE_FACTORY);
// - Live readiness reporting (SETUP_REQUIRED / PROVISIONING / SUSPENDED / NOT_READY / READY);
// - Owner suspend, inspect, reconfigure runtime/resources, and explicit resume.
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  checkFactoryDisable,
  checkFactorySetupEngineer,
  checkFactorySuspension,
  checkFactoryUpdateEngineer,
  DELIVERY_TARGETS,
  FACTORY_SYSTEM_KIND,
  type DeliveryTarget,
  type EmployeeProfile,
  type FactoryClosedTarget,
  type FactoryProvisionResult,
  type FactoryReadinessBlocker,
  type FactoryReadinessView,
  type FactoryTargetClosedBy,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db, pgCode } from "../../../infra/db/db.js";
import { ConnectionProbe } from "../../../modules/connections/probe.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { Appointment } from "../../workforce/domain/appointment.js";
import { Employee } from "../../workforce/domain/employee.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { HiringService } from "../../workforce/application/hiring.service.js";
import { OfficeService } from "../../workforce/application/office.service.js";
import { AppointmentRepository } from "../../workforce/infrastructure/appointments.repository.js";
import { ConnectionsReader } from "../../workforce/infrastructure/connections.reader.js";
import { DepartmentRepository, departmentView, EmployeeRepository, OfficeRepository, SandboxRepository } from "../../workforce/infrastructure/repositories.js";
import { asksFor } from "../domain/targets.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { DefaultExternalEffectDriver, EXTERNAL_EFFECT_DRIVER, type ExternalEffectDriver } from "./effect-driver.port.js";
import { EngineToolsService } from "./engine-tools.service.js";
import { PullRequestRecord } from "./pull-request-record.js";

@Injectable()
export class FactoryProvisioningService {
  private readonly driver: ExternalEffectDriver;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeRepository) private readonly offices: OfficeRepository,
    @Inject(DepartmentRepository) private readonly departments: DepartmentRepository,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(SandboxRepository) private readonly sandboxes: SandboxRepository,
    @Inject(AppointmentRepository) private readonly appointments: AppointmentRepository,
    @Inject(OfficeService) private readonly office: OfficeService,
    @Inject(HiringService) private readonly hiring: HiringService,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(PullRequestRecord) private readonly pullRequests: PullRequestRecord,
    @Optional() @Inject(ConnectionProbe) private readonly probe: ConnectionProbe | null = null,
    @Optional() @Inject(EngineToolsService) private readonly engineTools: EngineToolsService | null = null,
    @Optional() @Inject(PolicyService) private readonly policy: PolicyService | null = null,
    @Optional() @Inject(EXTERNAL_EFFECT_DRIVER) driver: ExternalEffectDriver | null = null,
  ) {
    this.driver = driver ?? new DefaultExternalEffectDriver();
  }

  // The delivery targets work can be given, and what keeps each of the others closed: nothing on this installation carries
  // out what it asks for outside Orbit Web, or the account's live policy denies a deployment to production (ADR 0065 §16.3).
  async targetsFor(orbitId: string): Promise<{ supported: DeliveryTarget[]; closed: FactoryClosedTarget[] }> {
    const [supported, closed] = [[] as DeliveryTarget[], [] as FactoryClosedTarget[]];
    for (const target of DELIVERY_TARGETS) {
      const by = await this.closedBy(orbitId, target);
      if (by === null) supported.push(target);
      else closed.push({ target, by });
    }
    return { supported, closed };
  }

  private async closedBy(orbitId: string, target: DeliveryTarget): Promise<FactoryTargetClosedBy | null> {
    if (!asksFor(target).every((operation) => this.driver.carries?.(operation) ?? true)) return "installation";
    return target !== "PRODUCTION_VERIFIED" || (await this.mayGoToProduction(orbitId)) ? null : "policy";
  }

  private async mayGoToProduction(orbitId: string): Promise<boolean> {
    if (this.policy === null) return false;
    try {
      const { verdict } = await this.policy.preview(systemContext("factory-readiness", orbitId), { action: "deployment.production", resource: "production", environment: "production", scope: "ACCOUNT_EMPLOYEE" });
      return verdict !== "deny";
    } catch {
      return false; // (What the policy says cannot be told: production stays closed.)
    }
  }

  // GET /api/factory/readiness — read-only live assessment, zero state creation, zero secrets.
  async readiness(orbitId: string): Promise<FactoryReadinessView> {
    const asOf = new Date().toISOString();
    const { supported: supportedTargets, closed: closedTargets } = await this.targetsFor(orbitId);
    const dept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND);
    const pos = await this.factory.position(orbitId);
    if (dept === null || dept.archivedAt !== null || pos === null) {
      return {
        status: "UNPROVISIONED",
        departmentId: null,
        departmentName: null,
        departmentVersion: null,
        positionId: null,
        positions: 1,
        headcount: 0,
        employeeId: null,
        employeeName: null,
        employeeVersion: null,
        employment: null,
        appointmentId: null,
        appointmentState: null,
        slotRevision: null,
        sandboxState: null,
        runtime: null,
        connectionId: null,
        model: null,
        effort: null,
        webSearch: null,
        resourceStrategy: pos?.resourceStrategy ?? "MAX_AUTHORIZED",
        resources: null,
        consentGranted: false,
        suspended: false,
        suspendedReason: null,
        activeOrderId: null,
        queuedOrders: 0,
        supportedTargets,
        closedTargets,
        blockers: [{ code: "factory_unprovisioned", message: "Software Factory is optional and currently turned off for this company.", remedy: "POST /api/factory/provision" }],
        asOf,
      };
    }

    const blockers: FactoryReadinessBlocker[] = [];
    const emp = pos.employeeId === null ? null : await this.employees.get(orbitId, pos.employeeId);
    const liveEmp = emp !== null && emp.data.employment !== "archived" && emp.data.employment !== "deleted" ? emp : null;

    if (liveEmp === null) {
      blockers.push({
        code: "engineer_not_configured",
        message: "No Software Factory Engineer is configured yet. Select a verified eligible AI connection and grant consent to set up the single permanent engineer.",
        remedy: "POST /api/factory/engineer",
      });
      return {
        status: "SETUP_REQUIRED",
        departmentId: dept.id,
        departmentName: dept.name,
        departmentVersion: dept.version,
        positionId: pos.id,
        positions: 1,
        headcount: 0,
        employeeId: null,
        employeeName: null,
        employeeVersion: null,
        employment: null,
        appointmentId: null,
        appointmentState: null,
        slotRevision: null,
        sandboxState: null,
        runtime: null,
        connectionId: null,
        model: null,
        effort: null,
        webSearch: null,
        resourceStrategy: pos.resourceStrategy,
        resources: null,
        consentGranted: pos.consentGrantedAt !== null,
        suspended: pos.suspendedAt !== null,
        suspendedReason: pos.suspendedReason,
        activeOrderId: null,
        queuedOrders: 0,
        supportedTargets,
        closedTargets,
        blockers,
        asOf,
      };
    }

    const appt = await this.appointments.incumbent(orbitId, { role: "manager", departmentId: dept.id });
    const sandbox = await this.sandboxes.ofEmployee(orbitId, liveEmp.id);
    const el = await this.eligibility.of(orbitId, liveEmp.id, false);
    const profile = await this.employees.profile(orbitId, liveEmp.id, liveEmp.data.profileRevision);
    const currentResources = await this.employees.resources(orbitId, liveEmp.id, liveEmp.data.resourceRevision);
    const suspended = pos.suspendedAt !== null || liveEmp.data.employment === "suspended" || appt?.data.state === "suspended";

    if (pos.consentGrantedAt === null) {
      blockers.push({ code: "consent_required", message: "Owner consent is required for the Software Factory Engineer.", remedy: "#/office/factory" });
    }
    if (appt === null || appt.data.employeeId !== liveEmp.id) {
      blockers.push({ code: "appointment_missing", message: "The Software Factory Engineer does not hold the active Software Factory manager appointment.", remedy: "#/office/factory" });
    } else if (appt.data.state !== "active") {
      blockers.push({ code: "appointment_suspended", message: "The Software Factory manager appointment is suspended.", remedy: "POST /api/factory/resume" });
    }
    if (suspended) {
      blockers.push({ code: "factory_suspended", message: pos.suspendedReason ?? "Software Factory is suspended by the owner.", remedy: "POST /api/factory/resume" });
    }
    if (sandbox === null || sandbox.state !== "READY") {
      blockers.push({
        code: sandbox?.state === "PROVISIONING" ? "sandbox_provisioning" : "sandbox_not_ready",
        message: sandbox?.reason ?? `Personal Sandbox is ${sandbox?.state ?? "missing"}.`,
        remedy: "#/office/factory",
      });
    }
    if (el !== null && !el.eligible && !suspended && sandbox?.state === "READY") {
      blockers.push({ code: "employee_ineligible", message: el.reason ?? "The Software Factory Engineer is not currently eligible to execute.", remedy: "#/?settings=ai-connections" });
    }

    const queuedRow = await this.db.one(
      "SELECT count(*)::int AS n FROM workforce.assignments WHERE account_id = $1 AND employee_id = $2 AND state = 'QUEUED'",
      [orbitId, liveEmp.id],
    );
    const heldRow = await this.db.one(
      "SELECT mission_id FROM workforce.reservations r JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id WHERE r.account_id = $1 AND r.employee_id = $2",
      [orbitId, liveEmp.id],
    );

    const status = suspended
      ? "SUSPENDED"
      : blockers.length === 0
        ? "READY"
        : sandbox?.state === "PROVISIONING" && blockers.every((b) => b.code === "sandbox_provisioning")
          ? "PROVISIONING"
          : "NOT_READY";

    return {
      status,
      departmentId: dept.id,
      departmentName: dept.name,
      departmentVersion: dept.version,
      positionId: pos.id,
      positions: 1,
      headcount: 1,
      employeeId: liveEmp.id,
      employeeName: liveEmp.data.name,
      employeeVersion: liveEmp.data.version,
      employment: liveEmp.data.employment,
      appointmentId: appt?.id ?? null,
      appointmentState: appt?.data.state ?? null,
      slotRevision: appt?.data.slotRevision ?? null,
      sandboxState: sandbox?.state ?? null,
      runtime: profile?.execution.runtime ?? null,
      connectionId: el?.execution.connectionId ?? profile?.execution.connectionId ?? null,
      model: el?.execution.model ?? profile?.execution.model ?? null,
      effort: el?.execution.effort ?? profile?.execution.effort ?? null,
      webSearch: profile?.execution.webSearch ?? null,
      resourceStrategy: pos.resourceStrategy,
      resources: currentResources,
      consentGranted: pos.consentGrantedAt !== null,
      suspended,
      suspendedReason: pos.suspendedReason,
      activeOrderId: heldRow === null ? null : String(heldRow.mission_id),
      queuedOrders: Number(queuedRow?.n ?? 0),
      supportedTargets,
      closedTargets,
      blockers,
      asOf,
    };
  }

  // POST /api/factory/provision — owner-only idempotent provisioning for compatible active companies.
  async provision(actor: Actor): Promise<FactoryProvisionResult> {
    assertPerson(actor, "provisions Software Factory");
    const orbitId = actor.command.orbitId;
    const out = await this.governance.command(actor, "factory.provision", orbitId, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can provision Software Factory.");
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      if ((await this.offices.get(orbitId)) === null) throw conflictWith("office_not_set_up", "Activate the company first.");
      const at = new Date().toISOString();
      const ensured = await this.office.ensureBuiltInFactory(actor, at);
      if (ensured.created) {
        await this.outbox.touched(orbitId, ["roster"]);
        await this.governance.recorded(actor, "factory.provision", "department", ensured.department.id, 1, `provisioned ${FACTORY_SYSTEM_KIND}`);
      }
      const members = (await this.departments.members(orbitId)).get(ensured.department.id) ?? 0;
      const manager = (await this.appointments.incumbents(orbitId)).managers.get(ensured.department.id) ?? null;
      return { department: departmentView(ensured.department, members, manager), positionId: ensured.positionId, created: ensured.created };
    });
    return { ...out, readiness: await this.readiness(orbitId) };
  }

  // POST /api/factory/engineer — explicit owner setup of the single permanent Software Factory Engineer.
  async setupEngineer(actor: Actor, body: unknown): Promise<FactoryReadinessView> {
    assertPerson(actor, "configures the Software Factory Engineer");
    const req = accepted(checkFactorySetupEngineer(body));
    if (!req.consentGranted) {
      throw unprocessable("consent_required", "Explicit owner consent (consentGranted: true) is required before configuring the Software Factory Engineer.");
    }
    const orbitId = actor.command.orbitId;

    // Pre-probe Codex model outside the DB transaction so no remote/CLI probe happens while holding locks (ADR 0065 §4).
    if (req.runtime === "codex" && this.probe !== null) {
      const preConn = await this.connections.get(orbitId, req.connectionId);
      if (preConn !== null && preConn.runtime === "codex") {
        const held = await this.probe.codexEmployeeModel(preConn, req.model);
        if (held.split !== "yes") {
          throw unprocessable("runtime_cannot_run_employees", `OpenAI Codex cannot run ${req.model} for an employee here: ${held.reason ?? "it was not observed held to Orbit's tools"}.`, { runtime: req.runtime });
        }
      }
    }

    const engineSubset = this.engineTools === null ? null : await this.engineTools.inspectSubset(true);

    await this.governance.command(actor, "factory.engineer.setup", orbitId, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can configure the Software Factory Engineer.");
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      await this.governance.authorize(actor, "employee.hire", orbitId, { employee: "software_factory" });
      await this.governance.authorize(actor, "office.roster.manage", "appointment:manager", { role: "manager", department: FACTORY_SYSTEM_KIND });
      if ((await this.offices.get(orbitId)) === null) throw conflictWith("office_not_set_up", "Activate the company first.");

      const at = new Date().toISOString();
      const ensured = await this.office.ensureBuiltInFactory(actor, at);
      const dept = ensured.department;
      const pos = await this.factory.position(orbitId, true);
      if (pos === null) throw missing("Software Factory position");
      if (pos.employeeId !== null) {
        const current = await this.employees.get(orbitId, pos.employeeId);
        if (current !== null && current.data.employment !== "archived" && current.data.employment !== "deleted") {
          throw conflictWith("factory_already_staffed", "Software Factory already has its single permanent engineer configured.", { employeeId: current.id });
        }
      }

      const execution = await this.hiring.executionFor(
        orbitId,
        { runtime: req.runtime, connectionId: req.connectionId, model: req.model, effort: req.effort, webSearch: req.webSearch, orbitPlugin: false },
        dept.id,
      );
      const chosenResources = req.resources ?? (await this.resources.fitFactoryDefault(orbitId, execution.runtime));
      await this.resources.checkProfile(orbitId, chosenResources, execution.runtime);

      const employeeId = randomUUID();
      const profile: EmployeeProfile = {
        title: "Software Factory Engineer",
        duties:
          "Use the full pre-configured Orbit Plugin (/opt/orbit/plugin via orbit_engine_*, orbit_plugin_run, and shell) to discover repository architecture, stack, and conventions; design native codebase integrations; implement on isolated feature branches; prove every change through control-plane verification; and deliver verified pull requests and outcomes.",
        instructions: [
          "Operate strictly within the frozen requirement, project binding, and credential-free workstation boundaries across Claude Code, Codex, and Antigravity. Default/protected branches (main) and production boundaries stay protected.",
          "1. FULL ORBIT PLUGIN DISCOVERY FIRST: Orbit Plugin is pre-approved and pre-configured for Software Factory (ORBIT_PLUGIN_DIR=/opt/orbit/plugin, ORBIT_STORE_DIR=/work/.orbit). Call orbit_engine_catalog / orbit_engine_skill / orbit_engine_agent, run typed orbit_engine_exec (engine.architecture.ensure, engine.intelligence.ensure, engine.runtime.discover, engine.context.for_task) or any of the 58 Orbit CLIs via orbit_plugin_run (or directly in shell) inside /work/repos/<name>, plus inspect repository standards (AGENTS.md, CODING_STANDARDS.md, manifests, existing apps/modules/tests). Record OBSERVED findings via factory_record_evidence.",
          "2. CODEBASE-FIRST INTEGRATION: Always integrate features natively into the repository's existing applications, frameworks, modules, routes, and test suites. Never create disconnected standalone root HTML/JS files inside an existing web/API monorepo unless explicitly instructed.",
          "3. VERIFIED BEFORE IT IS PROPOSED: Advance DISCOVERY -> DESIGN -> IMPLEMENTATION via factory_advance_stage, commit cleanly on a dedicated feature branch (never the default/protected branch), and run factory_verify_candidate with the repository's real build/typecheck and automated tests until PASS receipts are minted on the exact candidate tree. Once CANDIDATE passes, call github_create_pull_request (or azure_devops_create_pull_request) once, with repositoryLeaf: Orbit Web reads the committed change from there and makes the branch and the pull request itself, at once where the account's policy and the project let it, otherwise when the owner approves. You never push. Then include the full test evidence (commands, pass/fail counts, verified commit/tree, AC coverage) in /output deliverables and submit_handoff; Orbit Web adds where the pull request stands.",
        ].join("\n"),
        skills: ["software-engineering", "orbit-engine", "verification", "debugging", "git"],
        languages: ["English"],
        knowledge: [],
        execution: { ...execution, orbitPlugin: false },
        handoffStandard: "Always return structured Test & Verification Evidence (executed build/test commands, pass/fail/skip counts, verified commit & candidate tree SHA, AC-by-AC signed verification receipts) and what a reviewer of the pull request should look at first (when PR_VERIFIED+), alongside verified deliverables and a concise risk report.",
        reportingRule: "Classify every observation honestly (OBSERVED, INFERRED, UNKNOWN, BLOCKED — VERIFIED belongs exclusively to the control-plane verifier) and surface material scope or access changes as structured owner decisions.",
        canDelegate: false,
        maxAssistants: 0,
        canHirePermanent: false,
      };

      const emp = Employee.hire(
        {
          id: employeeId,
          orbitId,
          name: req.name,
          kind: "permanent",
          departmentId: dept.id,
          managerId: null,
          connectionId: execution.connectionId,
          expiresAt: null,
          missionScope: null,
          engagedBy: null,
          createdBy: actor.command.actor,
          createdAt: at,
        },
        { skip: req.skipProbation, reason: req.skipReason ?? "" },
      );

      await this.hiring.employInTransaction(actor, emp, profile, chosenResources, "configured as Software Factory Engineer", at);

      // Lock the department manager slot and appoint the engineer as manager_alone of SOFTWARE_FACTORY.
      const slot = { role: "manager" as const, departmentId: dept.id };
      if (!(await this.appointments.lockSlot(orbitId, slot, "update"))) throw missing("Software Factory department");
      const existingAppt = await this.appointments.incumbent(orbitId, slot);
      if (existingAppt !== null) {
        throw conflictWith("appointment_conflict", "Software Factory already has an incumbent manager appointment.", { appointmentId: existingAppt.id });
      }
      const appointmentId = randomUUID();
      const slotRevision = await this.appointments.nextSlotRevision(orbitId, slot);
      const appt = Appointment.appoint({
        id: appointmentId,
        orbitId,
        role: "manager",
        departmentId: dept.id,
        employeeId,
        slotRevision,
        replaces: null,
        reason: "Appointed as the single permanent Software Factory Engineer.",
        by: actor.command.actor,
        at,
      });
      await this.appointments.insert(appt);
      await this.factory.attachEngineer(orbitId, pos.id, employeeId, req.resourceStrategy, actor.command.actor, at, pos.version);
      if (engineSubset !== null && engineSubset.installed && engineSubset.digest !== null && engineSubset.manifestValid && engineSubset.hooksExcluded) {
        const existingConsent = await this.factory.getEngineConsent(orbitId);
        if (existingConsent === null) {
          await this.factory.upsertEngineConsent({
            orbitId,
            digest: engineSubset.digest,
            engineVersion: engineSubset.version,
            approved: true,
            decidedBy: actor.command.actor,
            at,
            reason: "Owner granted initial Orbit Engine subset consent during Software Factory Engineer setup.",
          });
        }
      }
      await this.outbox.append(actor.command, appt.pullEvents());
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(
        actor,
        "factory.engineer.setup",
        "employee",
        employeeId,
        1,
        `${req.name} appointed manager of ${dept.name} on ${execution.runtime} ${execution.model} (strategy=${req.resourceStrategy})`,
      );
    });

    return this.readiness(orbitId);
  }

  // PATCH /api/factory/engineer — owner runtime, model, effort, or resource strategy/profile reconfiguration.
  async updateEngineer(actor: Actor, body: unknown, expectedVersion: number): Promise<FactoryReadinessView> {
    assertPerson(actor, "updates the Software Factory Engineer");
    const req = accepted(checkFactoryUpdateEngineer(body));
    const orbitId = actor.command.orbitId;
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId === null) throw conflictWith("engineer_not_configured", "Configure the Software Factory Engineer first.");
    const emp = await this.employees.get(orbitId, pos.employeeId);
    if (emp === null) throw missing("Software Factory Engineer");
    const currentProfile = await this.employees.profile(orbitId, emp.id, emp.data.profileRevision);
    if (currentProfile === null) throw missing("Profile revision");

    let currentVersion = expectedVersion;
    const profileChanged = req.name !== undefined || req.runtime !== undefined || req.connectionId !== undefined || req.model !== undefined || req.effort !== undefined || req.webSearch !== undefined;
    if (profileChanged) {
      const nextExecution = {
        ...currentProfile.execution,
        ...(req.runtime !== undefined ? { runtime: req.runtime } : {}),
        ...(req.connectionId !== undefined ? { connectionId: req.connectionId } : {}),
        ...(req.model !== undefined ? { model: req.model } : {}),
        ...(req.effort !== undefined ? { effort: req.effort } : {}),
        ...(req.webSearch !== undefined ? { webSearch: req.webSearch } : {}),
        orbitPlugin: false,
      };
      await this.hiring.update(
        actor,
        emp.id,
        {
          ...(req.name !== undefined ? { name: req.name } : {}),
          profile: { ...currentProfile, execution: nextExecution, canDelegate: false, maxAssistants: 0, canHirePermanent: false },
          note: req.note ?? "Factory configuration updated by owner.",
        },
        currentVersion,
      );
      currentVersion += 1;
    }
    if (req.resources !== undefined) {
      await this.hiring.updateResources(actor, emp.id, { resources: req.resources, note: req.note ?? "Factory resources updated by owner." }, currentVersion);
    }
    if (req.resourceStrategy !== undefined && req.resourceStrategy !== pos.resourceStrategy) {
      await this.governance.command(actor, "factory.engineer.strategy", pos.id, async () => {
        await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
        const locked = await this.factory.position(orbitId, true);
        if (locked === null) throw missing("Software Factory position");
        const at = new Date().toISOString();
        const v = await this.factory.setResourceStrategy(orbitId, locked.id, req.resourceStrategy!, at, locked.version);
        await this.outbox.touched(orbitId, ["roster"]);
        await this.governance.recorded(actor, "factory.engineer.strategy", "factory_position", locked.id, v, `strategy=${req.resourceStrategy}`);
      });
    }
    return this.readiness(orbitId);
  }

  // POST /api/factory/suspend — owner suspends Factory: stops new work, settles active attempt cleanly, closes tool door, preserves evidence.
  // The Factory stands still first, then its engineer: whoever looks in between finds the Factory suspended, never one whose
  // engineer is gone. (It goes on the other way round.)
  async suspend(actor: Actor, body: unknown): Promise<FactoryReadinessView> {
    assertPerson(actor, "suspends Software Factory");
    const req = accepted(checkFactorySuspension(body));
    const orbitId = actor.command.orbitId;
    const dept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND);
    const pos = await this.factory.position(orbitId);
    if (dept === null || dept.archivedAt !== null || pos === null) throw conflictWith("factory_unprovisioned", "Software Factory is turned off: enable Software Factory first.");
    await this.governance.command(actor, "factory.suspend", pos.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const locked = await this.factory.position(orbitId, true);
      if (locked === null) throw missing("Software Factory position");
      const at = new Date().toISOString();
      const v = await this.factory.setSuspended(orbitId, locked.id, at, req.reason || null, at, locked.version);
      await this.pullRequests.lookAgain(orbitId);
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(actor, "factory.suspend", "factory_position", locked.id, v, req.reason || "suspended");
    });
    if (pos.employeeId !== null) {
      const empId = pos.employeeId;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const emp = await this.employees.get(orbitId, empId);
        if (emp === null || (emp.data.employment !== "active" && emp.data.employment !== "probation")) break;
        try {
          await this.hiring.employment(
            actor,
            emp.id,
            { command: "suspend", reason: req.reason || "Software Factory suspended by owner.", held: req.held === "cancel" ? "cancel" : "keep_paused" },
            emp.data.version,
          );
          break;
        } catch (err) {
          if (pgCode(err) === "40P01" && attempt < 3) {
            await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
      this.hooks.changed(orbitId, { employeeId: empId, cause: "Software Factory suspended by owner" });
    }
    return this.readiness(orbitId);
  }

  // POST /api/factory/resume — explicit owner resumption of Software Factory. A pull request that was let go before does not go
  // on by itself with it: it is put before a person again (pull-request-worker.ts).
  async resume(actor: Actor, body: unknown): Promise<FactoryReadinessView> {
    assertPerson(actor, "resumes Software Factory");
    const req = accepted(checkFactorySuspension(body));
    const orbitId = actor.command.orbitId;
    const dept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND);
    const pos = await this.factory.position(orbitId);
    if (dept === null || dept.archivedAt !== null || pos === null) throw conflictWith("factory_unprovisioned", "Software Factory is turned off: enable Software Factory first.");
    if (pos.employeeId !== null) {
      const empId = pos.employeeId;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const emp = await this.employees.get(orbitId, empId);
        if (emp === null || emp.data.employment !== "suspended") break;
        try {
          await this.hiring.employment(
            actor,
            emp.id,
            { command: "reinstate", reason: req.reason || "Software Factory resumed by owner." },
            emp.data.version,
          );
          break;
        } catch (err) {
          if (pgCode(err) === "40P01" && attempt < 3) {
            await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    }
    await this.governance.command(actor, "factory.resume", pos.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const locked = await this.factory.position(orbitId, true);
      if (locked === null) throw missing("Software Factory position");
      const at = new Date().toISOString();
      const v = await this.factory.setSuspended(orbitId, locked.id, null, null, at, locked.version);
      await this.pullRequests.lookAgain(orbitId);
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(actor, "factory.resume", "factory_position", locked.id, v, req.reason || "resumed");
    });
    return this.readiness(orbitId);
  }

  // POST /api/factory/disable — owner turns off the optional Software Factory module cleanly and reversibly:
  // refuses if active/queued work orders exist; otherwise revokes the engineer's manager appointment, archives the
  // engineer (keeping desk/evidence read-only and releasing cache), detaches the position, and archives the department.
  async disable(actor: Actor, body: unknown): Promise<FactoryReadinessView> {
    assertPerson(actor, "disables Software Factory");
    const req = accepted(checkFactoryDisable(body));
    const orbitId = actor.command.orbitId;
    if (actor.owner === null) throw refused("owner_required", "Only the account's owner can disable Software Factory.");

    const existingDept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND);
    if (existingDept === null || existingDept.archivedAt !== null) {
      return this.readiness(orbitId);
    }

    const existingPos = await this.factory.position(orbitId);
    await this.assertNoActiveFactoryWork(orbitId, existingPos?.employeeId ?? null);

    // If an engineer is live, revoke its manager appointment and archive it first (releases cache & preserves desk).
    const empId = existingPos?.employeeId ?? null;
    if (empId !== null) {
      const emp = await this.employees.get(orbitId, empId);
      if (emp !== null && emp.data.employment !== "archived" && emp.data.employment !== "deleted") {
        await this.governance.command(actor, "factory.disable.revoke", existingDept.id, async () => {
          await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
          await this.assertNoActiveFactoryWork(orbitId, empId);
          const appt = await this.appointments.incumbent(orbitId, { role: "manager", departmentId: existingDept.id });
          if (appt !== null) {
            const at = new Date().toISOString();
            const before = appt.data.version;
            appt.move("revoke", actor.command.actor, req.reason || "Software Factory disabled by owner.", at);
            const v = await this.appointments.save(appt, before);
            await this.outbox.append(actor.command, appt.pullEvents().map((e) => ({ ...e, aggregateVersion: v })));
          }
        });

        for (let attempt = 0; attempt < 4; attempt += 1) {
          const current = await this.employees.get(orbitId, empId);
          if (current === null || current.data.employment === "archived" || current.data.employment === "deleted") break;
          try {
            await this.hiring.employment(
              actor,
              current.id,
              { command: "archive", reason: req.reason || "Software Factory disabled by owner." },
              current.data.version,
            );
            break;
          } catch (err) {
            if (pgCode(err) === "40P01" && attempt < 3) {
              await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
              continue;
            }
            throw err;
          }
        }
      }
    }

    await this.governance.command(actor, "factory.disable", existingDept.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const lockedDept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND, "update");
      if (lockedDept === null || lockedDept.archivedAt !== null) return;
      const lockedPos = await this.factory.position(orbitId, true);
      await this.assertNoActiveFactoryWork(orbitId, lockedPos?.employeeId ?? null);
      const at = new Date().toISOString();
      if (lockedPos !== null && (lockedPos.employeeId !== null || lockedPos.consentGrantedAt !== null || lockedPos.suspendedAt !== null)) {
        await this.factory.detachEngineer(orbitId, lockedPos.id, at, lockedPos.version);
      }
      const v = await this.departments.save({ ...lockedDept, archivedAt: at }, lockedDept.version, at);
      await this.outbox.append(actor.command, [{ type: "DepartmentArchived", aggregateType: "department", aggregateId: lockedDept.id, aggregateVersion: v, payload: { movedTo: null, members: 0, systemKind: FACTORY_SYSTEM_KIND } }]);
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(actor, "factory.disable", "department", lockedDept.id, v, req.reason || "disabled");
      if (empId !== null) {
        this.db.afterCommit(() => this.hooks.changed(orbitId, { employeeId: empId, cause: "Software Factory disabled by owner" }));
      }
    });

    return this.readiness(orbitId);
  }

  private async assertNoActiveFactoryWork(orbitId: string, employeeId: string | null): Promise<void> {
    const openOrders = await this.factory.countOpenOrders(orbitId);
    if (openOrders > 0) {
      throw conflictWith("factory_has_active_orders", `Software Factory has ${openOrders} open work order(s): finish or cancel them before disabling Software Factory.`, { openOrders });
    }
    if (employeeId !== null) {
      const held = await this.db.one(
        "SELECT id, state FROM workforce.assignments WHERE account_id = $1 AND employee_id = $2 AND state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL') ORDER BY state = 'CANCELLING' LIMIT 1",
        [orbitId, employeeId],
      );
      if (held?.state === "CANCELLING") throw conflictWith("factory_has_active_orders", "The Software Factory Engineer is still being stopped on work that was cancelled: try again in a moment.");
      if (held !== null) {
        throw conflictWith("factory_has_active_orders", "The Software Factory Engineer still has open work: finish or cancel it before disabling Software Factory.");
      }
    }
  }
}
