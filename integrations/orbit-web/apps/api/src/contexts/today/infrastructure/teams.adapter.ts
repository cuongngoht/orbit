// ORBIT TODAY AT MICROSOFT TEAMS: one of the person's accounts there, always with its own sign-in. Who it is, Microsoft
// says each time the sign-in is renewed.
import { Inject, Injectable } from "@nestjs/common";
import { microsoftKeyOf } from "../../../infra/microsoft/platform.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import type { AskOptions, FoundScope, ProviderIdentity, ProviderScopePage, ScopeReader, ScopeRef, TodayProviderPort } from "../application/provider.port.js";
import { TeamsAccess } from "../application/teams-access.js";

const NOTHING_THERE = { code: "not_found", message: "Microsoft Teams has nothing there that this account can see." };

// How this adapter names a sign-in to itself: whose it is, and which.
const handleOf = (orbitId: string, profile: string): string => `${orbitId}/${profile}`;
const partsOf = (handle: string): [string, string] => handle.split("/") as [string, string];

@Injectable()
export class TeamsTodayAdapter implements TodayProviderPort {
  readonly provider = "microsoft_teams" as const;

  constructor(@Inject(TeamsAccess) private readonly access: TeamsAccess) {}

  at(orbitId: string, profile: string): string {
    return handleOf(orbitId, profile);
  }

  forget(_: string, profile: string): void {
    this.access.forget(profile);
  }

  // Asked of Microsoft now. A renewal that says nothing of the person is still theirs: a refresh token is one person's.
  async identify(handle: string): Promise<ProviderIdentity> {
    const { identity: said, connection } = await this.access.token(...partsOf(handle), { fresh: true });
    const { login, displayName, tenant, canWrite } = connection.view;
    if (said === null) return { key: connection.identityKey, login, displayName, tenant, canWrite };
    return { key: microsoftKeyOf(said), login: said.username, displayName: said.displayName, tenant: said.tenant, canWrite };
  }

  scopes(_: string, __: { organization: string | null; cursor: string | null }): Promise<ProviderScopePage> {
    return Promise.resolve({ organizations: [], organization: null, scopes: [], nextCursor: null });
  }

  find(_: string, refs: readonly ScopeRef[]): Promise<FoundScope[]> {
    return Promise.resolve(refs.map(() => ({ found: null, why: NOTHING_THERE })));
  }

  open(_: string, __: unknown, ___: ProviderIdentity, ____?: AskOptions): Promise<ScopeReader> {
    return Promise.reject(new ProviderError("microsoft_teams", NOTHING_THERE.message, { problem: "not_found" }));
  }
}
