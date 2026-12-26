// THE MAILBOXES THE INSTALLATION'S MICROSOFT APP SERVES (0.9.0, ADR 0067 F9): counted for whoever changes the app. What
// follows from a change, each mailbox finds as it is next used (email-access.ts): with no app it says so and keeps its
// sign-in, and with another app Microsoft no longer honours the sign-in, and its person signs in again.
import { Inject, Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import type { MicrosoftAppUses } from "@orbit-web/contracts";
import { MicrosoftAppHooks, type MicrosoftAppUser } from "../../../modules/microsoft/microsoft-hooks.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmailConnectionRepository } from "../infrastructure/connections.repository.js";
import { EMAIL_PROVIDERS, type EmailProviderRegistry } from "./email-provider.port.js";

@Injectable()
export class MailboxMicrosoftApp implements MicrosoftAppUser, OnApplicationBootstrap {
  constructor(
    @Inject(MicrosoftAppHooks) private readonly hooks: MicrosoftAppHooks,
    @Inject(EMAIL_PROVIDERS) private readonly providers: EmailProviderRegistry,
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  onApplicationBootstrap(): void {
    this.hooks.on(this);
  }

  async uses(): Promise<Partial<MicrosoftAppUses>> {
    return this.providers.throughTheApp ? { mailboxes: await this.connections.countOf("microsoft") } : {};
  }

  // Whether an Outlook mailbox can be connected may have changed.
  async changed(orbitId: string): Promise<void> {
    if (this.providers.throughTheApp) await this.outbox.touched(orbitId, ["email"]);
  }
}
