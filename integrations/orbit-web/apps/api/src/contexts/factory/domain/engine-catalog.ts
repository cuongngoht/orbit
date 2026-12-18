// PINNED GOVERNED ORBIT ENGINE CATALOG (Factory context, pure domain; ADR 0065 §9):
// Small, typed, version-pinned command catalog exposed to Software Factory runs over the credential-free workstation
// bridge (`orbit_tools`). Identical across Claude Code, OpenAI Codex, and Google Antigravity (AGY) without native
// model-plane plugins (`orbitPlugin: false`).
//
// Invariants:
// - Zero Node/framework imports (enforced by boundaries.spec.ts).
// - No arbitrary CLI wrapper, no user-controlled flags, no `--human`, no external side effects (`externalEffect: false`).
// - Root Engine `push` actions are explicitly refused here: all remote pushes/PRs go through Orbit Web's PR Gate.
// - Unknown command IDs, mismatched versions, invalid params, or out-of-workspace paths are denied deterministically.
import type { EngineCommandCategory, FactoryEngineCommandView } from "@orbit-web/contracts";

export type EngineParamMode =
  | "none"
  | "task_optional"
  | "task_required"
  | "context_refs"
  | "intent_required"
  | "engineer_start"
  | "task_id_required"
  | "engineer_step"
  | "engineer_log"
  | "engineer_finish";

export interface EngineCommandSpec {
  readonly id: string;
  readonly version: string;
  readonly category: EngineCommandCategory;
  readonly description: string;
  readonly script: string;
  readonly fixedArgs: readonly string[];
  readonly paramMode: EngineParamMode;
  readonly readOnly: boolean;
  readonly externalEffect: false;
  readonly timeoutMs: number;
  readonly syncEvidence?: boolean;
  readonly syncEngineerStage?: boolean;
}

