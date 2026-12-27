// WHICH CONVERSATIONS A TEAMS ACCOUNT HAS, as Microsoft says it now: what a person chooses from when they let somebody read
// one, or when a source is to listen to one; and what those they chose are. A chat is one the account is in. A channel is one
// it reads in Orbit Today: that is where its person chose the team and the channel, and allowed Orbit Web to read them.
//
// Choosing lets nobody read anything, and what is listed here is kept nowhere: only what is chosen is, by its key and by what
// it was called then.
import { Inject, Injectable } from "@nestjs/common";
import { TEAMS_LIMITS, type TeamsChatChoice, type TeamsChoicesPage, type TeamsConversation } from "@orbit-web/contracts";
import { cutText } from "../../../common/plain-text.js";
import { TeamsApi, type TeamsPeopledChat } from "../../../infra/microsoft/teams.api.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { PageCursors } from "../../shared/application/page-cursors.js";
import { invalid, unprocessable } from "../../shared/domain.js";
import { asRequestError, inParallel, isAccessLost, refusalOf } from "../../today/application/provider-refusals.js";
import { microsoftUserOf, teamsChatKey } from "../../today/domain/scopes.js";
import type { TodayConnection } from "../../today/infrastructure/connections.repository.js";
import { TodaySourceRepository } from "../../today/infrastructure/sources.repository.js";
import { calledBy } from "../../today/infrastructure/teams.conversations.js";
import { NAMELESS, placeOf } from "../domain/conversations.js";
import { TeamsAccounts } from "./teams-accounts.js";

const PARALLEL = 4;

const nameOf = (chat: TeamsPeopledChat, mine: ReadonlySet<string>): string => cutText(chat.topic ?? calledBy(chat.people, mine) ?? NAMELESS[chat.type], TEAMS_LIMITS.nameLength);

@Injectable()
export class ConversationDirectory {
  private readonly cursors = new PageCursors();

  constructor(
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  // A page of the account's chats, the one last written in first; and, with the first page, the channels it reads.
  async choices(actor: Actor, connectionId: string, cursor: string | undefined): Promise<TeamsChoicesPage> {
    assertPerson(actor, "chooses among a Teams account's conversations");
    await this.governance.authorizeRead(actor, "today.read", "today:connection:microsoft_teams");
    const { orbitId } = actor.command;
    const c = await this.accounts.working(orbitId, connectionId);
    const scope = [orbitId, c.view.id, "chats"];
    const page = cursor === undefined || cursor === "" ? null : this.cursors.open(scope, cursor);
    if (page === null && cursor !== undefined && cursor !== "") throw invalid("invalid_cursor", "That cursor is not one this list gave (none is good once Orbit Web restarted): read the first page again.");
    const [mine, channels] = await Promise.all([this.accounts.mine(orbitId), page === null ? this.channels(c) : []]);
    const read = await this.accounts.use(c, ({ handle, ask }) => this.api.peopledChats(handle, page, ask)).catch((err: unknown) => {
      throw asRequestError(err);
    });
    const { tenant } = microsoftUserOf(c.identityKey);
    const chats = read.values.map((chat): TeamsChatChoice => ({ key: teamsChatKey(tenant, chat.id), type: chat.type, name: nameOf(chat, mine), lastAt: chat.last?.at ?? null }));
    return { connectionId: c.view.id, chats, channels, nextCursor: read.next === null ? null : this.cursors.make(scope, read.next) };
  }

  // Those of the account's conversations these are, as they are now, in the order they were named. Refused when one is not.
  async named(c: TodayConnection, keys: readonly string[]): Promise<TeamsConversation[]> {
    if (keys.length === 0) return [];
    const { tenant } = microsoftUserOf(c.identityKey);
    const channels = new Map((await this.channels(c)).map((x) => [x.key, x]));
    const mine = await this.accounts.mine(c.orbitId);
    const none = (key: string): never => {
      const what = placeOf(key).kind === "channel" ? "a channel it reads: its person chooses that in Settings › Connections" : "a chat it is in now";
      throw unprocessable("conversation_unknown", `${c.view.login} does not have ${JSON.stringify(key.slice(0, 120))}: that is not ${what}. Choose again from its conversations.`);
    };
    return this.accounts
      .use(c, ({ handle, ask }) =>
        inParallel(keys, PARALLEL, async (key): Promise<TeamsConversation> => {
          const place = placeOf(key);
          if (place.kind === "channel") return channels.get(key) ?? none(key);
          if (place.tenant !== tenant) return none(key);
          const chat = await this.api.peopledChat(handle, place.chatId, ask).catch((err: unknown) => (isAccessLost(refusalOf(err)) ? none(key) : Promise.reject(err as Error)));
          return { key, type: chat.type, name: nameOf(chat, mine) };
        }),
      )
      .catch((err: unknown) => {
        throw asRequestError(err);
      });
  }

  // The channels the account reads in Orbit Today, each by its team and its name.
  private async channels(c: TodayConnection): Promise<TeamsConversation[]> {
    const read = (await this.sources.of(c.orbitId, c.view.id)).map((s) => s.view).filter((s) => s.kind === "teams_channel" && s.state === "active");
    return read.map((s): TeamsConversation => ({ key: s.scopeKey, type: "channel", name: cutText(`${s.organization} › ${s.name}`, TEAMS_LIMITS.nameLength) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }
}
