// DEFAULT CONNECTOR ACCESS AT HIRE (Workforce -> EmployeeAccess port): when Azure DevOps is connected on this
// installation, newly created employees start with read-only access across every Azure DevOps repository (never write;
// GitHub and MCP servers stay off until enabled on the Access tab). Keeping the external CLI check (`isAzureConnected`)
// separate from the transactional DB write (`grantForHire` / `grantForAssistant`) ensures no subprocess runs inside a
// PostgreSQL transaction and no policy decision is recorded for a hire that fails validation.
import type { Actor } from "../../shared/application/commands.js";

export interface DefaultEmployeeAccess {
  // Checks whether Azure DevOps is currently signed in (cached; never throws). Call BEFORE opening a DB transaction.
  isAzureConnected(): Promise<boolean>;
  // Grants default read-only Azure DevOps access (every repository, write: false) inside a hire transaction, subject
  // to `connection.manage` policy.
  grantForHire(actor: Actor, employeeId: string, azureConnected: boolean): Promise<void>;
  // Grants read-only Azure DevOps access to a temporary assistant, capped to its engaging lead's live Azure grant so
  // an assistant never escalates above its lead.
  grantForAssistant(actor: Actor, leadId: string, employeeId: string, azureConnected: boolean): Promise<void>;
}

export const DEFAULT_EMPLOYEE_ACCESS = Symbol("DEFAULT_EMPLOYEE_ACCESS");
