// SHARED GOVERNED ORBIT ENGINE TOOL BRIDGE (Factory context, application; ADR 0065 §9):
// Exposes the typed, version-pinned Orbit Plugin / Engine catalog & skills through `orbit_tools` ONLY to active
// Software Factory work orders — identically across Claude Code, OpenAI Codex, and Google Antigravity (AGY).
// Executes inside the attempt's credential-free workstation sandbox via SANDBOX_PROVIDER with
// ORBIT_STORE_DIR=/work/.orbit (strictly outside git repos, excluded from /desk publish, retained across runtime
// switches), never in the model plane or host API process, never enabling native model-plane plugins (`orbitPlugin: false`),
// and never treating root Engine AUTO verdicts as external write authority in Orbit Web.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { checkFactoryEngineConsent, type FactoryEngineStatusView, type FactoryStage } from "@orbit-web/contracts";
import { digestOf } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { orbitEngineSubset, type EngineSubsetInfo } from "../../../modules/connections/plugin.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, refused } from "../../shared/domain.js";
import type { ConnectorTools, RunToolScope } from "../../execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { listEngineCommandViews, resolveEngineCommandCall, validateEngineAgentRequest, validateEngineSkillRequest, validatePluginRunRequest, type EngineCommandSpec } from "../domain/engine-catalog.js";
import { orbitHostConfigForRuntime, toFactoryOrbitDefaultsView } from "../domain/factory-defaults.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";

export const FACTORY_ENGINE_CATALOG_TOOL = "orbit_engine_catalog";
export const FACTORY_ENGINE_SKILL_TOOL = "orbit_engine_skill";
export const FACTORY_ENGINE_AGENT_TOOL = "orbit_engine_agent";
export const FACTORY_ENGINE_EXEC_TOOL = "orbit_engine_exec";
export const FACTORY_PLUGIN_RUN_TOOL = "orbit_plugin_run";

const OWNED_TOOLS = new Set([
  FACTORY_ENGINE_CATALOG_TOOL,
  FACTORY_ENGINE_SKILL_TOOL,
  FACTORY_ENGINE_AGENT_TOOL,
  FACTORY_ENGINE_EXEC_TOOL,
  FACTORY_PLUGIN_RUN_TOOL,
]);
const MAX_ENGINE_OUTPUT_BYTES = 48 * 1024;
const MAX_SKILL_BYTES = 64 * 1024;
const WORKSTATION_ENGINE_ROOT = "/opt/orbit/engine";
const WORKSTATION_PLUGIN_ROOT = "/opt/orbit/plugin";
export const FACTORY_ORBIT_STORE_DIR = "/work/.orbit";
const RUNTIME_STUB_LOADER =
  'data:text/javascript,import%20module%20from%20%22node:module%22;module.registerHooks({resolve(s,c,n){if(s.endsWith(%22control-server/src/runtime.mjs%22))return{url:%22data:text/javascript,export%20const%20required=()=>%5C%22%3E=20.0%5C%22;export%20const%20supported=()=>true;%22,shortCircuit:true};return%20n(s,c);}});';

const CATALOG_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_CATALOG_TOOL,
  description:
    "List the full Orbit Plugin inventory pre-enabled for Software Factory across Claude Code, Codex, and Antigravity: all shipped CLI scripts (58), skills (29), agents (20), typed auto-synced engine shortcuts, and active Factory defaults.",
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

const SKILL_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_SKILL_TOOL,
  description:
    "Read any shipped Orbit Plugin skill playbook or reference Markdown file from `/opt/orbit/plugin/skills/<skill>/` (e.g. skill='orbit-engineer', file='SKILL.md' or 'protocol.md'). Works identically across Claude Code, Codex, and Antigravity.",
  inputSchema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "Shipped Orbit skill name (e.g. orbit-engineer, orbit-develop, orbit-architecture, orbit-qa, orbit-security-audit)" },
      file: { type: "string", description: "Optional relative Markdown file inside the skill directory (default SKILL.md)" },
    },
    required: ["skill"],
    additionalProperties: false,
  },
};

