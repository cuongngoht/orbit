// WHAT AN EMPLOYEE MAY PROPOSE TO WRITE IN TEAMS, AS ITS TOOL: offered only while a grant lets it propose to a chat with an
// account that may send. What becomes of a proposal is outbound-proposals.ts's to say; here is the tool, its words -- Orbit
// Web's own: no conversation's word is in one -- and what its arguments must be.
import { Inject, Injectable } from "@nestjs/common";
import { TEAMS_LIMITS, teamsTextOf, teamsTextProblem, type TeamsOutboundState } from "@orbit-web/contracts";
import { TeamsApi } from "../../../infra/microsoft/teams.api.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { ConnectorTools } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { DomainError } from "../../shared/domain.js";
import { placeOf } from "../domain/conversations.js";
import type { OutboundRecord } from "../infrastructure/outbound.repository.js";
import { OutboundProposals } from "./outbound-proposals.js";
import { OutboundRights } from "./outbound-rights.js";
import { ReadableConversations } from "./readable-conversations.js";
import { ACCOUNT, CONVERSATION, obj, refuse, str, TeamsRefusal, TeamsTools, type TeamsCallOf } from "./teams-tools.js";

const PROPOSE: ToolSpec = {
  name: "teams_propose_message",
  description:
    `Propose a message to a chat you may read, where teams_conversations says you may propose. It goes out in the name of the person whose account it is: write it as theirs, as plain text of at most ${TEAMS_LIMITS.textChars} characters. ` +
    "Unless the account's policy lets it go by itself, a person reads exactly these words first and decides; nothing is sent before. You are not told when: hand in your work without waiting for it. Proposing the same words to the same chat again sends nothing more, and tells you what became of them.",
  inputSchema: obj({ conversation: CONVERSATION, account: ACCOUNT, text: str("The message, exactly as it is to be sent.", TEAMS_LIMITS.textChars) }, ["conversation", "text"]),
};

const BECAME: Record<TeamsOutboundState, (o: OutboundRecord) => string> = {
  awaiting_approval: () => "A person of the account is asked to approve it (Governance → Approvals). Nothing is sent before that.",
  ready: () => "Orbit Web sends it next.",
  sending: () => "Orbit Web is sending it.",
  sent: (o) => `It was sent at ${o.sentAt ?? o.updatedAt}${o.edited ? ", in words a person of the account changed first" : ""}.`,
  unknown: () => "Whether it was sent is not known: Orbit Web looks in the chat, or a person says.",
  failed: (o) => o.reason ?? "It was not sent.",
  refused: (o) => o.reason ?? "It is not sent.",
  rejected: () => "A person did not approve it.",
  expired: () => "Nobody approved it in time.",
  cancelled: () => "It was called off.",
};
// Those that say no.
const NO: readonly TeamsOutboundState[] = ["failed", "refused", "rejected", "expired", "cancelled"];

@Injectable()
export class TeamsSendTools implements ConnectorTools {
  constructor(
    @Inject(ReadableConversations) private readonly readable: ReadableConversations,
    @Inject(TeamsTools) private readonly reading: TeamsTools,
    @Inject(OutboundRights) private readonly rights: OutboundRights,
    @Inject(OutboundProposals) private readonly proposals: OutboundProposals,
    @Inject(TeamsApi) private readonly api: TeamsApi,
  ) {}

  async tools(orbitId: string, employeeId: string): Promise<ToolSpec[]> {
    return (await this.readable.of(orbitId, employeeId)).some((g) => g.propose && g.canSend) ? [PROPOSE] : [];
  }

  owns(name: string): boolean {
    return name === PROPOSE.name;
  }

  namedBy(): readonly string[] {
    return ["teams.send"];
  }

  async call(ctx: GovernanceContext, orbitId: string, employeeId: string, _name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
    const c: TeamsCallOf = { ctx, orbitId, employeeId, args, uses: new Set() };
    const said = await this.proposed(c).catch((err: unknown): ToolAnswer => {
      if (err instanceof TeamsRefusal || err instanceof DomainError) return { text: err.message, isError: true };
      throw err;
    });
    return c.uses.size === 0 ? said : { ...said, uses: [...c.uses] };
  }

  private async proposed(c: TeamsCallOf): Promise<ToolAnswer> {
    const binding = this.rights.attemptOf(c.ctx, c.orbitId, c.employeeId) ?? refuse("Only an employee's own work on an assignment proposes a message.");
    const to = await this.reading.granted(c);
    const place = placeOf(to.conversation.key);
    if (place.kind === "channel") return refuse("Messages are proposed to chats only: a channel is read.");
    if (!to.g.propose) return refuse(`You were not let propose messages with ${to.g.account}: a person lets you on your Access page (Office → your page → Access).`);
    if (!to.g.canSend) return refuse(`${to.g.account} does not let Orbit Web send messages: its person allows that in Settings → Connections.`);
    const text = typeof c.args.text === "string" ? teamsTextOf(c.args.text) : refuse("text must be the message, as text.");
    const problem = teamsTextProblem(text);
    if (problem !== null) return refuse(`Orbit Web does not take that message: ${problem}.`);
    const people = await this.reading.asked(c, to.g, ({ handle, ask }) => this.api.chatMembers(handle, place.chatId, ask));
    const { message, before } = await this.proposals.propose({ binding, orbitId: c.orbitId, employeeId: c.employeeId, to, text, people });
    return { text: `${before ? "You proposed exactly this to that chat already" : "Proposed"} (message ${message.id}). ${BECAME[message.state](message)}`, isError: NO.includes(message.state) };
  }
}
