// WHAT THE COMPANY DOES WITH A TEAMS ACCOUNT, AS ITS PERSON'S TODAY TELLS IT (TEAMS_COMPANY).
//
// Somebody wrote: whoever listens to that conversation looks at it, once the turn is over (conversation-listener.ts). It is
// written down before Microsoft is answered, so what it said is not lost.
//
// An account that is removed takes back every grant on it, in the same transaction, and whoever keeps running attempts honest
// looks at them again once that is committed. What waited to go out as it is called off. Its sources stay, listen no more, and
// say so. One that is to send nothing any more keeps all of that but what was let go and is not out yet: a message goes
// because somebody lets it go while the account may send, never because the account may send again.
import { Inject, Injectable } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { TeamsCompany } from "../../today/application/teams-company.port.js";
import { LONGEST_MS, QUIET_MS } from "../domain/turns.js";
import { ConversationGrantRepository } from "../infrastructure/conversation-grants.repository.js";
import { TeamsOutboundRepository, UNSENT } from "../infrastructure/outbound.repository.js";
import { WatchRepository } from "../infrastructure/watches.repository.js";
import { grantSetting } from "./conversation-grants.service.js";

const REMOVED = "its Teams account was removed";
const counted = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;
const calledOff = (unsent: number): string[] => (unsent === 0 ? [] : [`${counted(unsent, "message", "messages")} not sent yet called off`]);

@Injectable()
export class CompanyConversations implements TeamsCompany {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ConversationGrantRepository) private readonly grants: ConversationGrantRepository,
    @Inject(WatchRepository) private readonly watches: WatchRepository,
    @Inject(TeamsOutboundRepository) private readonly outbound: TeamsOutboundRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async written(scopeKey: string, objectKeys: readonly string[]): Promise<void> {
    const now = this.clock.now().getTime();
    await this.watches.asked(scopeKey, objectKeys, { now: new Date(now).toISOString(), soon: new Date(now + QUIET_MS).toISOString(), longestMs: LONGEST_MS });
  }

  async missed(scopeKey: string): Promise<void> {
    await this.watches.missed(scopeKey, this.clock.now().toISOString());
  }

  async ended(orbitId: string, connectionId: string, by: string, at: string): Promise<string[]> {
    const holders = await this.grants.revokeAccount(orbitId, connectionId, by, at, REMOVED);
    const unsent = await this.outbound.cancelUnsent(orbitId, connectionId, UNSENT, "Its Teams account was removed before it was sent.", at);
    if (holders.length === 0 && unsent === 0) return [];
    for (const h of holders) await this.audit.record(systemContext("orbit-web", orbitId), { type: "settings.privileged.changed", outcome: "narrowed", data: grantSetting(h, connectionId, `off (${REMOVED})`) });
    this.db.afterCommit(() => {
      for (const h of holders) this.hooks.changed(orbitId, { ...(h.kind === "employee" ? { employeeId: h.id } : { departmentId: h.id }), cause: "a Teams account whose conversations could be read was removed" });
    });
    await this.outbox.touched(orbitId, ["teams"]);
    return [...(holders.length === 0 ? [] : [`${counted(holders.length, "grant", "grants")} on its conversations taken back`]), ...calledOff(unsent)];
  }

  async silenced(orbitId: string, connectionId: string, at: string): Promise<string[]> {
    const unsent = await this.outbound.cancelUnsent(orbitId, connectionId, ["ready"], "Its Teams account was to send nothing any more before it was sent.", at);
    if (unsent > 0) await this.outbox.touched(orbitId, ["teams"]);
    return calledOff(unsent);
  }
}
