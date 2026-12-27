// THE WORDS THE COMPANY'S TEAMS CONVERSATIONS ARE SAID IN (0.9.0, F9), wherever a page shows one: what a conversation is and
// what it is called, who reads what is written there, and how a proposed message stands -- "sent" only where that is known.
import type { TeamsConversation, TeamsOutboundState, TeamsOutboundView } from "@orbit-web/contracts";
import type { I18nContextValue } from "../../i18n";
import type { StateWord } from "../today/words";

type T = I18nContextValue["t"];

export const MESSAGE_STATE: Readonly<Record<TeamsOutboundState, StateWord>> = {
  awaiting_approval: { key: "teams.message.state.awaitingApproval", color: "warning" },
  ready: { key: "teams.message.state.ready", color: "informative" },
  sending: { key: "teams.message.state.sending", color: "informative" },
  sent: { key: "teams.message.state.sent", color: "success" },
  unknown: { key: "teams.message.state.unknown", color: "warning" },
  failed: { key: "teams.message.state.failed", color: "danger" },
  refused: { key: "teams.message.state.refused", color: "danger" },
  rejected: { key: "teams.message.state.rejected", color: "subtle" },
  expired: { key: "teams.message.state.expired", color: "subtle" },
  cancelled: { key: "teams.message.state.cancelled", color: "subtle" },
};

// "Group chat", "Channel" ...: an employee reads a whole channel, and a person's Today one thread of it.
export const typeText = (c: Pick<TeamsConversation, "type">, t: T): string => (c.type === "channel" ? t("teams.channel") : t(`today.talk.type.${c.type}`));

export const whereText = (c: TeamsConversation, t: T): string => t("teams.where", { type: typeText(c, t), name: c.name });

// Everybody else in the chat: whom Microsoft names, how many it does not, and how many more there are.
export function readersText(m: Pick<TeamsOutboundView, "people" | "morePeople">, t: T): string {
  const named = m.people.filter((p) => p !== null);
  const unnamed = m.people.length - named.length;
  const said = [...named, ...(unnamed === 0 ? [] : [unnamed === 1 ? t("teams.message.somebody") : t("teams.message.unnamed", { n: unnamed })])];
  const list = said.length === 0 ? t("teams.message.nobody") : said.join(", ");
  return m.morePeople === 0 ? list : t("teams.message.more", { people: list, n: m.morePeople });
}
