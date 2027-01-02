// WHAT EMPLOYEES' WORK DID OUTSIDE, KNOWN AGAIN WHEN IT COMES BACK (0.9.1, ADR 0069): told of each pull request and each state
// before it is written there (employee-access/outside-writes.port.ts), and asked of everything that is found at a provider
// whether it came of one of those. (What an employee sends by mail or in Teams carries its own mark, and is known by that.)
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { OutsideWritesSlot, type OutsideWrites, type OutsideWriting } from "../../../modules/employee-access/outside-writes.port.js";
import { azureWorkItem } from "../../automation/domain/provider-news.js";
import { cameOf } from "../domain/came-of.js";
import type { Whose } from "../domain/evaluation.js";
import type { Found, Item } from "../domain/occurrence.js";
import { OutsideWritesRepository, type ToWrite } from "../infrastructure/outside-writes.repository.js";

// How long what was written is asked about: what is said of a pull request months later is no echo of its being opened.
const LATELY_MS = 30 * 86_400_000;
const nobody = (): Promise<void> => Promise.resolve();

@Injectable()
export class OwnDoing implements OutsideWrites, OnModuleInit {
  constructor(
    @Inject(OutsideWritesSlot) private readonly slot: OutsideWritesSlot,
    @Inject(AccessStore) private readonly catalog: AccessStore,
    @Inject(OutsideWritesRepository) private readonly kept: OutsideWritesRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  async before(orbitId: string, missionId: string, w: OutsideWriting): Promise<(number: number) => Promise<void>> {
    const of = await this.known(orbitId, w);
    if (of === null) return nobody;
    const id = await this.kept.keep(orbitId, missionId, of, this.clock.now().toISOString());
    return (number) => this.kept.numbered(orbitId, id, number);
  }

  // What was found for a responsibility, each as what it came of makes it.
  async marked<T extends Item & Partial<Pick<Found, "correlationId">>>(orbitId: string, r: Whose, found: readonly T[], now: number): Promise<T[]> {
    const of = { repositories: [...new Set(found.flatMap((f) => f.repositories))], things: [...new Set(found.filter((f) => f.workType !== "pull_request").map((f) => f.subject))] };
    const writes = await this.kept.about(orbitId, of, new Date(now - LATELY_MS).toISOString());
    return writes.length === 0 ? [...found] : found.map((f) => cameOf(f, r, writes));
  }

  // (Of a repository that is not one of the company's nobody here is told anything.)
  private async known(orbitId: string, w: OutsideWriting): Promise<ToWrite | null> {
    if (w.what === "state") return { thing: azureWorkItem(w.organization, w.item), state: w.state };
    const entry = await this.catalog.entryOf(orbitId, w.connector, w.repository);
    return entry === null ? null : { repositoryId: entry.id, branch: w.branch, ...w.change };
  }
}
