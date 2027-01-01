// THE ACCOUNT'S CONNECTORS, AS AN EMPLOYEE'S TOOLS: what an employee was let use of GitHub's and Azure DevOps' sign-ins
// (Settings → Connectors), of the account's MCP servers, of its mailboxes, and of the Software Factory's governed Orbit
// Engine appears among its tools, and each call is made by Orbit Web with the run's live context -- a sign-in never
// enters the employee's sandbox. The tool door asks this port; the modules that hold them answer it, composed into one
// (composeTools), rejecting duplicate tool names before dispatch.
import type { RuntimeKind } from "@orbit-web/contracts";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { AttemptHandle } from "./sandbox.port.js";
import type { ToolAnswer, ToolSpec } from "./tools.service.js";

export const CONNECTOR_TOOLS = Symbol("CONNECTOR_TOOLS");

// Run-scoped view passed from ToolsService into ConnectorTools so both enumeration and invocation consider the active
// work order, current fence, engineering stage, project binding, runtime and sandbox handle without widening existing
// non-Factory callers.
export interface RunToolScope {
  readonly runId: string;
  readonly assignmentId: string;
  readonly missionId: string;
  readonly fence: number;
  readonly employeeId: string;
  readonly departmentId: string | null;
  readonly runtime: RuntimeKind | null;
  readonly handle: AttemptHandle | null;
  readonly sandboxShell: boolean;
}

export interface ConnectorTools {
  // The tools an employee's grants open now (none without one).
  tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]>;
  // Whether a tool name is one of these (granted or not: a call of one not granted is refused, saying why).
  owns(name: string): boolean;
  // Whether a tool reads nothing but what the employee itself keeps (its kept notes) -- no system of the company's: a
  // role whose connectors are withheld is still offered it. Absent: every tool of the set reads one.
  ownOnly?(name: string): boolean;
  // The policy's actions of which one at least has to be named in the yes an employee's own work runs under, for a tool to be
  // offered to it (0.9.1). Absent or none: its set says by itself what is there for which work. (Whatever a tool then asks
  // for is decided when it is called.)
  namedBy?(name: string): readonly string[];
  call(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>, scope?: RunToolScope): Promise<ToolAnswer>;
  // Optional extra environment variables injected into `shell` calls for this run (used strictly by Software Factory
  // to pre-configure ORBIT_PLUGIN_DIR / ORBIT_STORE_DIR / ORBIT_HOST / ORBIT_SESSION without altering other departments).
  shellEnv?(orbitId: string, employeeId: string, scope: RunToolScope): Promise<Record<string, string> | null>;
}

// Several sets of tools as one: every set's tools offered, rejecting any duplicate tool name across providers before
// advertisement or dispatch so an untrusted or colliding provider cannot shadow another tool.
export function composeTools(parts: readonly ConnectorTools[]): ConnectorTools {
  return {
    async tools(orbitId, employeeId, scope) {
      const lists = await Promise.all(parts.map((p) => p.tools(orbitId, employeeId, scope)));
      const counts = new Map<string, number>();
      for (const list of lists) {
        const seenInPart = new Set<string>();
        for (const t of list) {
          if (seenInPart.has(t.name)) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
          seenInPart.add(t.name);
          counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
        }
      }
      const out: ToolSpec[] = [];
      for (const list of lists) {
        for (const t of list) {
          if ((counts.get(t.name) ?? 0) > 1) continue;
          if (parts.filter((p) => p.owns(t.name)).length > 1) continue;
          out.push(t);
        }
      }
      return out;
    },
    owns: (name) => parts.some((p) => p.owns(name)),
    ownOnly: (name) => {
      const owners = parts.filter((p) => p.owns(name));
      return owners.length === 1 && owners[0]?.ownOnly?.(name) === true;
    },
    namedBy: (name) => parts.find((p) => p.owns(name))?.namedBy?.(name) ?? [],
    call(ctx, orbitId, employeeId, name, args, scope) {
      const owners = parts.filter((p) => p.owns(name));
      if (owners.length === 0) return Promise.resolve({ text: `${name} is not a tool of the account's connectors.`, isError: true });
      if (owners.length > 1) return Promise.resolve({ text: `Tool name collision detected for "${name}": dispatch refused before execution.`, isError: true });
      return (owners[0] as ConnectorTools).call(ctx, orbitId, employeeId, name, args, scope);
    },
    async shellEnv(orbitId, employeeId, scope) {
      const merged: Record<string, string> = {};
      for (const p of parts) {
        if (p.shellEnv === undefined) continue;
        const extra = await p.shellEnv(orbitId, employeeId, scope);
        if (extra !== null) Object.assign(merged, extra);
      }
      return Object.keys(merged).length > 0 ? merged : null;
    },
  };
}