export const ENGINE_COMMAND_CATALOG: readonly EngineCommandSpec[] = [
  // ---- Discovery, Context & Intelligence (Memory-First Orbit Plugin) ------------------------------------------------
  {
    id: "engine.context.for_task",
    version: "1.0.0",
    category: "discovery",
    description: "Run Orbit Plugin memory-first project context preflight (`cli/context.mjs --for=<task> --json`) for the current repository.",
    script: "cli/context.mjs",
    fixedArgs: ["--json"],
    paramMode: "task_required",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 120_000,
    syncEvidence: true,
  },
  {
    id: "engine.context.with_refs",
    version: "1.0.0",
    category: "discovery",
    description: "Ground confirmed file/symbol references against the tracked repository tree (`cli/context.mjs --with-refs --json`).",
    script: "cli/context.mjs",
    fixedArgs: ["--with-refs", "--json"],
    paramMode: "context_refs",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 60_000,
    syncEvidence: true,
  },
  {
    id: "engine.architecture.ensure",
    version: "1.0.0",
    category: "discovery",
    description: "Learn or refresh repository architecture layers, components, and boundaries (`cli/architecture.mjs ensure --json`).",
    script: "cli/architecture.mjs",
    fixedArgs: ["ensure", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 90_000,
    syncEvidence: true,
  },
  {
    id: "engine.architecture.graph",
    version: "1.0.0",
    category: "discovery",
    description: "Read the learned repository architecture system graph (`cli/architecture.mjs graph --json`).",
    script: "cli/architecture.mjs",
    fixedArgs: ["graph", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.architecture.facts",
    version: "1.0.0",
    category: "discovery",
    description: "List learned repository architecture facts (`cli/architecture.mjs facts --json`).",
    script: "cli/architecture.mjs",
    fixedArgs: ["facts", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.discovery.architecture",
    version: "1.0.0",
    category: "discovery",
    description: "Inspect repository architecture layers and boundaries in the current workspace (`cli/architecture.mjs ensure --json`).",
    script: "cli/architecture.mjs",
    fixedArgs: ["ensure", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 90_000,
    syncEvidence: true,
  },
  {
    id: "engine.intelligence.ensure",
    version: "1.0.0",
    category: "discovery",
    description: "Discover declared ecosystems, frameworks, wiring, and manifests (`cli/intelligence.mjs ensure --json`).",
    script: "cli/intelligence.mjs",
    fixedArgs: ["ensure", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 90_000,
    syncEvidence: true,
  },
  {
    id: "engine.intelligence.technologies",
    version: "1.0.0",
    category: "discovery",
    description: "List detected repository technologies and usage rungs (`cli/intelligence.mjs technologies --json`).",
    script: "cli/intelligence.mjs",
    fixedArgs: ["technologies", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.intelligence.resolve",
    version: "1.0.0",
    category: "capability",
    description: "Resolve whether a needed technical capability can be reused or needs building (`cli/intelligence.mjs resolve <intent> --json`).",
    script: "cli/intelligence.mjs",
    fixedArgs: ["resolve"],
    paramMode: "intent_required",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.runtime.discover",
    version: "1.0.0",
    category: "discovery",
    description: "Discover repository components, manifests, build commands, and test commands (`cli/runtime.mjs discover --json`).",
    script: "cli/runtime.mjs",
    fixedArgs: ["discover", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 60_000,
    syncEvidence: true,
  },
  {
    id: "engine.runtime.status",
    version: "1.0.0",
    category: "discovery",
    description: "Inspect discovered runtime components and verifiable commands (`cli/runtime.mjs status --json`).",
    script: "cli/runtime.mjs",
    fixedArgs: ["status", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.runtime.doctor",
    version: "1.0.0",
    category: "discovery",
    description: "Check which required build/test tools are installed in the sandbox (`cli/runtime.mjs doctor --json`).",
    script: "cli/runtime.mjs",
    fixedArgs: ["doctor", "--json"],
    paramMode: "none",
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
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  // ---- Requirements & Engineering Memory ----------------------------------------------------------------------------
  {
    id: "engine.requirements.status",
    version: "1.0.0",
    category: "requirements",
    description: "Read local Orbit requirement facts and decisions in the isolated workspace store.",
    script: "cli/requirements.mjs",
    fixedArgs: ["status", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.engineering.ensure",
    version: "1.0.0",
    category: "engineering",
    description: "Refresh repository engineering memory and constraints (`cli/engineering.mjs ensure --json`).",
    script: "cli/engineering.mjs",
    fixedArgs: ["ensure", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
    syncEvidence: true,
  },
  {
    id: "engine.engineering.observe",
    version: "1.0.0",
    category: "engineering",
    description: "Run Orbit's deterministic engineering convention observer (`cli/engineering.mjs observe --all --json`).",
    script: "cli/engineering.mjs",
    fixedArgs: ["observe", "--all", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
    syncEvidence: true,
  },
  {
    id: "engine.engineering.recall",
    version: "1.0.0",
    category: "engineering",
    description: "Recall binding engineering constraints and conventions for a task (`cli/engineering.mjs recall --for=<task> --json`).",
    script: "cli/engineering.mjs",
    fixedArgs: ["recall", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.engineering.inspect",
    version: "1.0.0",
    category: "engineering",
    description: "Inspect engineering conventions and structural rules in the current workspace (`cli/engineering.mjs ensure --json`).",
    script: "cli/engineering.mjs",
    fixedArgs: ["ensure", "--json"],
    paramMode: "task_optional",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
    syncEvidence: true,
  },
  // ---- Autonomous Engineering State Machine (Orbit Plugin `orbit-engineer`) -----------------------------------------
  {
    id: "engine.engineer.protocol",
    version: "1.0.0",
    category: "engineering",
    description: "Print the Orbit autonomous-engineering decision schema and action table (`cli/autonomous-engineering.mjs protocol`).",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["protocol"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.engineer.start",
    version: "1.0.0",
    category: "engineering",
    description: "Start an Orbit Engine autonomous engineering task (`cli/autonomous-engineering.mjs start <objective> --json`) in /work/.orbit.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["start"],
    paramMode: "engineer_start",
    readOnly: false,
    externalEffect: false,
    timeoutMs: 60_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.context",
    version: "1.0.0",
    category: "engineering",
    description: "Read current stage, allowed actions, workspace path, verification plan, and revision of an Orbit Engine task.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["context"],
    paramMode: "task_id_required",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.resume",
    version: "1.0.0",
    category: "engineering",
    description: "Resume an existing Orbit Engine task from /work/.orbit (works seamlessly after AGY/Codex/Claude runtime switch).",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["resume"],
    paramMode: "task_id_required",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.step",
    version: "1.0.0",
    category: "engineering",
    description: "Execute ONE judged Orbit Engine engineering step (`gather-context`, `check-environment`, `prepare-workspace`, `plan`, `implement`, `record-changes`, `check`, `diagnose`, `commit`, `review`). External `push` is refused; use github_create_pull_request.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["step"],
    paramMode: "engineer_step",
    readOnly: false,
    externalEffect: false,
    timeoutMs: 600_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.reconcile",
    version: "1.0.0",
    category: "engineering",
    description: "Reconcile an interrupted Orbit Engine task action safely without blind re-execution.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["reconcile"],
    paramMode: "task_id_required",
    readOnly: false,
    externalEffect: false,
    timeoutMs: 60_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.log",
    version: "1.0.0",
    category: "evidence",
    description: "Read bounded, scrubbed output of an Orbit Engine check or sandbox run (`chk-N` or `sbx-N`).",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["log"],
    paramMode: "engineer_log",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 20_000,
  },
  {
    id: "engine.engineer.finish",
    version: "1.0.0",
    category: "engineering",
    description: "Finish an Orbit Engine task once every completion requirement holds or with a supported stop reason.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["finish"],
    paramMode: "engineer_finish",
    readOnly: false,
    externalEffect: false,
    timeoutMs: 30_000,
    syncEngineerStage: true,
  },
  {
    id: "engine.engineer.cleanup",
    version: "1.0.0",
    category: "engineering",
    description: "Stop and release sessions/sandboxes owned by an ended Orbit Engine task.",
    script: "cli/autonomous-engineering.mjs",
    fixedArgs: ["cleanup"],
    paramMode: "task_id_required",
    readOnly: false,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  // ---- Security Audit, QA, Skills & Capabilities --------------------------------------------------------------------
  {
    id: "engine.security.catalogs",
    version: "1.0.0",
    category: "engineering",
    description: "List active Orbit security audit catalogs for the current repository (`cli/security-audit.mjs catalogs --json`).",
    script: "cli/security-audit.mjs",
    fixedArgs: ["catalogs", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 30_000,
  },
  {
    id: "engine.security.applicability",
    version: "1.0.0",
    category: "engineering",
    description: "Evaluate applicable Orbit security controls for the repository (`cli/security-audit.mjs applicability --json`).",
    script: "cli/security-audit.mjs",
    fixedArgs: ["applicability", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
  },
  {
    id: "engine.security.plan",
    version: "1.0.0",
    category: "engineering",
    description: "Generate security test obligations for applicable controls (`cli/security-audit.mjs plan --json`).",
    script: "cli/security-audit.mjs",
    fixedArgs: ["plan", "--json"],
    paramMode: "none",
    readOnly: true,
    externalEffect: false,
    timeoutMs: 45_000,
  },
  {
    id: "engine.engineering.security_audit",
    version: "1.0.0",
    category: "engineering",
    description: "Run read-only Orbit security audit catalog inspection against the current workspace.",
    script: "cli/security-audit.mjs",
    fixedArgs: ["catalogs", "--json"],
    paramMode: "none",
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
    paramMode: "none",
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
    paramMode: "none",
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
    paramMode: "none",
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
    paramMode: "none",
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
  | { ok: true; spec: EngineCommandSpec; cwd: string; argvTail: string[]; stdin?: string }
  | { ok: false; code: "unknown_command" | "version_mismatch" | "invalid_arguments" | "forbidden_action"; message: string };

const SAFE_CWD = /^\/work(?:\/[A-Za-z0-9._-]+)*$/;
const TASK_ID = /^tsk-[a-f0-9]{12}$/;
const LOG_REF = /^(chk|sbx)-\d{1,6}$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_FILE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.md$/;
const AGENT_FILE = /^[a-z0-9][a-z0-9_-]{0,80}(?:\.md)?$/i;
const CLI_SCRIPT = /^[a-z0-9][a-z0-9._-]{0,80}\.mjs$/i;
// eslint-disable-next-line no-control-regex -- reject NUL and ASCII control chars in parameters
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const cleanString = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (t.length === 0 || t.length > max || CONTROL.test(t)) return null;
  return t;
};

const isPlainObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function validateEngineSkillRequest(raw: Record<string, unknown>): { ok: true; skill: string; file: string } | { ok: false; message: string } {
  const unknown = Object.keys(raw).filter((k) => k !== "skill" && k !== "file");
  if (unknown.length > 0) return { ok: false, message: `Unexpected argument(s) for orbit_engine_skill: ${unknown.join(", ")}.` };
  const skill = typeof raw.skill === "string" ? raw.skill.trim() : "";
  if (!SKILL_NAME.test(skill)) return { ok: false, message: "skill must name a shipped Orbit Plugin skill (e.g. orbit-engineer, orbit-develop)." };
  const file = raw.file === undefined || raw.file === null || raw.file === "" ? "SKILL.md" : String(raw.file).trim();
  if (file.includes("..") || file.startsWith("/") || !SKILL_FILE.test(file)) {
    return { ok: false, message: "file must be a relative Markdown path inside the skill directory (e.g. SKILL.md, protocol.md, references/tools.md)." };
  }
  return { ok: true, skill, file };
}

export function validateEngineAgentRequest(raw: Record<string, unknown>): { ok: true; file: string } | { ok: false; message: string } {
  const unknown = Object.keys(raw).filter((k) => k !== "agent");
  if (unknown.length > 0) return { ok: false, message: `Unexpected argument(s) for orbit_engine_agent: ${unknown.join(", ")}.` };
  const agent = typeof raw.agent === "string" ? raw.agent.trim() : "";
  if (!AGENT_FILE.test(agent) || agent.includes("..") || agent.includes("/")) {
    return { ok: false, message: "agent must name a shipped Orbit Plugin agent Markdown file (e.g. orbit-engineering-agent or orbit-qa-agent.md)." };
  }
  return { ok: true, file: agent.endsWith(".md") ? agent : `${agent}.md` };
}

export interface PluginRunResolutionOk {
  readonly ok: true;
  readonly script: string;
  readonly args: string[];
  readonly cwd: string;
  readonly stdin?: string;
  readonly timeoutMs: number;
}

export function validatePluginRunRequest(
  raw: Record<string, unknown>,
): PluginRunResolutionOk | { ok: false; code: "invalid_arguments"; message: string } {
  const allowedKeys = new Set(["script", "args", "cwd", "stdin", "timeout_seconds"]);
  const unknown = Object.keys(raw).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) {
    return { ok: false, code: "invalid_arguments", message: `Unexpected argument(s) for orbit_plugin_run: ${unknown.join(", ")}.` };
  }
  const rawScript = typeof raw.script === "string" ? raw.script.trim().replace(/^cli\//, "") : "";
  if (!CLI_SCRIPT.test(rawScript) || rawScript.includes("..") || rawScript.includes("/")) {
    return { ok: false, code: "invalid_arguments", message: "script must name a CLI script inside Orbit Plugin's cli/ directory (e.g. architecture.mjs, qa-plan.mjs, autonomous-engineering.mjs)." };
  }
  const args: string[] = [];
  if (raw.args !== undefined && raw.args !== null) {
    if (!Array.isArray(raw.args) || raw.args.length > 64) {
      return { ok: false, code: "invalid_arguments", message: "args must be an array of at most 64 string arguments." };
    }
    for (const item of raw.args) {
      if (typeof item !== "string" || item.includes("\0") || item.length > 4096) {
        return { ok: false, code: "invalid_arguments", message: "Every argument in args must be a string without NUL bytes (<= 4096 chars)." };
      }
      args.push(item);
    }
  }
  let cwd = ".";
  if (raw.cwd !== undefined && raw.cwd !== null && raw.cwd !== "") {
    if (typeof raw.cwd !== "string" || raw.cwd.length > 256 || raw.cwd.includes("\0")) {
      return { ok: false, code: "invalid_arguments", message: "cwd must be a path under /work." };
    }
    const normalized = raw.cwd.replace(/\/+$/, "") || "/";
    if (normalized.split("/").includes("..") || !SAFE_CWD.test(normalized)) {
      return { ok: false, code: "invalid_arguments", message: `cwd "${raw.cwd}" must stay inside /work with safe path segments.` };
    }
    cwd = normalized === "/work" ? "." : normalized.slice("/work/".length);
  }
  let stdin: string | undefined;
  if (raw.stdin !== undefined && raw.stdin !== null) {
    if (typeof raw.stdin !== "string" || raw.stdin.includes("\0") || raw.stdin.length > 128 * 1024) {
      return { ok: false, code: "invalid_arguments", message: "stdin must be a string without NUL bytes (<= 128 KiB)." };
    }
    stdin = raw.stdin;
  }
  let timeoutMs = 120_000;
  if (raw.timeout_seconds !== undefined && raw.timeout_seconds !== null) {
    if (typeof raw.timeout_seconds !== "number" || !Number.isInteger(raw.timeout_seconds) || raw.timeout_seconds < 1 || raw.timeout_seconds > 300) {
      return { ok: false, code: "invalid_arguments", message: "timeout_seconds must be an integer between 1 and 300." };
    }
    timeoutMs = raw.timeout_seconds * 1000;
  }
  return { ok: true, script: rawScript, args, cwd, ...(stdin !== undefined ? { stdin } : {}), timeoutMs };
}

function resolveParams(spec: EngineCommandSpec, rawParams: unknown): { ok: true; argvTail: string[]; stdin?: string } | { ok: false; code: "invalid_arguments" | "forbidden_action"; message: string } {
  if (spec.paramMode === "none") {
    if (rawParams !== undefined && rawParams !== null) {
      if (!isPlainObj(rawParams) || Object.keys(rawParams).length > 0) {
        return { ok: false, code: "invalid_arguments", message: `Command "${spec.id}" does not accept parameters.` };
      }
    }
    return { ok: true, argvTail: [...spec.fixedArgs] };
  }

  const params = isPlainObj(rawParams) ? rawParams : {};

  if (spec.paramMode === "task_optional") {
    const extra = Object.keys(params).filter((k) => k !== "task");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    if (params.task === undefined || params.task === null || params.task === "") return { ok: true, argvTail: [...spec.fixedArgs] };
    const task = cleanString(params.task, 500);
    if (task === null) return { ok: false, code: "invalid_arguments", message: "params.task must be a concise non-empty sentence (<= 500 chars)." };
    return { ok: true, argvTail: [...spec.fixedArgs, `--for=${task}`] };
  }

  if (spec.paramMode === "task_required") {
    const extra = Object.keys(params).filter((k) => k !== "task");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const task = cleanString(params.task, 500);
    if (task === null) return { ok: false, code: "invalid_arguments", message: `Command "${spec.id}" requires params.task (one concise sentence describing the task).` };
    return { ok: true, argvTail: [`--for=${task}`, ...spec.fixedArgs] };
  }

  if (spec.paramMode === "context_refs") {
    const extra = Object.keys(params).filter((k) => k !== "task" && k !== "refs");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const task = cleanString(params.task, 500);
    if (task === null || !Array.isArray(params.refs) || params.refs.length === 0 || params.refs.length > 40) {
      return { ok: false, code: "invalid_arguments", message: "params must include task and 1..40 refs ({ kind: 'file'|'symbol', ref, why? })." };
    }
    return { ok: true, argvTail: [...spec.fixedArgs], stdin: JSON.stringify({ task, refs: params.refs }) };
  }

  if (spec.paramMode === "intent_required") {
    const extra = Object.keys(params).filter((k) => k !== "intent");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const intent = cleanString(params.intent, 240);
    if (intent === null || intent.startsWith("-")) return { ok: false, code: "invalid_arguments", message: "params.intent must be a non-empty capability intent description." };
    return { ok: true, argvTail: [...spec.fixedArgs, intent, "--json"] };
  }

  if (spec.paramMode === "engineer_start") {
    const extra = Object.keys(params).filter((k) => !["objective", "attempts", "actions", "minutes"].includes(k));
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const objective = cleanString(params.objective, 500);
    if (objective === null) return { ok: false, code: "invalid_arguments", message: "params.objective must be a concise one-sentence English engineering objective." };
    const tail = [...spec.fixedArgs, `--objective=${objective}`, "--json"];
    for (const [k, min, max] of [
      ["attempts", 1, 12],
      ["actions", 10, 200],
      ["minutes", 5, 180],
    ] as const) {
      if (params[k] !== undefined) {
        if (typeof params[k] !== "number" || !Number.isInteger(params[k]) || params[k] < min || params[k] > max) {
          return { ok: false, code: "invalid_arguments", message: `params.${k} must be an integer between ${min} and ${max}.` };
        }
        tail.push(`--${k}=${params[k]}`);
      }
    }
    return { ok: true, argvTail: tail };
  }

  if (spec.paramMode === "task_id_required") {
    const extra = Object.keys(params).filter((k) => k !== "taskId");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!TASK_ID.test(taskId)) return { ok: false, code: "invalid_arguments", message: "params.taskId must be a valid Orbit Engine task id (tsk-<12 hex>)." };
    return { ok: true, argvTail: [...spec.fixedArgs, taskId, "--json"] };
  }

  if (spec.paramMode === "engineer_step") {
    const extra = Object.keys(params).filter((k) => k !== "taskId" && k !== "decision");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!TASK_ID.test(taskId)) return { ok: false, code: "invalid_arguments", message: "params.taskId must be a valid Orbit Engine task id (tsk-<12 hex>)." };
    if (!isPlainObj(params.decision)) return { ok: false, code: "invalid_arguments", message: "params.decision must be a JSON decision object (see engine.engineer.protocol)." };
    const action = typeof params.decision.action === "string" ? params.decision.action.trim().toLowerCase() : "";
    if (action === "push") {
      return {
        ok: false,
        code: "forbidden_action",
        message: "Direct `push` via root Orbit Engine is refused in Orbit Web: complete verification and use `github_create_pull_request` (or `azure_devops_create_pull_request`) so Orbit Web's PR Gate and owner approval govern the push.",
      };
    }
    return { ok: true, argvTail: [...spec.fixedArgs, taskId, "--json"], stdin: JSON.stringify(params.decision) };
  }

  if (spec.paramMode === "engineer_log") {
    const extra = Object.keys(params).filter((k) => k !== "taskId" && k !== "logRef");
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    const logRef = typeof params.logRef === "string" ? params.logRef.trim() : "";
    if (!TASK_ID.test(taskId)) return { ok: false, code: "invalid_arguments", message: "params.taskId must be a valid Orbit Engine task id (tsk-<12 hex>)." };
    if (!LOG_REF.test(logRef)) return { ok: false, code: "invalid_arguments", message: "params.logRef must be chk-<n> or sbx-<n>." };
    return { ok: true, argvTail: [...spec.fixedArgs, taskId, logRef] };
  }

  if (spec.paramMode === "engineer_finish") {
    const extra = Object.keys(params).filter((k) => !["taskId", "stop", "because"].includes(k));
    if (extra.length > 0) return { ok: false, code: "invalid_arguments", message: `Unexpected param(s) for ${spec.id}: ${extra.join(", ")}.` };
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!TASK_ID.test(taskId)) return { ok: false, code: "invalid_arguments", message: "params.taskId must be a valid Orbit Engine task id (tsk-<12 hex>)." };
    const tail = [...spec.fixedArgs, taskId, "--json"];
    if (params.stop !== undefined) {
      const stop = cleanString(params.stop, 60);
      if (stop === null || !/^[a-zA-Z0-9_-]+$/.test(stop)) return { ok: false, code: "invalid_arguments", message: "params.stop must be a plain stop reason word." };
      tail.push(`--stop=${stop}`);
    }
    if (params.because !== undefined) {
      const because = cleanString(params.because, 500);
      if (because === null) return { ok: false, code: "invalid_arguments", message: "params.because must be concise text (<= 500 chars)." };
      tail.push(`--because=${because}`);
    }
    return { ok: true, argvTail: tail };
  }

  return { ok: true, argvTail: [...spec.fixedArgs] };
}

export function resolveEngineCommandCall(raw: Record<string, unknown>): EngineCommandResolution {
  const allowedKeys = new Set(["command_id", "version", "cwd", "params"]);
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
  const p = resolveParams(spec, raw.params);
  if (!p.ok) return p;
  return { ok: true, spec, cwd, argvTail: p.argvTail, ...(p.stdin !== undefined ? { stdin: p.stdin } : {}) };
}
