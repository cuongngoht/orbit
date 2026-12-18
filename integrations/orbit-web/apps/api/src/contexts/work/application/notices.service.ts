// NOTICES (Work context, 0.8.2): a report delivered to a person's Needs me is a NOTICE -- read, never decided. A person of
// the account acknowledges it, and it leaves the open items; nothing else moves.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, type InboxItem } from "@orbit-web/contracts";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../infrastructure/decisions.js";

@Injectable()
export class NoticesService {
  constructor(
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  // One already read (or none) is not found.
  async acknowledge(actor: Actor, id: string): Promise<InboxItem> {
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "notice.acknowledge", id, async () => {
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      if (actor.owner === null) throw refused("owner_required", "Only a person of the account reads its notices.");
      const item = isWorkforceId(id) ? await this.decisions.acknowledge(orbitId, id, actor.command.actor) : null;
      if (item === null) throw missing("Open notice");
      await this.outbox.touched(orbitId, ["inbox"], item.missionId);
      await this.governance.recorded(actor, "notice.acknowledge", "decision", id, 0, item.title);
      return item;
    });
  }
}
