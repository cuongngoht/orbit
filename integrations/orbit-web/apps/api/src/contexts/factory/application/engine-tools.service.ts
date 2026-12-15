// SHARED GOVERNED ORBIT ENGINE TOOL BRIDGE (Factory context, application; ADR 0065 §9):
// Exposes the small, typed, version-pinned Orbit Engine catalog through `orbit_tools` ONLY to active Software Factory
// work orders. Executes inside the attempt's credential-free workstation sandbox via SANDBOX_PROVIDER, never on the
// model plane or host API process, never enabling native model-plane plugins (`orbitPlugin: false`), and never treating
// root Engine AUTO verdicts as external write authority in Orbit Web.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { checkFactoryEngineConsent, type FactoryEngineStatusView } from "@orbit-web/contracts";
import { digestOf } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { orbitEngineSubset, type EngineSubsetInfo } from "../../../modules/connections/plugin.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, refused } from "../../shared/domain.js";
import type { ConnectorTools, RunToolScope } from "../../execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { listEngineCommandViews, resolveEngineCommandCall } from "../domain/engine-catalog.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";

export const FACTORY_ENGINE_CATALOG_TOOL = "orbit_engine_catalog";
export const FACTORY_ENGINE_EXEC_TOOL = "orbit_engine_exec";

const OWNED_TOOLS = new Set([FACTORY_ENGINE_CATALOG_TOOL, FACTORY_ENGINE_EXEC_TOOL]);
const MAX_ENGINE_OUTPUT_BYTES = 32 * 1024;
const WORKSTATION_ENGINE_ROOT = "/opt/orbit/engine";

const CATALOG_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_CATALOG_TOOL,
  description:
    "List the pinned, read-only Orbit Engine commands available to this Software Factory work order along with the verified Engine subset digest.",
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

const EXEC_SPEC: ToolSpec = {
  name: FACTORY_ENGINE_EXEC_TOOL,
  description:
    "Run ONE pinned, read-only Orbit Engine command by command_id and exact version inside your credential-free workstation sandbox. Unknown commands and arbitrary flags are denied; root Engine AUTO decisions grant no external write authority.",
  inputSchema: {
    type: "object",
    properties: {
      command_id: { type: "string", description: "Pinned command id from orbit_engine_catalog (e.g. engine.discovery.dsl)" },
      version: { type: "string", description: "Exact pinned command version (e.g. 1.0.0)" },
      cwd: { type: "string", description: "Optional directory under /work (default /work)" },
    },
    required: ["command_id", "version"],
    additionalProperties: false,
  },
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

@Injectable()
export class EngineToolsService implements ConnectorTools {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly sandbox: SandboxProvider | null = null,
  ) {}

  engineDir(): string {
    return this.config.engineSubsetDir ?? this.config.pluginDir;
  }

  inspectSubset(fresh = true): Promise<EngineSubsetInfo> {
    return orbitEngineSubset(this.engineDir(), { fresh });
  }

  // ---- owner status & consent API (distinct from native Claude plugin consent) --------------------------------------

  async engineStatus(orbitId: string): Promise<FactoryEngineStatusView> {
    const subset = await this.inspectSubset(true);
    const consent = await this.factory.getEngineConsent(orbitId);
    const matchesInstalled = subset.installed && subset.digest !== null && consent !== null && consent.approved && consent.revokedAt === null && consent.approvedDigest === subset.digest;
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
      consent: {
        approved: consent?.approved === true && consent.revokedAt === null,
        approvedDigest: consent?.approvedDigest ?? null,
        matchesInstalled,
        decidedBy: consent?.decidedBy ?? null,
        decidedAt: consent?.decidedAt ?? null,
        revokedAt: consent?.revokedAt ?? null,
        reason: consent?.reason ?? "",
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
    return [CATALOG_SPEC, EXEC_SPEC];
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
            },
            commands: listEngineCommandViews(),
          },
          null,
          2,
        ),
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
    const argv = ["node", scriptPath, ...resolved.spec.fixedArgs];
    const exec = await this.sandbox.exec(scope.handle, {
      argv,
      cwd: resolved.cwd,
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

    return {
      text: JSON.stringify(
        {
          receiptId,
          commandId: resolved.spec.id,
          version: resolved.spec.version,
          engineDigest: subset.digest,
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

  private checkConsent(
    subset: EngineSubsetInfo,
    consent: Awaited<ReturnType<FactoryRepository["getEngineConsent"]>>,
  ): string | null {
    if (!subset.installed || subset.digest === null) {
      return "engine_subset_not_installed: The read-only Orbit Engine subset is not installed.";
    }
    if (!subset.manifestValid) {
      return `engine_manifest_invalid: ${subset.manifestError ?? "The Orbit Engine subset manifest failed integrity verification."}`;
    }
    if (!subset.hooksExcluded) {
      return "engine_hooks_present: The Orbit Engine subset includes excluded hooks and cannot execute.";
    }
    if (consent === null) {
      return "engine_consent_required: Owner consent is required for the installed Orbit Engine subset digest before execution.";
    }
    if (!consent.approved || consent.revokedAt !== null) {
      return "engine_consent_revoked: Owner consent for the Orbit Engine subset has been revoked.";
    }
    if (consent.approvedDigest !== subset.digest) {
      return "engine_digest_changed: The Orbit Engine subset digest changed since owner approval. Re-approve the new digest before continuing.";
    }
    return null;
  }
}
