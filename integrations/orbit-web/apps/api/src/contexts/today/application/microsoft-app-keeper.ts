// WHAT FOLLOWS, FOR TEAMS ACCOUNTS, WHEN THE INSTALLATION'S MICROSOFT APP CHANGES (0.9.0, ADR 0067 F9). A sign-in belongs to
// the app it was made through. With another app in its place, an account asks its person to sign in again, and all it
// watched waits for them. With none, the account ends: nothing here can use Microsoft any more.
//
// What is kept says what is left to do -- each connection names its app -- so it is found again however often it is looked
// for: after a change, at the start, and every minute. One account's at a time, in a transaction and a record of its own.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { MicrosoftAppUses } from "@orbit-web/contracts";
import { MicrosoftAppStore } from "../../../infra/microsoft/stores.js";
import { MicrosoftAppHooks, type MicrosoftAppUser } from "../../../modules/microsoft/microsoft-hooks.js";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { ConnectionAccess } from "./connection-access.js";
import { ConnectionEndings } from "./connection-endings.js";
import { ANOTHER_APP } from "./teams-access.js";
import { TeamsSubscriptionsService } from "./teams-subscriptions.service.js";

const TICK_MS = 60_000;
const ACTOR = "system:today";

@Injectable()
export class TodayMicrosoftKeeper implements MicrosoftAppUser, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TodayMicrosoft");
  private timer: NodeJS.Timeout | null = null;
  private looking: Promise<void> | null = null;

  constructor(
    @Inject(MicrosoftAppHooks) private readonly hooks: MicrosoftAppHooks,
    @Inject(MicrosoftAppStore) private readonly app: MicrosoftAppStore,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(ConnectionEndings) private readonly endings: ConnectionEndings,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  onApplicationBootstrap(): void {
    this.hooks.on(this);
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.looking;
  }

  async uses(): Promise<Partial<MicrosoftAppUses>> {
    return { teamsAccounts: await this.connections.teamsAccounts() };
  }

  // Their own pages read again what the app offers now, whether or not an account of theirs is touched.
  async changed(orbitId: string): Promise<void> {
    await this.outbox.touched(orbitId, ["today"]);
    await this.tick();
  }

  // One look at a time; asked for during one, another follows it.
  tick(): Promise<void> {
    const before = this.looking ?? Promise.resolve();
    const look = before.then(() => this.look());
    this.looking = look;
    return look;
  }

  private async look(): Promise<void> {
    try {
      const client = (await this.app.read()).app?.clientId ?? null;
      for (const { orbitId, id } of await this.connections.notThrough(client)) await this.settle(orbitId, id, client);
    } catch (err) {
      this.logger.error(`Teams accounts of another app could not be looked for: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async settle(orbitId: string, id: string, client: string | null): Promise<void> {
    const actor = systemActor(orbitId, ACTOR, `microsoft-app:${id}`);
    const command = client === null ? "today.connection.end" : "today.connection.app_changed";
    const profile = await this.governance.command(actor, command, id, async () => {
      await this.governance.holdChain(actor);
      // As both are now: the person may have signed in again meanwhile, or the app may be back.
      const c = await this.connections.get(orbitId, id, "update");
      const now = (await this.app.read()).app?.clientId ?? null;
      if (c === null || c.view.state === "ended" || now !== client) return null;
      const at = new Date().toISOString();
      const said = client === null ? await this.endings.end(c, "app_removed", actor.command.actor, at) : await this.lost(c, client, at);
      if (said === null) return null;
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, command, "today_connection", id, c.view.version + 1, said);
      return c.profile;
    });
    if (profile === null) return;
    if (client === null) this.subscriptions.part(orbitId, id, profile);
    this.access.forget("microsoft_teams", orbitId, profile);
  }

  // Null: its sign-in was made through the app there is.
  private async lost(c: TodayConnection, client: string, at: string): Promise<string | null> {
    const kept = c.profile === null ? null : await this.connections.signIn(c.orbitId, c.profile);
    if (kept === null || kept.sealed.client === client) return null;
    await this.connections.lost(c.orbitId, c.view.id, c.profile as string, ANOTHER_APP, at);
    return `${c.view.login} signs in again, through the app there is now`;
  }
}
