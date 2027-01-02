// HOW FAR SOMETHING FOUND HAS COME (0.9.1, ADR 0069): the failure, the work on it, the requirement that came of that, the
// Factory's order with every step of its delivery, and the thing itself at its provider. Nothing here concludes one from
// another, and nothing is kept: each is read where it is, when somebody looks.
import { Inject, Injectable } from "@nestjs/common";
import { PREPARED_REQUIREMENT, type AutonomyChainView } from "@orbit-web/contracts";
import { FactoryRepository } from "../../factory/infrastructure/factory.repository.js";
import { PreparedRequirementsReader, type DraftedFrom } from "../../factory/infrastructure/prepared-requirements.reader.js";
import type { Occurrence } from "../domain/occurrence.js";
import { ChainReader } from "../infrastructure/chain.reader.js";

const numberOf = (v: unknown): number | null => (typeof v === "number" ? v : null);

@Injectable()
export class Chains {
  constructor(
    @Inject(ChainReader) private readonly reader: ChainReader,
    @Inject(PreparedRequirementsReader) private readonly prepared: PreparedRequirementsReader,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
  ) {}

  async of(orbitId: string, o: Occurrence): Promise<AutonomyChainView> {
    const work = o.missionId === null ? null : await this.reader.work(orbitId, o.missionId);
    const drafted = work === null ? undefined : (await this.prepared.draftedFrom(orbitId, [work.missionId])).at(-1);
    return {
      failure: typeof o.facts.failed === "string" ? { words: o.facts.failed, attempt: numberOf(o.facts.attempt) ?? 1, attempts: numberOf(o.facts.attempts) } : null,
      work,
      requirement: drafted !== undefined ? { id: drafted.requirementId, state: drafted.state } : work?.state === "accepted" && (await this.isPrepared(orbitId, work.missionId)) ? { id: null, state: "prepared" } : null,
      order: drafted === undefined ? null : await this.order(orbitId, drafted),
      there: await this.reader.there(orbitId, o),
    };
  }

  private async isPrepared(orbitId: string, missionId: string): Promise<boolean> {
    const result = await this.prepared.result(orbitId, missionId, PREPARED_REQUIREMENT);
    return result !== null && !result.confined && (result.accepted?.file ?? null) !== null;
  }

  private async order(orbitId: string, { order }: DraftedFrom): Promise<AutonomyChainView["order"]> {
    const o = order === null ? null : await this.factory.getOrder(orbitId, order.id);
    if (o === null) return null;
    const { steps, pullRequest } = o.deliveryReview;
    return { id: o.id, missionId: o.missionId, deliveryTarget: o.deliveryTarget, steps, pullRequest: pullRequest.url === null ? null : { url: pullRequest.url, number: pullRequest.number, state: pullRequest.state } };
  }
}
