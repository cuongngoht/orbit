// WHAT AN EMPLOYEE'S GRANTS OPEN, as one set of tools: the account's connectors (GitHub, Azure DevOps) and its MCP
// servers -- each tool answered by the one that owns its name. The office composes it with the mailboxes' tools
// (CONNECTOR_TOOLS).
import { Inject, Injectable } from "@nestjs/common";
import { composeTools, type ConnectorTools, type RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../contexts/execution/application/tools.service.js";
import type { GovernanceContext } from "../auth/principal.js";
import { ConnectorBroker } from "./connector-broker.js";
import { KnowledgeBroker } from "./knowledge-broker.js";

@Injectable()
export class EmployeeTools implements ConnectorTools {
  private readonly parts: ConnectorTools;

  constructor(@Inject(ConnectorBroker) connectors: ConnectorBroker, @Inject(KnowledgeBroker) knowledge: KnowledgeBroker) {
    this.parts = composeTools([connectors, knowledge]);
  }

  tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    return this.parts.tools(orbitId, employeeId, scope);
  }

  owns(name: string): boolean {
    return this.parts.owns(name);
  }

  namedBy(name: string): readonly string[] {
    return this.parts.namedBy?.(name) ?? [];
  }

  call(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>, scope?: RunToolScope): Promise<ToolAnswer> {
    return this.parts.call(ctx, orbitId, employeeId, name, args, scope);
  }
}