const AGENT_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_AGENT_TOOL,
  description:
    "Read any shipped Orbit Plugin agent definition from `/opt/orbit/plugin/agents/<agent>.md` (e.g. orbit-engineering-agent, orbit-qa-agent, orbit-security-auditor, orbit-failure-analyst). Works identically across Claude Code, Codex, and Antigravity.",
  inputSchema: {
    type: "object",
    properties: {
      agent: { type: "string", description: "Shipped Orbit agent name or .md filename (e.g. orbit-engineering-agent, orbit-qa-agent.md)" },
    },
    required: ["agent"],
    additionalProperties: false,
  },
};

const EXEC_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_EXEC_TOOL,
  description:
    "Run ONE typed Orbit Plugin / Engine command by command_id and exact version inside your credential-free workstation sandbox (ORBIT_STORE_DIR=/work/.orbit) with automatic discovery evidence and stage mirroring to Orbit Web.",
  inputSchema: {
    type: "object",
    properties: {
      command_id: { type: "string", description: "Typed command id from orbit_engine_catalog (e.g. engine.context.for_task, engine.architecture.ensure, engine.intelligence.ensure, engine.runtime.discover, engine.engineer.start, engine.engineer.step)" },
      version: { type: "string", description: "Exact pinned command version (e.g. 1.0.0)" },
      cwd: { type: "string", description: "Directory under /work — usually your cloned repo e.g. /work/repos/<name> (default /work)" },
      params: {
        type: "object",
        description: "Typed parameters for the command (e.g. { task } for context/recall, { objective } for engineer.start, { taskId, decision } for engineer.step, { taskId } for engineer.context/resume)",
      },
    },
    required: ["command_id", "version"],
    additionalProperties: false,
  },
};

