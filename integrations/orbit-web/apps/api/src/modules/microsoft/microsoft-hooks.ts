// WHO USES THE INSTALLATION'S MICROSOFT APP (0.9.0, ADR 0067 F9). Each part of Orbit Web that signs people in through it
// says how much it keeps of that, so whoever changes the app is told what the change touches; and each is told, after the
// change is committed, that it was made. In-process and best effort: what follows from a change of the app is found again
// by the part itself, from what is kept, and does not depend on having been told.
import { Injectable, Logger } from "@nestjs/common";
import type { MicrosoftAppUses } from "@orbit-web/contracts";

export interface MicrosoftAppUser {
  // Over the whole installation, whoever's they are.
  uses(): Promise<Partial<MicrosoftAppUses>>;
  // The app was entered, changed, given another certificate or removed, by this account.
  changed(orbitId: string): Promise<void>;
}

@Injectable()
export class MicrosoftAppHooks {
  private readonly logger = new Logger(MicrosoftAppHooks.name);
  private readonly users: MicrosoftAppUser[] = [];

  on(user: MicrosoftAppUser): void {
    this.users.push(user);
  }

  async uses(): Promise<Partial<MicrosoftAppUses>> {
    return Object.assign({}, ...(await Promise.all(this.users.map((u) => u.uses())))) as Partial<MicrosoftAppUses>;
  }

  changed(orbitId: string): void {
    for (const u of this.users) {
      void Promise.resolve()
        .then(() => u.changed(orbitId))
        .catch((err: unknown) => this.logger.warn(`what follows from a change of the Microsoft app waits for the next look: ${err instanceof Error ? err.message : String(err)}`));
    }
  }
}
