// A CONNECTION ENDS (F1, F9): its person disconnected it, or the app it was signed in through was removed. Whatever the
// reason, the same goes with it, in the caller's transaction and in the order everything here locks: its sign-in, the
// reading that waits for it, what it watched, what Orbit kept of what it read, and -- of a Microsoft account -- its
// signing its person in to Orbit Web and all the company was let of its conversations. Its row stays, as a record that it
// was. The sign-in still in use is let go once that is committed (ConnectionAccess.forget).
import { Inject, Injectable } from "@nestjs/common";
import type { TodayConnectionEnding } from "@orbit-web/contracts";
import { ExternalIdentityStore } from "../../../infra/accounts/stores.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayRunRepository } from "../infrastructure/runs.repository.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";
import { TEAMS_COMPANY, type TeamsCompany } from "./teams-company.port.js";

@Injectable()
export class ConnectionEndings {
  constructor(
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodayRunRepository) private readonly runs: TodayRunRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(ExternalIdentityStore) private readonly identities: ExternalIdentityStore,
    @Inject(TEAMS_COMPANY) private readonly company: TeamsCompany,
  ) {}

  // What it came to, as the record of it says.
  async end(c: TodayConnection, reason: TodayConnectionEnding, by: string, at: string): Promise<string> {
    const { orbitId, view } = c;
    await this.connections.end(orbitId, view.id, reason, by, at);
    await this.runs.cancelQueued(orbitId, view.id, at);
    const stopped = await this.sources.removeAll(orbitId, view.id, at);
    await this.keepings.connectionEnded(orbitId, view.id, at);
    const said = [`${view.provider} as ${view.login}, ${stopped} source(s)`];
    if (view.provider === "microsoft_teams") {
      if (await this.identities.removeKey(orbitId, c.identityKey)) said.push("it no longer signs in to Orbit Web");
      said.push(...(await this.company.ended(orbitId, view.id, by, at)));
    }
    return said.join("; ");
  }
}
