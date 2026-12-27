// AN EMPLOYEE PROPOSES A MESSAGE TO A TEAMS CHAT: it is kept as they wrote it, with who is in the chat now, and decided
// (outbound-rights.ts) in the same transaction -- a person is asked, it is sent next, or it is refused.
//
// Work that is done again -- its attempt was stopped and made anew, say -- may say the same to the same chat again. That is
// no second message: it is answered with what became of the first.
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import type { RunBinding } from "../../../infra/governance/stores.js";
import type { TeamsPerson } from "../../../infra/microsoft/teams.api.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { microsoftUserOf } from "../../today/domain/scopes.js";
import { othersIn } from "../domain/outbound.js";
import { TeamsOutboundRepository, type OutboundRecord } from "../infrastructure/outbound.repository.js";
import { digestOf, OutboundRights } from "./outbound-rights.js";
import { SEND_JOB, sendKey } from "./outbound-sender.js";
import { TeamsAccounts } from "./teams-accounts.js";
import { refuse, type GrantedConversation } from "./teams-tools.js";

export interface MessageProposal {
  binding: RunBinding;
  orbitId: string;
  employeeId: string;
  to: GrantedConversation;
  text: string;
  // Everybody in the chat, as Microsoft said just now.
  people: readonly TeamsPerson[];
}

@Injectable()
export class OutboundProposals {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TeamsOutboundRepository) private readonly outbound: TeamsOutboundRepository,
    @Inject(OutboundRights) private readonly rights: OutboundRights,
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // `before`: it was proposed already, and this is what became of it.
  async propose(p: MessageProposal): Promise<{ message: OutboundRecord; before: boolean }> {
    const { orbitId, employeeId, text, binding } = p;
    const { g, conversation } = p.to;
    const digest = digestOf(text);
    const id = randomUUID();
    const before = await this.db.tx(async () => {
      // The account's audit chain first, as everyone who changes one of these holds it before the row.
      await this.audit.holdChain(orbitId);
      const said = binding.assignmentId === undefined || binding.assignmentId === null ? null : await this.outbound.said(orbitId, binding.assignmentId, conversation.key, digest);
      if (said !== null) return said;
      const { identityKey } = await this.accounts.working(orbitId, g.connectionId, "share");
      const people = othersIn(p.people, microsoftUserOf(identityKey).objectId);
      const m = { id, connectionId: g.connectionId, account: g.account, employeeId, employeeName: await this.nameOf(orbitId, employeeId), missionId: binding.missionId ?? null, conversation, people, textDigest: digest };
      const why = await this.rights.standing(orbitId, m);
      if (why !== null) return refuse(`Orbit Web does not take that message: ${why}.`);
      const decided = await this.rights.letGo(binding, m);
      const at = this.clock.now().toISOString();
      await this.outbound.insert(orbitId, { ...m, ...decided, grantId: g.id, runId: binding.runId, assignmentId: binding.assignmentId ?? null, text, proposedDigest: digest }, at);
      if (decided.state === "ready") await this.jobs.enqueue(orbitId, SEND_JOB, sendKey(id, 1), { outboundId: id });
      await this.outbox.touched(orbitId, ["teams"]);
      return null;
    });
    return { message: before ?? ((await this.outbound.get(orbitId, id)) as OutboundRecord), before: before !== null };
  }

  private async nameOf(orbitId: string, employeeId: string): Promise<string> {
    const r = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    return r === null ? "An employee" : String(r.name);
  }
}
