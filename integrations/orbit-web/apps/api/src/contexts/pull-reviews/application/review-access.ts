// WHO MAY READ WHAT A REVIEW IS ABOUT. The change is given to whoever works on it only as far as the company lets them read
// its repository, at the branch it goes into: as for every other way they have to it (modules/employee-access). It is asked
// when a rule is written, before work is begun, when it is given, and at every look while it goes on.
import { Inject, Injectable } from "@nestjs/common";
import { branchAllowed, type MissionTarget, type RepositoryCatalogEntry, type ReviewTerms } from "@orbit-web/contracts";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { readable } from "../../../modules/employee-access/effective-access.service.js";
import { ReceiverAccess, type Receiver } from "../../work/application/receiver-access.js";
import type { Review, Why } from "../domain/review.js";

const NAMED = 5;
const listed = (names: readonly string[]): string => `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ""}`;

@Injectable()
export class ReviewAccess {
  constructor(
    @Inject(AccessStore) private readonly store: AccessStore,
    @Inject(ReceiverAccess) private readonly receivers: ReceiverAccess,
  ) {}

  // The company's repositories, those it put away too.
  catalog(orbitId: string): Promise<RepositoryCatalogEntry[]> {
    return this.store.catalog(orbitId, true);
  }

  // Why whoever would be given the work may not read what it is about (null: they may), in words that go on a sentence.
  async gap(orbitId: string, about: Pick<ReviewTerms, "repositoryIds" | "baseBranches">, target: MissionTarget): Promise<Why | null> {
    if (target.kind === "ceo") return { code: "review_target_ceo", words: "its work goes to the CEO, and a review is prepared by a department or by one of its people" };
    const to = await this.receivers.of(orbitId, target);
    return to === null ? { code: "review_target_gone", words: "whoever its work goes to is not here any more" } : this.gapOf(orbitId, about, to);
  }

  // The same of who works on one now, as a sentence.
  async barred(orbitId: string, employeeId: string, r: Pick<Review, "repositoryId" | "baseRef">): Promise<string | null> {
    const to = await this.receivers.employee(orbitId, employeeId);
    const gap = to === null ? { words: "whoever works on it is not here any more" } : await this.gapOf(orbitId, { repositoryIds: [r.repositoryId], baseBranches: [r.baseRef] }, to);
    return gap === null ? null : `${gap.words.charAt(0).toUpperCase()}${gap.words.slice(1)}.`;
  }

  private async gapOf(orbitId: string, about: Pick<ReviewTerms, "repositoryIds" | "baseBranches">, to: Receiver): Promise<Why | null> {
    const held = new Map(to.map.repositories.map((r) => [r.entry.id, r]));
    const closed = about.repositoryIds.filter((id) => {
      const r = held.get(id);
      return r === undefined || !readable(r.access);
    });
    if (closed.length > 0) {
      const names = new Map((await this.catalog(orbitId)).map((e) => [e.id, e]));
      if (closed.some((id) => names.get(id)?.archivedAt !== null)) return { code: "repository_unknown", words: `${listed(closed.map((id) => names.get(id)?.fullName ?? "one repository"))} is not among the company's repositories` };
      return { code: "repository_not_readable", words: `${to.name} may not read ${listed(closed.map((id) => names.get(id)?.fullName as string))}` };
    }
    const branches = about.repositoryIds.flatMap((id) => {
      const r = held.get(id);
      return r === undefined ? [] : about.baseBranches.filter((b) => !branchAllowed(r.access, b)).map((b) => `${b} of ${r.entry.fullName}`);
    });
    return branches.length === 0 ? null : { code: "repository_not_readable", words: `${to.name} may not read ${listed(branches)}` };
  }
}
