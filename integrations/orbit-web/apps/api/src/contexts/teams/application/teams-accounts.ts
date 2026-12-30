// THE ONE WAY INTO A PERSON'S TEAMS ACCOUNTS for all the company does with them: what is chosen of one, what an employee
// reads, what a source listens to and what is sent. An account is a connection of Orbit Today's (contexts/today): its
// sign-in is used through Today's own use of it, so whatever Microsoft says of that sign-in is known everywhere at once, and
// a person who disconnects it stops everything that is being asked with it.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import { conflictWith, missing } from "../../shared/domain.js";
import { ConnectionAccess } from "../../today/application/connection-access.js";
import type { AskOptions } from "../../today/application/provider.port.js";
import { TodayConnectionRepository, type TodayConnection } from "../../today/infrastructure/connections.repository.js";

const TEAMS = "microsoft_teams" as const;

// What a request to Microsoft carries: whose sign-in it is made with, and what ends and counts it.
export interface TeamsUse {
  handle: string;
  ask: Required<AskOptions>;
}

@Injectable()
export class TeamsAccounts {
  constructor(
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
  ) {}

  async list(orbitId: string): Promise<TodayConnection[]> {
    return (await this.connections.live(orbitId)).filter((c) => c.view.provider === TEAMS);
  }

  // One of them that was not disconnected (another account's is as if it did not exist). `lock`: held to the end of the
  // caller's transaction.
  async account(orbitId: string, id: string, lock: "share" | null = null): Promise<TodayConnection> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id, lock) : null;
    if (c === null || c.view.provider !== TEAMS || c.view.state === "ended") throw missing("Teams account");
    return c;
  }

  // The same, refused unless it is signed in to Microsoft now.
  async working(orbitId: string, id: string, lock: "share" | null = null): Promise<TodayConnection> {
    const c = await this.account(orbitId, id, lock);
    if (c.view.state !== "connected") throw conflictWith("connection_not_connected", `${c.view.login} is not signed in to Microsoft Teams any more: its person signs in to it again first (Settings › Connections).`);
    return c;
  }

  use<T>(c: TodayConnection, work: (use: TeamsUse) => Promise<T>, o: AskOptions = {}): Promise<T> {
    return this.access.use(c, ({ profile, ask }) => work({ handle: profile, ask }), o);
  }

  // The ids at Microsoft of all the accounts of the person: what any of them wrote is theirs.
  mine(orbitId: string): Promise<ReadonlySet<string>> {
    return this.connections.teamsPeople(orbitId);
  }
}
