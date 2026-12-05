// THE ACCOUNT'S CONNECTORS, AS AN EMPLOYEE'S TOOLS: what an employee was let use of GitHub's and Azure DevOps' sign-ins
// (Settings → Connectors), of the account's MCP servers and of its mailboxes appears among its tools, and each call is
// made by Orbit Web with that sign-in -- the sign-in never enters the employee's sandbox. The tool door asks this port;
// the modules that hold the sign-ins answer it, composed into one (composeTools).
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { ToolAnswer, ToolSpec } from "./tools.service.js";

export const CONNECTOR_TOOLS = Symbol("CONNECTOR_TOOLS");

export interface ConnectorTools {
  // The tools an employee's grants open now (none without one).
  tools(orbitId: string, employeeId: string): Promise<ToolSpec[]>;
  // Whether a tool name is one of these (granted or not: a call of one not granted is refused, saying why).
  owns(name: string): boolean;
  // Whether a tool reads nothing but what the employee itself keeps (its kept notes) -- no system of the company's: a
  // role whose connectors are withheld is still offered it. Absent: every tool of the set reads one.
  ownOnly?(name: string): boolean;
  call(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
}

// Several sets of tools as one: every set's tools offered, and each call answered by the set that owns its name (the
// first, were two to claim one).
export function composeTools(parts: readonly ConnectorTools[]): ConnectorTools {
  return {
    async tools(orbitId, employeeId) {
      return (await Promise.all(parts.map((p) => p.tools(orbitId, employeeId)))).flat();
    },
    owns: (name) => parts.some((p) => p.owns(name)),
    ownOnly: (name) => parts.find((p) => p.owns(name))?.ownOnly?.(name) === true,
    call(ctx, orbitId, employeeId, name, args) {
      const part = parts.find((p) => p.owns(name));
      if (part === undefined) return Promise.resolve({ text: `${name} is not a tool of the account's connectors.`, isError: true });
      return part.call(ctx, orbitId, employeeId, name, args);
    },
  };
}
