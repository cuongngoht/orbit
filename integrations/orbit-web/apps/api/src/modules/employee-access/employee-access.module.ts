// What an employee may use of the account's connectors and MCP servers: the grants, their page, and the brokers that
// ask GitHub, Azure DevOps and the MCP servers on an employee's behalf (together the Office's CONNECTOR_TOOLS). The
// account's mailboxes are the email context's: it fills the MAILBOX_ACCESS slot this module keeps for its page.
import { Module } from "@nestjs/common";
import { ChangesModule } from "../changes/changes.module.js";
import { GovernanceModule } from "../governance/governance.module.js";
import { McpServersModule } from "../mcp-servers/mcp-servers.module.js";
import { SourcesModule } from "../sources/sources.module.js";
import { ConnectorBroker } from "./connector-broker.js";
import { ConnectorWrites } from "./connector-writes.js";
import { DefaultEmployeeAccessService } from "./default-access.service.js";
import { EmployeeAccessController } from "./employee-access.controller.js";
import { EmployeeAccessService } from "./employee-access.service.js";
import { EmployeeTools } from "./employee-tools.js";
import { ConnectionGrantStore } from "./grants.store.js";
import { KnowledgeBroker } from "./knowledge-broker.js";
import { MAILBOX_ACCESS, MailboxAccessSlot } from "./mailbox-access.port.js";
import { MissionRepositoryGrants } from "./mission-repositories.js";
import { RepositoryBundler } from "./repository-bundler.js";

@Module({
  imports: [GovernanceModule, SourcesModule, McpServersModule, ChangesModule],
  providers: [ConnectionGrantStore, DefaultEmployeeAccessService, EmployeeAccessService, ConnectorBroker, ConnectorWrites, KnowledgeBroker, EmployeeTools, MissionRepositoryGrants, RepositoryBundler, MailboxAccessSlot, { provide: MAILBOX_ACCESS, useExisting: MailboxAccessSlot }],
  controllers: [EmployeeAccessController],
  exports: [DefaultEmployeeAccessService, EmployeeTools, MissionRepositoryGrants, RepositoryBundler, MailboxAccessSlot],
})
export class EmployeeAccessModule {}
