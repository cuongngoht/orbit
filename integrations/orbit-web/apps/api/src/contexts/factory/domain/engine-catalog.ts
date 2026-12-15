// PINNED GOVERNED ORBIT ENGINE CATALOG (Factory context, pure domain; ADR 0065 §9):
// Small, typed, version-pinned command catalog exposed to Software Factory runs over the credential-free workstation
// bridge. Covers Discovery, Requirements, Engineering, QA, Skills, Evidence and Capability operations.
//
// Invariants:
// - Zero Node/framework imports (enforced by boundaries.spec.ts).
// - No arbitrary CLI wrapper, no user-controlled flags, no external side effects.
// - Unknown command IDs, mismatched versions, or out-of-workspace paths are denied deterministically.
import type { EngineCommandCategory, FactoryEngineCommandView } from "@orbit-web/contracts";

export interface EngineCommandSpec {
  readonly id: string;
  readonly version: string;
  readonly category: EngineCommandCategory;
  readonly description: string;
  readonly script: string;
  readonly fixedArgs: readonly string[];
  readonly readOnly: true;
  readonly externalEffect: false;
  readonly timeoutMs: number;
}

export const ENGINE_COMMAND_CATALOG: readonly EngineCommandSpec[] = [
  {
    id: "engine.discovery.architecture",
    version: "1.0.0",
    category: "discovery",
    description: "Inspect repository architecture layers and boundaries in the current workspace.",
    script: "cli/architecture.mjs",
    fixedArgs: ["--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.discovery.dsl",
    version: "1.0.0",
    category: "discovery",
    description: "Inspect Orbit Engine DSL verbs and fields from the pinned Engine subset.",
    script: "cli/query.mjs",
    fixedArgs: ["dsl", "--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.requirements.status",
    version: "1.0.0",
    category: "requirements",
    description: "Read local Orbit requirement facts and decisions in the isolated workspace store.",
    script: "cli/requirements.mjs",
    fixedArgs: ["status", "--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.engineering.inspect",
    version: "1.0.0",
    category: "engineering",
    description: "Inspect engineering conventions and structural rules in the current workspace.",
    script: "cli/engineering.mjs",
    fixedArgs: ["--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.engineering.security_audit",
    version: "1.0.0",
    category: "engineering",
    description: "Run read-only Orbit security audit checks against the current workspace.",
    script: "cli/security-audit.mjs",
    fixedArgs: ["--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
  },
  {
    id: "engine.qa.plan_check",
    version: "1.0.0",
    category: "qa",
    description: "Validate QA plans and verification checklists in the current workspace.",
    script: "cli/plan-check.mjs",
    fixedArgs: ["--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.skills.list",
    version: "1.0.0",
    category: "skills",
    description: "List read-only skills and workflow playbooks available in the pinned Engine subset.",
    script: "cli/skill-factory.mjs",
    fixedArgs: ["list", "--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.evidence.summary",
    version: "1.0.0",
    category: "evidence",
    description: "Summarize structured evidence and session facts collected in the isolated workspace store.",
    script: "cli/session-facts.mjs",
    fixedArgs: ["--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.capability.list",
    version: "1.0.0",
    category: "capability",
    description: "Inspect governed capability adapters and packs known to the pinned Engine subset.",
    script: "cli/qc-tool.mjs",
    fixedArgs: ["list", "--json"],
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
];

const BY_ID = new Map<string, EngineCommandSpec>(ENGINE_COMMAND_CATALOG.map((c) => [c.id, c]));

export function listEngineCommandViews(): FactoryEngineCommandView[] {
  return ENGINE_COMMAND_CATALOG.map((c) => ({
    id: c.id,
    version: c.version,
    category: c.category,
    description: c.description,
    readOnly: c.readOnly,
    externalEffect: c.externalEffect,
  }));
}

export type EngineCommandResolution =
  | { ok: true; spec: EngineCommandSpec; cwd: string }
  | { ok: false; code: "unknown_command" | "version_mismatch" | "invalid_arguments"; message: string };

const SAFE_CWD = /^\/work(?:\/[A-Za-z0-9._-]+)*$/;

export function resolveEngineCommandCall(raw: Record<string, unknown>): EngineCommandResolution {
  const allowedKeys = new Set(["command_id", "version", "cwd"]);
  const unknown = Object.keys(raw).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) {
    return { ok: false, code: "invalid_arguments", message: `Unexpected argument(s) for orbit_engine_exec: ${unknown.join(", ")}.` };
  }
  const commandId = typeof raw.command_id === "string" ? raw.command_id.trim() : "";
  if (commandId.length === 0) {
    return { ok: false, code: "unknown_command", message: "command_id is required and must name a pinned catalog command." };
  }
  const spec = BY_ID.get(commandId);
  if (spec === undefined) {
    return { ok: false, code: "unknown_command", message: `Engine command "${commandId}" is not in the pinned governed catalog and is denied.` };
  }
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (version !== spec.version) {
    return {
      ok: false,
      code: "version_mismatch",
      message: `Engine command "${commandId}" requires pinned version "${spec.version}" (received "${version || "none"}").`,
    };
  }
  let cwd = ".";
  if (raw.cwd !== undefined) {
    if (typeof raw.cwd !== "string" || raw.cwd.length > 256 || raw.cwd.includes("\0")) {
      return { ok: false, code: "invalid_arguments", message: "cwd must be a path under /work." };
    }
    const normalized = raw.cwd.replace(/\/+$/, "") || "/";
    if (normalized.split("/").includes("..") || !SAFE_CWD.test(normalized)) {
      return { ok: false, code: "invalid_arguments", message: `cwd "${raw.cwd}" must stay inside /work with safe path segments.` };
    }
    cwd = normalized === "/work" ? "." : normalized.slice("/work/".length);
  }
  return { ok: true, spec, cwd };
}
