// What an employee may use of the company's repositories, MCP servers, mailboxes and Teams conversations: the company's catalog of
// repositories, the access rules of the company, its departments and its employees, the ONE resolver every reader asks
// (EffectiveAccessService), the Access pages, the control plane's mirrors of the registered repositories (what an
// employee's managed copies are synced from: RepositoryMirror), and the brokers that ask GitHub, Azure DevOps and the MCP servers on an
// employee's behalf (together the Office's CONNECTOR_TOOLS). The account's mailboxes are the email context's and its Teams
// conversations the Teams context's: each fills the slot this module keeps of it for the Access pages.
import { Module } from "@nestjs/common";
import { RunFailures } from "../../contexts/automation/infrastructure/run-failures.js";
import { ProvidersModule } from "../../infra/providers/providers.module.js";
import { ChangesModule } from "../changes/changes.module.js";
import { GovernanceModule } from "../governance/governance.module.js";
import { McpServersModule } from "../mcp-servers/mcp-servers.module.js";
import { SourcesModule } from "../sources/sources.module.js";
import { AccessRuleChanges } from "./access-rules.js";
import { AccessSettingsController } from "./access-settings.controller.js";
import { AccessSettingsService } from "./access-settings.service.js";
import { AccessStore } from "./access.store.js";
import { ConnectorBroker } from "./connector-broker.js";
import { ConnectorWrites } from "./connector-writes.js";
import { EffectiveAccessService } from "./effective-access.service.js";
import { EmployeeAccessController } from "./employee-access.controller.js";
import { EmployeeAccessService } from "./employee-access.service.js";
import { EmployeeTools } from "./employee-tools.js";
import { KnowledgeBroker } from "./knowledge-broker.js";
import { FACTORY_PR_GATE, FactoryPrGateSlot } from "./factory-pr-gate.port.js";
import { CONVERSATION_ACCESS, ConversationAccessSlot, MAILBOX_ACCESS, MailboxAccessSlot } from "./granted-access.js";
import { MissionRepositoryGrants } from "./mission-repositories.js";
import { OutsideWritesSlot } from "./outside-writes.port.js";
import { RepositoryMirror } from "./repository-mirror.js";

@Module({
  imports: [GovernanceModule, SourcesModule, McpServersModule, ChangesModule, ProvidersModule],
  providers: [
    AccessStore,
    EffectiveAccessService,
    AccessRuleChanges,
    AccessSettingsService,
    EmployeeAccessService,
    ConnectorBroker,
    ConnectorWrites,
    KnowledgeBroker,
    EmployeeTools,
    MissionRepositoryGrants,
    RepositoryMirror,
    MailboxAccessSlot,
    { provide: MAILBOX_ACCESS, useExisting: MailboxAccessSlot },
    ConversationAccessSlot,
    { provide: CONVERSATION_ACCESS, useExisting: ConversationAccessSlot },
    FactoryPrGateSlot,
    { provide: FACTORY_PR_GATE, useExisting: FactoryPrGateSlot },
    OutsideWritesSlot,
    RunFailures,
  ],
  controllers: [EmployeeAccessController, AccessSettingsController],
  exports: [AccessStore, EffectiveAccessService, EmployeeTools, MissionRepositoryGrants, RepositoryMirror, MailboxAccessSlot, ConversationAccessSlot, FactoryPrGateSlot, OutsideWritesSlot, RunFailures],
})
export class EmployeeAccessModule {}
