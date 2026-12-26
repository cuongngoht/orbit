// ORBIT TODAY AT MICROSOFT TEAMS: one of the person's accounts there, always with its own sign-in. Who it is, Microsoft
// says each time the sign-in is renewed. What is read of it is its chats, which come with the account, and the channels its
// person chose (teams.reader.ts).
import { Inject, Injectable } from "@nestjs/common";
import { TODAY_TALK_LIMITS } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { microsoftKeyOf } from "../../../infra/microsoft/platform.js";
import { mayReadChannels } from "../../../infra/microsoft/scopes.js";
import { TeamsApi, type TeamsCall } from "../../../infra/microsoft/teams.api.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import type { AskOptions, FoundScope, OpenOptions, ProviderIdentity, ProviderScope, ProviderScopePage, ScopeReader, ScopeRef, TodayProviderPort } from "../application/provider.port.js";
import { inParallel, refusalOf } from "../application/provider-refusals.js";
import { TeamsAccess, teamsHandle } from "../application/teams-access.js";
import { microsoftUserOf, teamsChannelOf, teamsChannelScope, teamsChatsScope, teamsConversationOf, type TeamsChannelRef } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "./connections.repository.js";
import { nothingThere, TeamsConversations, type TeamsConversation } from "./teams.conversations.js";
import { TeamsChannelReader, TeamsChatsReader } from "./teams.reader.js";

const TEAMS = "microsoft_teams" as const;
const PARALLEL = 4;
const DAY_MS = 24 * 60 * 60_000;

// The chats of an account: what is watched of it from the moment it is added.
export const chatsOf = (who: Pick<ProviderIdentity, "key" | "login">): ProviderScope => {
  const { tenant, objectId } = microsoftUserOf(who.key);
  return { kind: "teams_chats", scopeKey: teamsChatsScope(tenant, objectId), organization: who.login.slice(0, 120), project: null, name: "Chats", archived: false, member: null };
};

@Injectable()
export class TeamsTodayAdapter implements TodayProviderPort {
  readonly provider = TEAMS;

  constructor(
    @Inject(TeamsAccess) private readonly access: TeamsAccess,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(TeamsConversations) private readonly conversations: TeamsConversations,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  at(orbitId: string, profile: string): string {
    return teamsHandle(orbitId, profile);
  }

  forget(_: string, profile: string): void {
    this.access.forget(profile);
  }

  // Asked of Microsoft now, unless a short while ago will do: a token it gave stands for its person until it runs out. A
  // renewal that says nothing of the person is still theirs: a refresh token is one person's.
  async identify(handle: string, o: OpenOptions = {}): Promise<ProviderIdentity> {
    const { identity: said, connection } = await this.access.token(handle, { fresh: o.brief !== true });
    const { login, displayName, tenant, canWrite } = connection.view;
    if (said === null) return { key: connection.identityKey, login, displayName, tenant, canWrite };
    return { key: microsoftKeyOf(said), login: said.username, displayName: said.displayName, tenant: said.tenant, canWrite };
  }

  // The teams the person is in; or, of one of them, its channels.
  async scopes(handle: string, at: { organization: string | null; cursor: string | null }, o: AskOptions = {}): Promise<ProviderScopePage> {
    const { tenant } = microsoftUserOf((await this.forChannels(handle)).identityKey);
    const teamId = at.organization;
    if (teamId === null) return { organizations: await this.api.teams(handle, o), organization: null, scopes: [], nextCursor: null };
    const [team, channels] = await Promise.all([this.api.team(handle, teamId, o), this.api.channels(handle, teamId, o)]);
    const scopes = channels.map((c): ProviderScope => ({ ...channelScope({ tenant, teamId, channelId: c.id }), organization: team.name, name: c.name, archived: c.archived }));
    return { organizations: [], organization: teamId, scopes, nextCursor: null };
  }

  async find(handle: string, refs: readonly ScopeRef[], o: AskOptions = {}): Promise<FoundScope[]> {
    const connection = await this.access.connection(handle);
    return inParallel(refs, PARALLEL, async (ref) => {
      try {
        return { found: await this.now(handle, connection, ref, o) };
      } catch (err) {
        return { found: null, why: refusalOf(err) };
      }
    });
  }

  async open(handle: string, scope: Omit<ProviderScope, "archived">, who: ProviderIdentity, o: OpenOptions = {}): Promise<ScopeReader> {
    const { signal, meter, brief } = o;
    const ask: TeamsCall = { signal, meter };
    const connection = await this.access.connection(handle);
    const mine = await this.mine(connection.orbitId);
    const at = { api: this.api, conversations: this.conversations, handle, mine, from: this.clock.now().getTime() - TODAY_TALK_LIMITS.days * DAY_MS, ask };
    const channel = teamsChannelOf(scope.scopeKey);
    if (channel === null) return new TeamsChatsReader({ ...at, scope: chatsOf(who) }, microsoftUserOf(who.key).tenant);
    await this.forChannels(handle);
    return new TeamsChannelReader({ ...at, scope: brief === true ? { ...scope, archived: false } : await this.now(handle, connection, scope, ask) }, channel);
  }

  // The ids of all the accounts of a person there: what any of them wrote is theirs.
  private async mine(orbitId: string): Promise<ReadonlySet<string>> {
    return new Set((await this.connections.live(orbitId)).flatMap((c) => (c.view.provider === TEAMS ? [microsoftUserOf(c.identityKey).objectId] : [])));
  }

  // One conversation as it is there now, for its person to read: the same look Today concludes from.
  async conversation(handle: string, objectKey: string, o: AskOptions = {}): Promise<{ read: TeamsConversation; mine: ReadonlySet<string> }> {
    const ref = teamsConversationOf(objectKey);
    if (ref === null) throw nothingThere();
    const { orbitId } = ref.chat === null ? await this.forChannels(handle) : await this.access.connection(handle);
    const mine = await this.mine(orbitId);
    return { read: await this.conversations.read(handle, ref, mine, o), mine };
  }

  // A scope as Microsoft has it now, by its key: a channel is only ever chosen from its list.
  private async now(handle: string, connection: TodayConnection, ref: ScopeRef, o: AskOptions): Promise<ProviderScope> {
    const mine = chatsOf({ key: connection.identityKey, login: connection.view.login });
    if (ref.scopeKey === mine.scopeKey) {
      // Whether its chats may be read, one look at them says.
      await this.api.chats(handle, null, o);
      return mine;
    }
    const channel = ref.scopeKey === null ? null : teamsChannelOf(ref.scopeKey);
    if (channel === null || channel.tenant !== microsoftUserOf(connection.identityKey).tenant) throw nothingThere();
    await this.forChannels(handle);
    const [team, c] = await Promise.all([this.api.team(handle, channel.teamId, o), this.api.channel(handle, channel.teamId, channel.channelId, o)]);
    return { ...channelScope(channel), organization: team.name, name: c.name, archived: c.archived };
  }

  // Channels are asked for apart from chats: without that Microsoft would only say no.
  private async forChannels(handle: string): Promise<TodayConnection> {
    const connection = await this.access.connection(handle);
    if (mayReadChannels(connection.granted)) return connection;
    throw new ProviderError(TEAMS, `${connection.view.login} has not allowed Orbit Web to read channels: allow it in Settings › Connections first`, { problem: "forbidden", hint: "channels_not_allowed" });
  }
}

const channelScope = (c: TeamsChannelRef): Omit<ProviderScope, "organization" | "name" | "archived"> => ({ kind: "teams_channel", scopeKey: teamsChannelScope(c.tenant, c.teamId, c.channelId), project: null, member: null });
