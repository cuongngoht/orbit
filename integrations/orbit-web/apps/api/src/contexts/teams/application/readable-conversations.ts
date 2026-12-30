// WHAT AN EMPLOYEE READS A PERSON'S TEAMS ACCOUNTS WITH, NOW: for each account, the grant the access resolver says it reads
// through -- its own, else its department's; a temporary assistant only its lead's -- when the resolver lets it read at all
// (the company's ceiling, its own restriction, its employment), while the account is signed in. Proposing a message is what
// the grant says only where the resolver lets it write (READ_WRITE): a READ_ONLY holder reads. Asked at every call of a
// Teams tool, and for every message proposed or sent, so what was taken back since gives nothing.
import { Inject, Injectable } from "@nestjs/common";
import { EffectiveAccessService, readable, writable } from "../../../modules/employee-access/effective-access.service.js";
import { ConversationGrantRepository, type LiveConversationGrant } from "../infrastructure/conversation-grants.repository.js";

@Injectable()
export class ReadableConversations {
  constructor(
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(ConversationGrantRepository) private readonly grants: ConversationGrantRepository,
  ) {}

  async of(orbitId: string, employeeId: string): Promise<LiveConversationGrant[]> {
    const held = (await this.access.teamsOf(orbitId, employeeId)).filter((t) => readable(t.access) && t.grant !== null);
    const proposing = new Set(held.filter((t) => writable(t.access)).map((t) => t.grant?.id));
    const live = await this.grants.live(orbitId, held.map((t) => t.grant?.id ?? ""));
    return live.map((g) => (proposing.has(g.id) ? g : { ...g, propose: false }));
  }
}
