// WHAT A TEAMS SOURCE LISTENS TO (0.9.0, Automation › Event sources; TEAMS_SOURCES): one conversation of one Teams account,
// chosen when the source is made and fixed for ever. It takes what is written there from then on, and nothing before.
//
// What a rule of the source may start is held to who may read the conversation: whoever receives the work has to be let read
// it, by a grant of their own or of their department's, or nothing is started (`gap`, asked when a rule is written, when it
// starts work and when an approval of that is carried out).
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTarget, SourceConversationRequest, SourceConversationView, TeamsConversation } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { TeamsApi, type TeamsMessage } from "../../../infra/microsoft/teams.api.js";
import { readable } from "../../../modules/employee-access/effective-access.service.js";
import type { PreparedConversation, TeamsSources } from "../../automation/application/teams-sources.port.js";
import { asRequestError } from "../../today/application/provider-refusals.js";
import { TeamsSubscriptionsService } from "../../today/application/teams-subscriptions.service.js";
import { microsoftUserOf, teamsChatsScope } from "../../today/domain/scopes.js";
import { ReceiverAccess } from "../../work/application/receiver-access.js";
import { placeOf } from "../domain/conversations.js";
import { WatchRepository } from "../infrastructure/watches.repository.js";
import { ConversationDirectory } from "./conversation-directory.js";
import { TeamsAccounts, type TeamsUse } from "./teams-accounts.js";

const DAY = 86_400_000;
// How far this server's clock may be from Microsoft's. What was written longer ago than that is not new, whether or not it
// was seen when a source was made.
const CLOCKS_APART = 10 * 60_000;

const iso = (at: number): string => new Date(at).toISOString();

@Injectable()
export class ConversationWatches implements TeamsSources {
  constructor(
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(ConversationDirectory) private readonly directory: ConversationDirectory,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(WatchRepository) private readonly watches: WatchRepository,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(ReceiverAccess) private readonly receivers: ReceiverAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async prepare(orbitId: string, r: SourceConversationRequest): Promise<PreparedConversation> {
    const c = await this.accounts.working(orbitId, r.connectionId);
    const conversation = (await this.directory.named(c, [r.key]))[0] as TeamsConversation;
    const newest = await this.accounts.use(c, (use) => this.newest(use, r.key)).catch((err: unknown) => {
      throw asRequestError(err);
    });
    const { tenant, objectId } = microsoftUserOf(c.identityKey);
    const scopeKey = placeOf(r.key).kind === "channel" ? r.key : teamsChatsScope(tenant, objectId);
    return { connectionId: c.view.id, conversation, scopeKey, beganAt: iso(Math.max(newest, this.clock.now().getTime() - CLOCKS_APART)) };
  }

  // When the last thing there was written, as a first look at it shows (0: nothing is).
  private async newest({ handle, ask }: TeamsUse, key: string): Promise<number> {
    const place = placeOf(key);
    const seen: TeamsMessage[] =
      place.kind === "chat"
        ? (await this.api.chatMessages(handle, place.chatId, ask)).values
        : (await this.api.threads(handle, place.channel.teamId, place.channel.channelId, null, ask)).values.flatMap((t) => [t.root, ...t.replies]);
    return Math.max(0, ...seen.map((m) => Date.parse(m.at)));
  }

  async listen(orbitId: string, sourceId: string, p: PreparedConversation, at: string): Promise<void> {
    await this.accounts.working(orbitId, p.connectionId, "share");
    await this.watches.insert(orbitId, { sourceId, ...p, wholeAt: iso(this.clock.now().getTime() + DAY) }, at);
  }

  async describe(orbitId: string, sourceIds: readonly string[]): Promise<Map<string, SourceConversationView>> {
    const [watches, hearing] = await Promise.all([this.watches.of(orbitId, sourceIds), this.subscriptions.hearingAt(orbitId)]);
    return new Map(watches.map((w) => [w.sourceId, { ...w.conversation, connectionId: w.connectionId, account: w.account, connectionState: w.connectionState, hearing: hearing(w.connectionId, w.scopeKey), lookedAt: w.lookedAt, lastError: w.lastError }]));
  }

  // What somebody holds is what lets them read it; whether the account's sign-in works now is the reading's to say.
  async gap(orbitId: string, sourceId: string, target: MissionTarget): Promise<{ code: string; words: string } | null> {
    if (target.kind === "ceo") return { code: "teams_target_ceo", words: "the template revision's missions go to the CEO, and work a Teams source starts goes to a department or an employee who is let read its conversation" };
    const w = (await this.watches.of(orbitId, [sourceId]))[0];
    if (w === undefined) return { code: "conversation_not_granted", words: "the event source listens to no conversation" };
    const to = await this.receivers.of(orbitId, target);
    if (to === null) return { code: "teams_target_gone", words: "whoever the template revision's missions go to is not here any more" };
    const held = to.map.teams.find((t) => t.connection.id === w.connectionId);
    if (held !== undefined && readable(held.access) && held.grant?.conversations.includes(w.conversation.key) === true) return null;
    return { code: "conversation_not_granted", words: `${to.name} may not read ${JSON.stringify(w.conversation.name)} of ${w.account} (a person lets them, on their Access page)` };
  }
}