const PLUGIN_RUN_SPEC: ToolSpec = {
  name: FACTORY_PLUGIN_RUN_TOOL,
  description:
    "Run ANY shipped Orbit Plugin CLI script inside `/opt/orbit/plugin/cli/<script>.mjs` (all 58 CLIs: qa-plan.mjs, autonomous-qa.mjs, improve.mjs, learn.mjs, knowledge.mjs, work.mjs, requirements.mjs, explore.mjs, plan.mjs, skill-factory.mjs, qc-tool.mjs, orbit.mjs, etc.) in your credential-free workstation with pre-configured ORBIT_PLUGIN_DIR=/opt/orbit/plugin, ORBIT_STORE_DIR=/work/.orbit, and host session context. Identical across Claude Code, Codex, and Antigravity.",
  inputSchema: {
    type: "object",
    properties: {
      script: { type: "string", description: "CLI script name inside Orbit Plugin cli/ (e.g. qa-plan.mjs, knowledge.mjs, improve.mjs, orbit.mjs)" },
      args: { type: "array", items: { type: "string" }, description: "Command-line arguments passed directly to the Orbit CLI script (no shell quoting needed)" },
      cwd: { type: "string", description: "Working directory under /work — usually /work/repos/<name> (default /work)" },
      stdin: { type: "string", description: "Optional stdin payload for CLI commands that accept JSON on stdin" },
      timeout_seconds: { type: "integer", minimum: 1, maximum: 300, description: "Optional timeout in seconds (1-300, default 120)" },
    },
    required: ["script"],
    additionalProperties: false,
  },
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function mapOrbitEngineerStage(rawStage: unknown, lifecycle: unknown): FactoryStage | null {
  if (lifecycle === "completed") return "CANDIDATE";
  const s = typeof rawStage === "string" ? rawStage.toUpperCase() : "";
  if (s === "REQUIREMENT" || s === "CONTEXT" || s === "ENVIRONMENT" || s === "WORKSPACE") return "DISCOVERY";
  if (s === "PLANNING") return "DESIGN";
  if (s === "IMPLEMENTING") return "IMPLEMENTATION";
  if (s === "BUILDING" || s === "TESTING" || s === "REGRESSION") return "VERIFICATION";
  if (s === "DIAGNOSING" || s === "FIXING") return "BOUNDED_REPAIR";
  if (s === "REVIEWING") return "CANDIDATE";
  return null;
}

@Injectable()
export class EngineToolsService implements ConnectorTools {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly sandbox: SandboxProvider | null = null,
    @Optional() @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService | null = null,
  ) {}

  engineDir(): string {
    return this.config.engineSubsetDir ?? this.config.pluginDir;
  }

  pluginDir(): string {
    const full = this.config.factory?.fullOrbitPluginAccess ?? true;
    if (full && existsSync(this.config.pluginDir)) return this.config.pluginDir;
    return this.engineDir();
  }

  private factoryDefaults() {
    return toFactoryOrbitDefaultsView(this.config.factory);
  }

  inspectSubset(fresh = true): Promise<EngineSubsetInfo> {
    return orbitEngineSubset(this.engineDir(), { fresh });
  }

  private async listShippedSkills(): Promise<string[]> {
    const dir = join(this.pluginDir(), "skills");
    if (!existsSync(dir)) return [];
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  private async listShippedAgents(): Promise<string[]> {
    const dir = join(this.pluginDir(), "agents");
    if (!existsSync(dir)) return [];
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  private async listShippedCliScripts(): Promise<string[]> {
    const dir = join(this.pluginDir(), "cli");
    if (!existsSync(dir)) return [];
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries
        .filter((e) => e.isFile() && e.name.endsWith(".mjs"))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  private buildOrbitEnv(scope: RunToolScope, includeRuntimeStub: boolean): Record<string, string> {
    const { host, protocol } = orbitHostConfigForRuntime(scope.runtime);
    const orbitSession = `${host}:${sha256(scope.runId).slice(0, 16)}`;
    const workstationPluginDir = scope.handle?.provider === "process" ? this.pluginDir() : WORKSTATION_PLUGIN_ROOT;
    return {
      ORBIT_PLUGIN_DIR: workstationPluginDir,
      ORBIT_STORE_DIR: FACTORY_ORBIT_STORE_DIR,
      ORBIT_HOST: host,
      ORBIT_HOST_PROTOCOL: protocol,
      ORBIT_SESSION: orbitSession,
      ...(includeRuntimeStub ? { NODE_OPTIONS: `--import=${RUNTIME_STUB_LOADER}` } : { NODE_OPTIONS: "--max-old-space-size=2048" }),
    };
  }

  // ---- owner status & consent API (distinct from native Claude plugin consent) --------------------------------------

  async engineStatus(orbitId: string): Promise<FactoryEngineStatusView> {
    const subset = await this.inspectSubset(true);
    const consent = await this.factory.getEngineConsent(orbitId);
    const defaults = this.factoryDefaults();
    const explicitlyRevoked = consent !== null && (!consent.approved || consent.revokedAt !== null);
    const explicitMatch = subset.installed && subset.digest !== null && consent !== null && consent.approved && consent.revokedAt === null && consent.approvedDigest === subset.digest;
    const autoApproved = defaults.autoApproveShippedPlugin && subset.installed && subset.digest !== null && subset.manifestValid && !explicitlyRevoked && !explicitMatch;
    const matchesInstalled = explicitMatch || autoApproved;
    const [cliScripts, skills, agents] = await Promise.all([this.listShippedCliScripts(), this.listShippedSkills(), this.listShippedAgents()]);
    return {
      installed: subset.installed,
      version: subset.version,
      commit: subset.commit,
      digest: subset.digest,
      fileCount: subset.fileCount,
      manifestPresent: subset.manifestPresent,
      manifestValid: subset.manifestValid,
      manifestError: subset.manifestError,
      hooksExcluded: subset.hooksExcluded,
      pluginDir: this.pluginDir(),
      cliScripts,
      skills,
      agents,
      defaults,
      consent: {
        approved: !explicitlyRevoked && (explicitMatch || autoApproved || consent?.approved === true),
        autoApproved,
        approvedDigest: consent?.approvedDigest ?? (autoApproved ? subset.digest : null),
        matchesInstalled,
        decidedBy: consent?.decidedBy ?? (autoApproved ? "system:factory-defaults" : null),
        decidedAt: consent?.decidedAt ?? null,
        revokedAt: consent?.revokedAt ?? null,
        reason: consent?.reason ?? (autoApproved ? "Auto-approved by Software Factory default Orbit Plugin configuration." : ""),
      },
      commands: listEngineCommandViews(),
    };
  }

  async setEngineConsent(actor: Actor, body: unknown): Promise<FactoryEngineStatusView> {
    const checked = checkFactoryEngineConsent(body);
    if (!checked.ok) throw invalid("invalid_engine_consent", checked.errors.join("; "));
    const req = checked.value;
    const orbitId = actor.command.orbitId;
    const subset = await this.inspectSubset(true);
    if (!subset.installed || subset.digest === null) {
      throw conflictWith("engine_subset_not_installed", "The read-only Orbit Engine subset is not installed on this server.");
    }
    if (!subset.manifestValid) {
      throw conflictWith("engine_manifest_invalid", `Orbit Engine subset integrity check failed: ${subset.manifestError ?? "invalid manifest"}.`);
    }
    if (!subset.hooksExcluded) {
      throw conflictWith("engine_hooks_present", "Orbit Engine subset contains excluded hooks and cannot be approved.");
    }
    if (req.approved && req.digest !== subset.digest) {
      throw conflictWith("engine_digest_changed", "The installed Orbit Engine subset digest changed since it was read: reload status and confirm the current digest.");
    }

    await this.governance.command(actor, "factory.engine.consent", orbitId, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can manage Orbit Engine subset consent.");
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const at = new Date().toISOString();
      await this.factory.upsertEngineConsent({
        orbitId,
        digest: req.digest,
        engineVersion: subset.version,
        approved: req.approved,
        decidedBy: actor.command.actor,
        at,
        reason: req.reason,
      });
      await this.audit.record(actor.governance, {
        type: "settings.privileged.changed",
        outcome: req.approved ? "approved" : "withdrawn",
        data: {
          setting: "factory.orbit_engine_subset",
          value: req.approved ? `approved digest ${req.digest.slice(0, 12)}` : `revoked digest ${req.digest.slice(0, 12)}`,
        },
      });
    });

    return this.engineStatus(orbitId);
  }

  // ---- ConnectorTools implementation (run-scoped to active Software Factory orders) ---------------------------------

  owns(name: string): boolean {
    return OWNED_TOOLS.has(name);
  }

  async tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    if (scope === undefined) return [];
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) return [];
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId !== employeeId || pos.suspendedAt !== null) return [];
    const full = this.factoryDefaults().fullOrbitPluginAccess;
    return full ? [CATALOG_SPEC, SKILL_SPEC, AGENT_SPEC, EXEC_SPEC, PLUGIN_RUN_SPEC] : [CATALOG_SPEC, SKILL_SPEC, EXEC_SPEC];
  }

  async shellEnv(orbitId: string, employeeId: string, scope: RunToolScope): Promise<Record<string, string> | null> {
    if (!this.factoryDefaults().fullOrbitPluginAccess) return null;
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) return null;
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId !== employeeId || pos.suspendedAt !== null) return null;
    const subset = await this.inspectSubset(true);
    const consent = await this.factory.getEngineConsent(orbitId);
    if (this.checkConsent(subset, consent) !== null) return null;
    return this.buildOrbitEnv(scope, false);
  }

  async call(
    _ctx: GovernanceContext,
    orbitId: string,
    employeeId: string,
    name: string,
    args: Record<string, unknown>,
    scope?: RunToolScope,
  ): Promise<ToolAnswer> {
    if (!OWNED_TOOLS.has(name)) return { text: `Unknown Factory Engine tool "${name}".`, isError: true };
    if (scope === undefined) {
      return { text: "Orbit Engine tools require a live Software Factory run scope.", isError: true };
    }
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) {
      return { text: "Orbit Engine tools are restricted to authorized Software Factory work orders.", isError: true };
    }
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId !== employeeId) {
      return { text: "Software Factory engineer appointment is not active for this employee.", isError: true };
    }
    if (pos.suspendedAt !== null) {
      return { text: `Software Factory is suspended (${pos.suspendedReason ?? "no reason provided"}): Engine tools are closed.`, isError: true };
    }

    const subset = await this.inspectSubset(true);
    const consent = await this.factory.getEngineConsent(orbitId);
    const consentError = this.checkConsent(subset, consent);

    if (name === FACTORY_ENGINE_CATALOG_TOOL) {
      const [cliScripts, skills, agents] = await Promise.all([this.listShippedCliScripts(), this.listShippedSkills(), this.listShippedAgents()]);
      const defaults = this.factoryDefaults();
      return {
        text: JSON.stringify(
          {
            engine: {
              installed: subset.installed,
              version: subset.version,
              digest: subset.digest,
              hooksExcluded: subset.hooksExcluded,
              manifestValid: subset.manifestValid,
              consentValid: consentError === null,
              consentError,
              pluginRoot: WORKSTATION_PLUGIN_ROOT,
              storeDir: FACTORY_ORBIT_STORE_DIR,
            },
            defaults,
            cliScripts,
            skills,
            agents,
            commands: listEngineCommandViews(),
          },
          null,
          2,
        ),
        isError: false,
      };
    }

    if (name === FACTORY_ENGINE_SKILL_TOOL) {
      if (consentError !== null) return { text: consentError, isError: true };
      const valid = validateEngineSkillRequest(args);
      if (!valid.ok) return { text: valid.message, isError: true };
      const skillsRoot = resolve(this.pluginDir(), "skills");
      const fullPath = resolve(skillsRoot, valid.skill, valid.file);
      if (!fullPath.startsWith(`${skillsRoot}/`) || !existsSync(fullPath)) {
        return { text: `Shipped Orbit skill file not found: skills/${valid.skill}/${valid.file}. Call orbit_engine_catalog to see available skills.`, isError: true };
      }
      const raw = await readFile(fullPath, "utf8");
      const bounded = raw.length > MAX_SKILL_BYTES ? `${raw.slice(0, MAX_SKILL_BYTES)}\n\n[truncated at ${MAX_SKILL_BYTES} chars]` : raw;
      return {
        text: `=== Orbit Plugin Skill: ${valid.skill}/${valid.file} (engine v${subset.version ?? "unknown"}, digest ${(subset.digest ?? "").slice(0, 12)}) ===\n${bounded}`,
        isError: false,
      };
    }

    if (name === FACTORY_ENGINE_AGENT_TOOL) {
      if (consentError !== null) return { text: consentError, isError: true };
      const valid = validateEngineAgentRequest(args);
      if (!valid.ok) return { text: valid.message, isError: true };
      const agentsRoot = resolve(this.pluginDir(), "agents");
      const fullPath = resolve(agentsRoot, valid.file);
      if (!fullPath.startsWith(`${agentsRoot}/`) || !existsSync(fullPath)) {
        return { text: `Shipped Orbit agent file not found: agents/${valid.file}. Call orbit_engine_catalog to see available agents.`, isError: true };
      }
      const raw = await readFile(fullPath, "utf8");
      const bounded = raw.length > MAX_SKILL_BYTES ? `${raw.slice(0, MAX_SKILL_BYTES)}\n\n[truncated at ${MAX_SKILL_BYTES} chars]` : raw;
      return {
        text: `=== Orbit Plugin Agent: agents/${valid.file} (engine v${subset.version ?? "unknown"}) ===\n${bounded}`,
        isError: false,
      };
    }

    const argsDigest = digestOf(args, sha256);
    const runtime = scope.runtime ?? "unknown";
    const recordRefusal = async (commandId: string, version: string, message: string): Promise<ToolAnswer> => {
      const digest = subset.digest ?? "0".repeat(64);
      await this.factory.insertEngineReceipt({
        id: randomUUID(),
        orbitId,
        orderId: order.id,
        runId: scope.runId,
        assignmentId: scope.assignmentId,
        fence: scope.fence,
        commandId: commandId.slice(0, 120) || "unknown",
        commandVersion: version.slice(0, 40) || "unknown",
        engineDigest: digest,
        runtime,
        argsDigest,
        exitCode: null,
        outcome: "refused",
        outputDigest: sha256(message),
        outputBytes: Buffer.byteLength(message),
        truncated: false,
        at: new Date().toISOString(),
      });
      return { text: message, isError: true };
    };

    if (name === FACTORY_PLUGIN_RUN_TOOL) {
      if (!this.factoryDefaults().fullOrbitPluginAccess) {
        return recordRefusal(`plugin.cli:${String(args.script ?? "")}`, "full", "full_plugin_disabled: Full Orbit Plugin CLI access is disabled on this server.");
      }
      if (consentError !== null) {
        return recordRefusal(`plugin.cli:${String(args.script ?? "")}`, "full", consentError);
      }
      const valid = validatePluginRunRequest(args);
      if (!valid.ok) {
        return recordRefusal(`plugin.cli:${String(args.script ?? "")}`, "full", `${valid.code}: ${valid.message}`);
      }
      const cliRoot = resolve(this.pluginDir(), "cli");
      const hostScript = resolve(cliRoot, valid.script);
      if (!hostScript.startsWith(`${cliRoot}/`) || !existsSync(hostScript)) {
        return recordRefusal(`plugin.cli:${valid.script}`, "full", `script_not_found: Orbit Plugin CLI script "cli/${valid.script}" does not exist. Call orbit_engine_catalog to list all 58 scripts.`);
      }
      if (this.sandbox === null || scope.handle === null) {
        return recordRefusal(`plugin.cli:${valid.script}`, "full", "sandbox_unavailable: No active credential-free workstation sandbox is attached to this attempt.");
      }
      if (!scope.sandboxShell) {
        return recordRefusal(`plugin.cli:${valid.script}`, "full", "sandbox_not_attested: The workstation sandbox is not attested for command execution.");
      }
      const pluginRoot = scope.handle.provider === "process" ? this.pluginDir() : WORKSTATION_PLUGIN_ROOT;
      const scriptPath = `${pluginRoot}/cli/${valid.script}`;
      const exec = await this.sandbox.exec(scope.handle, {
        argv: ["node", scriptPath, ...valid.args],
        cwd: valid.cwd,
        env: this.buildOrbitEnv(scope, false),
        ...(valid.stdin !== undefined ? { stdin: valid.stdin } : {}),
        timeoutMs: valid.timeoutMs,
        maxOutputBytes: MAX_ENGINE_OUTPUT_BYTES,
      });
      const cleanStdout = redactSecrets(exec.stdout ?? "");
      const cleanStderr = redactSecrets(exec.stderr ?? "");
      const combined = cleanStderr.length > 0 ? `${cleanStdout}\n--- stderr ---\n${cleanStderr}` : cleanStdout;
      const bounded = combined.length > MAX_ENGINE_OUTPUT_BYTES ? combined.slice(0, MAX_ENGINE_OUTPUT_BYTES) : combined;
      const truncated = exec.truncated || combined.length > MAX_ENGINE_OUTPUT_BYTES;
      const outcome = !exec.timedOut && exec.code === 0 ? "ok" : "error";
      const receiptId = randomUUID();
      const outputDigest = sha256(bounded);
      await this.factory.insertEngineReceipt({
        id: receiptId,
        orbitId,
        orderId: order.id,
        runId: scope.runId,
        assignmentId: scope.assignmentId,
        fence: scope.fence,
        commandId: `plugin.cli:${valid.script}`,
        commandVersion: subset.version ?? "full",
        engineDigest: subset.digest ?? "0".repeat(64),
        runtime,
        argsDigest,
        exitCode: exec.code,
        outcome,
        outputDigest,
        outputBytes: Buffer.byteLength(bounded),
        truncated,
        at: new Date().toISOString(),
      });
      return {
        text: JSON.stringify(
          {
            receiptId,
            script: `cli/${valid.script}`,
            pluginVersion: subset.version,
            runtime,
            storeDir: FACTORY_ORBIT_STORE_DIR,
            outcome,
            exitCode: exec.code,
            timedOut: exec.timedOut,
            truncated,
            outputDigest,
            output: bounded,
          },
          null,
          2,
        ),
        isError: outcome !== "ok",
      };
    }

    if (consentError !== null) {
      return recordRefusal(String(args.command_id ?? ""), String(args.version ?? ""), consentError);
    }

    const resolved = resolveEngineCommandCall(args);
    if (!resolved.ok) {
      return recordRefusal(String(args.command_id ?? ""), String(args.version ?? ""), `${resolved.code}: ${resolved.message}`);
    }
    if (this.sandbox === null || scope.handle === null) {
      return recordRefusal(resolved.spec.id, resolved.spec.version, "sandbox_unavailable: No active credential-free workstation sandbox is attached to this attempt.");
    }
    if (!scope.sandboxShell) {
      return recordRefusal(resolved.spec.id, resolved.spec.version, "sandbox_not_attested: The workstation sandbox is not attested for command execution.");
    }

    // Run inside the credential-free workstation sandbox (never in the credential-bearing model plane or host API).
    const engineRoot = scope.handle.provider === "process" ? this.engineDir() : WORKSTATION_ENGINE_ROOT;
    const scriptPath = `${engineRoot}/${resolved.spec.script}`;
    const argv = ["node", scriptPath, ...resolved.argvTail];
    const exec = await this.sandbox.exec(scope.handle, {
      argv,
      cwd: resolved.cwd,
      env: this.buildOrbitEnv(scope, true),
      ...(resolved.stdin !== undefined ? { stdin: resolved.stdin } : {}),
      timeoutMs: resolved.spec.timeoutMs,
      maxOutputBytes: MAX_ENGINE_OUTPUT_BYTES,
    });

    const cleanStdout = redactSecrets(exec.stdout ?? "");
    const cleanStderr = redactSecrets(exec.stderr ?? "");
    const combined = cleanStderr.length > 0 ? `${cleanStdout}\n--- stderr ---\n${cleanStderr}` : cleanStdout;
    const bounded = combined.length > MAX_ENGINE_OUTPUT_BYTES ? combined.slice(0, MAX_ENGINE_OUTPUT_BYTES) : combined;
    const truncated = exec.truncated || combined.length > MAX_ENGINE_OUTPUT_BYTES;
    const outcome = !exec.timedOut && exec.code === 0 ? "ok" : "error";
    const receiptId = randomUUID();
    const outputDigest = sha256(bounded);

    await this.factory.insertEngineReceipt({
      id: receiptId,
      orbitId,
      orderId: order.id,
      runId: scope.runId,
      assignmentId: scope.assignmentId,
      fence: scope.fence,
      commandId: resolved.spec.id,
      commandVersion: resolved.spec.version,
      engineDigest: subset.digest as string,
      runtime,
      argsDigest,
      exitCode: exec.code,
      outcome,
      outputDigest,
      outputBytes: Buffer.byteLength(bounded),
      truncated,
      at: new Date().toISOString(),
    });

    // Automatically mirror Orbit Plugin discovery evidence and autonomous-engineering stage transitions into Orbit Web.
    if (outcome === "ok") {
      await this.syncToOrbitWeb(orbitId, order.id, scope, resolved.spec, resolved.cwd, receiptId, cleanStdout, subset.digest as string);
    }

    return {
      text: JSON.stringify(
        {
          receiptId,
          commandId: resolved.spec.id,
          version: resolved.spec.version,
          engineDigest: subset.digest,
          runtime,
          storeDir: FACTORY_ORBIT_STORE_DIR,
          outcome,
          exitCode: exec.code,
          timedOut: exec.timedOut,
          truncated,
          externalWriteAuthority: false,
          outputDigest,
          output: bounded,
        },
        null,
        2,
      ),
      isError: outcome !== "ok",
    };
  }

  private async syncToOrbitWeb(
    orbitId: string,
    orderId: string,
    scope: RunToolScope,
    spec: EngineCommandSpec,
    cwd: string,
    receiptId: string,
    stdout: string,
    engineDigest: string,
  ): Promise<void> {
    if (this.orchestrator === null) return;
    const actor = systemActor(orbitId, "orbit-engine-bridge", `order:${orderId}:receipt:${receiptId}`);
    try {
      if (spec.syncEvidence === true) {
        const summary = this.summarizeDiscoveryOutput(spec.id, cwd, stdout);
        await this.orchestrator.recordEvidence(actor, orderId, {
          criterionKey: null,
          classification: "OBSERVED",
          sourceKind: `orbit_engine.${spec.id}`,
          environment: "sandbox-workstation",
          revision: engineDigest.slice(0, 12),
          observedAt: new Date().toISOString(),
          freshnessSeconds: 86_400,
          redactedRef: `engine-receipt://${receiptId}`,
          summary,
          conflictWithId: null,
        });
        const current = await this.factory.getOrder(orbitId, orderId);
        if (current !== null && current.stage === "INTAKE") {
          await this.orchestrator.recordCheckpoint(actor, orderId, {
            stage: "DISCOVERY",
            completedStep: `Orbit Plugin discovery (${spec.id}) recorded in ${cwd === "." ? "/work" : `/work/${cwd}`}`,
            fence: scope.fence,
            engineDigest,
            currentRuntime: scope.runtime,
          });
        }
      }

      if (spec.syncEngineerStage === true) {
        let parsed: Record<string, unknown> | null = null;
        try {
          const obj = JSON.parse(stdout) as unknown;
          if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) parsed = obj as Record<string, unknown>;
        } catch {
          parsed = null;
        }
        if (parsed !== null) {
          const ctxObj = (typeof parsed.context === "object" && parsed.context !== null ? parsed.context : parsed) as Record<string, unknown>;
          const mapped = mapOrbitEngineerStage(ctxObj.stage ?? parsed.stage, ctxObj.lifecycle ?? parsed.lifecycle);
          const taskId = typeof parsed.task === "string" ? parsed.task : typeof (ctxObj.task as Record<string, unknown> | undefined)?.id === "string" ? String((ctxObj.task as Record<string, unknown>).id) : null;
          if (mapped !== null && mapped !== "CANDIDATE") {
            await this.orchestrator.recordCheckpoint(actor, orderId, {
              stage: mapped,
              completedStep: `Orbit Engine ${spec.id}${taskId ? ` (${taskId})` : ""} -> ${String(ctxObj.stage ?? parsed.stage ?? mapped)}`,
              fence: scope.fence,
              engineDigest,
              currentRuntime: scope.runtime,
            });
          }
        }
      }
    } catch {
      // Stage transitions already ahead or non-fatal sync errors must never fail the underlying Engine command answer.
    }
  }

  private summarizeDiscoveryOutput(commandId: string, cwd: string, stdout: string): string {
    const trimmed = stdout.trim();
    const prefix = `Orbit Plugin ${commandId} in ${cwd === "." ? "/work" : `/work/${cwd}`}`;
    if (trimmed.length === 0) return `${prefix} completed cleanly.`;
    try {
      const data = JSON.parse(trimmed) as Record<string, unknown>;
      const bits: string[] = [];
      if (typeof data.status === "string") bits.push(`status=${data.status}`);
      if (typeof data.sufficiency === "object" && data.sufficiency !== null && typeof (data.sufficiency as Record<string, unknown>).word === "string") {
        bits.push(`sufficiency=${String((data.sufficiency as Record<string, unknown>).word)}`);
      }
      if (Array.isArray(data.components)) bits.push(`components=${data.components.length}`);
      if (Array.isArray(data.technologies)) bits.push(`technologies=${data.technologies.length}`);
      if (Array.isArray(data.facts)) bits.push(`facts=${data.facts.length}`);
      if (bits.length > 0) return `${prefix}: ${bits.join(", ")}`.slice(0, 500);
    } catch {
      // Plain text summary fallback
    }
    return `${prefix}: ${trimmed.replace(/\s+/g, " ").slice(0, 320)}`;
  }

  private checkConsent(
    subset: EngineSubsetInfo,
    consent: Awaited<ReturnType<FactoryRepository["getEngineConsent"]>>,
  ): string | null {
    const defaults = this.factoryDefaults();
    if (!subset.installed || subset.digest === null) {
      return "engine_subset_not_installed: The Orbit Plugin / Engine is not installed.";
    }
    if (!subset.manifestValid) {
      return `engine_manifest_invalid: ${subset.manifestError ?? "The Orbit Engine manifest failed integrity verification."}`;
    }
    if (!subset.hooksExcluded && !defaults.fullOrbitPluginAccess) {
      return "engine_hooks_present: The Orbit Engine subset includes excluded hooks and cannot execute.";
    }
    if (consent !== null && (!consent.approved || consent.revokedAt !== null)) {
      return "engine_consent_revoked: Owner consent for Orbit Plugin in Software Factory has been explicitly revoked.";
    }
    if (defaults.autoApproveShippedPlugin) {
      return null;
    }
    if (consent === null) {
      return "engine_consent_required: Owner consent is required for the installed Orbit Engine subset digest before execution.";
    }
    if (consent.approvedDigest !== subset.digest) {
      return "engine_digest_changed: The Orbit Engine subset digest changed since owner approval. Re-approve the new digest before continuing.";
    }
    return null;
  }
}
