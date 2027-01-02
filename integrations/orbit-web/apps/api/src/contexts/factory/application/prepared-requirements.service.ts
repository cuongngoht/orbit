// A REQUIREMENT DRAFTED FROM WHAT AN EMPLOYEE FOUND OUT (Factory context, application; 0.9.1, ADR 0069). Whoever looked into
// something may say in their result what is to be changed about it, as a requirement (requirement.json). That is a proposal:
// the account's owner drafts the requirement, from the result they accepted and in one step -- and accepts and transfers it as
// any other, or writes it anew first. Nobody else makes one of it, and nothing does by itself.
//
// One result comes to one requirement: whoever asks again is told which it is.
import { Inject, Injectable } from "@nestjs/common";
import { checkDraftFromResult, PREPARED_DELIVERABLES, PREPARED_REQUIREMENT, readPreparedRequirement, type FactoryRequirementView, type PreparedRequirement } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, unprocessable } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { PreparedRequirementsReader, type PreparedIn } from "../infrastructure/prepared-requirements.reader.js";
import { FactoryRequirementsService } from "./factory-requirements.service.js";

// No requirement is longer than that: a file that is says something else.
const LARGEST = 1024 * 1024;

@Injectable()
export class PreparedRequirements {
  constructor(
    @Inject(PreparedRequirementsReader) private readonly reader: PreparedRequirementsReader,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryRequirementsService) private readonly requirements: FactoryRequirementsService,
    @Inject(ArtifactStore) private readonly files: ArtifactStore,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async draft(actor: Actor, body: unknown): Promise<FactoryRequirementView> {
    assertPerson(actor, "drafts a Software Factory requirement");
    const { missionId, projectBindingId } = accepted(checkDraftFromResult(body));
    const { orbitId } = actor.command;
    return this.governance.command(actor, "factory.requirement.from_result", missionId, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const result = await this.reader.result(orbitId, missionId, PREPARED_REQUIREMENT);
      if (result === null) throw missing("The mission");
      const [before] = await this.reader.draftedFrom(orbitId, [missionId]);
      if (before !== undefined) throw conflictWith("already_drafted", "A requirement was drafted from this result already: go on with that one.", { requirementId: before.requirementId });
      const { digest, records } = result.accepted ?? NOT_ACCEPTED();
      const said = this.said(orbitId, result);
      const project = projectBindingId === undefined ? await this.projectOf(orbitId, result.repositories) : projectBindingId;
      const requirement = await this.requirements.draftRequirement(actor, { ...said, deliverables: PREPARED_DELIVERABLES, sourceKind: "direct", sourceMissionIds: [missionId], sourceRecordIds: records, handoffHashes: [digest], projectBindingId: project });
      await this.outbox.touched(orbitId, ["missions"], missionId);
      await this.governance.recorded(actor, "factory.requirement.from_result", "mission", missionId, 1, `a requirement was drafted from its result: ${requirement.id}`);
      return requirement;
    });
  }

  // What its file says.
  private said(orbitId: string, { confined, accepted: taken }: PreparedIn): PreparedRequirement {
    if (confined) throw refused("confined_result", "What this mission works with may not leave it: no requirement is drafted from its result.");
    const file = taken?.file ?? null;
    if (file === null) throw conflictWith("no_prepared_requirement", `Nobody prepared a requirement in this result: there is no ${PREPARED_REQUIREMENT} in it.`);
    const bytes = file.size > LARGEST ? null : this.files.read(orbitId, file.sha256);
    const r = bytes === null ? { ok: false as const, errors: ["it cannot be read"] } : readPreparedRequirement(bytes.toString("utf8"));
    if (!r.ok) throw unprocessable("prepared_requirement_unfit", `${PREPARED_REQUIREMENT} says no requirement: ${r.errors.join("; ")}.`, { problems: r.errors });
    return r.value;
  }

  // The one project that holds everything the work was given (null: none does, or several do, and its owner says which).
  private async projectOf(orbitId: string, repositories: readonly string[]): Promise<string | null> {
    if (repositories.length === 0) return null;
    const holds = (await this.factory.listBindings(orbitId)).filter((b) => !b.archived && repositories.every((id) => b.config.allowedRepositoryIds.includes(id)));
    return holds.length === 1 ? (holds[0]?.id ?? null) : null;
  }
}

const NOT_ACCEPTED = (): never => {
  throw conflictWith("result_not_accepted", "A requirement is drafted from a result that was accepted: accept this one first.");
};
