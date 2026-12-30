// MICROSOFT, for the whole installation (0.9.0, ADR 0067 F9): setting up the one app everything here uses it through, and
// who uses that app. The app as it is in use (infra/microsoft/app-in-use.ts) is the core's, so whatever signs a person in at
// Microsoft reads it without this module.
import { Module } from "@nestjs/common";
import { OfficeGovernance } from "../../contexts/shared/application/commands.js";
import { GovernanceModule } from "../governance/governance.module.js";
import { MicrosoftAppService } from "./microsoft-app.service.js";
import { MicrosoftAppHooks } from "./microsoft-hooks.js";
import { MicrosoftController } from "./microsoft.controller.js";

@Module({
  imports: [GovernanceModule],
  providers: [OfficeGovernance, MicrosoftAppHooks, MicrosoftAppService],
  controllers: [MicrosoftController],
  exports: [MicrosoftAppHooks],
})
export class MicrosoftModule {}
