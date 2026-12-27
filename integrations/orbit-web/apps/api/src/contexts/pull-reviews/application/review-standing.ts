// WHETHER THE WORK ON A REVIEW MAY GO ON, asked by whoever is about to do something of it: Work before every tool an attempt
// calls and when it hands in, Automation before a mission is made of an event. All that it stands on is read as it is now;
// what is made of that is domain/fate.ts.
//
// This is also where the two ports are answered through which Automation and Work know of reviews: the first asks which work
// an event is about (PULL_REVIEWS), the second what a confined mission is about, and whether what it hands in is an answer
// to it (CONFINED_WORK).
import { Inject, Injectable } from "@nestjs/common";
import { REVIEW_DRAFT_FILE, type HeldDraft, type MissionTarget, type ReviewTerms } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { PullReviews, ReviewRefusal, ReviewWork } from "../../automation/application/pull-reviews.port.js";
import type { MissionFile } from "../../execution/application/run-outcomes.port.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";
import { conflictWith } from "../../shared/domain.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { ReviewRequestReader } from "../../today/infrastructure/review-requests.reader.js";
import type { ConfinedWork } from "../../work/application/confined-work.port.js";
import { resourceOf, reviewTitle } from "../domain/asking.js";
import { ShownChange } from "../domain/change.js";
import { heldTo } from "../domain/draft.js";
import { fateOf, type Fate } from "../domain/fate.js";
import { FILES, GUIDE, listedFiles } from "../domain/handover.js";
import type { Review } from "../domain/review.js";
import { ReviewFiles } from "../infrastructure/review-files.js";
import { ReviewRepository, type StandingReview } from "../infrastructure/reviews.repository.js";
import { ReviewAccess } from "./review-access.js";
import { askCheck } from "./review-jobs.js";

const DRAFT_BYTES = 1024 * 1024;
const OVER = ["outdated", "stopped", "let_go"];
// A sentence said after another.
const clause = (s: string): string => `${s.charAt(0).toLowerCase()}${s.slice(1)}`.replace(/\.$/, "");

@Injectable()
export class ReviewStanding implements ConfinedWork, PullReviews {
  constructor(
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(ReviewRequestReader) private readonly requests: ReviewRequestReader,
    @Inject(ReviewAccess) private readonly access: ReviewAccess,
    @Inject(ReviewFiles) private readonly files_: ReviewFiles,
    @Inject(ArtifactStore) private readonly artifacts: ArtifactStore,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // How it stands with what is read of it now. `asking`: whether who works on it may still read the repository, too -- which
  // is asked as long as somebody does.
  async fate(orbitId: string, s: StandingReview, asking: boolean): Promise<Fate> {
    const request = (await this.requests.of(orbitId, [s.review.itemId], this.clock.now().getTime())).get(s.review.itemId) ?? null;
    const barred = asking && s.mission === "open" && s.employeeId !== null ? await this.access.barred(orbitId, s.employeeId, s.review) : null;
    return fateOf(s.review, { request, rule: s.rule, mission: s.mission, barred });
  }

  // ---- what Automation asks -----------------------------------------------------------------------------------------------------

  gap(orbitId: string, terms: ReviewTerms, target: MissionTarget): Promise<ReviewRefusal | null> {
    return this.access.gap(orbitId, terms, target);
  }

  async asked(orbitId: string, eventId: string, held: boolean): Promise<ReviewWork | ReviewRefusal> {
    const known = await this.reviews.ofEvent(orbitId, eventId);
    if (known !== null && held) await this.reviews.hold(orbitId, known.review.id);
    const s = held && known !== null ? await this.reviews.one(orbitId, known.review.id) : known;
    if (s === null || s.review.state !== "asked") return { code: "review_not_asked", words: s?.review.reason ? clause(s.review.reason) : "no review waits to be prepared with it" };
    const fate = await this.fate(orbitId, s, false);
    if (fate.is !== "stands") return { code: fate.why.code, words: clause(fate.why.words) };
    const { review, rule, target } = s;
    const gap = await this.access.gap(orbitId, { repositoryIds: [review.repositoryId], baseBranches: [review.baseRef] }, target);
    const repository = (await this.access.catalog(orbitId)).find((e) => e.id === review.repositoryId);
    if (gap !== null || repository === undefined || rule.terms === null) return gap ?? { code: "repository_unknown", words: "its repository is not among the company's" };
    return {
      reviewId: review.id,
      title: reviewTitle(repository.fullName, review.label, review.headSha),
      confined: { commands: review.commands, run: rule.terms.run },
      resource: resourceOf(repository),
      params: { repository: repository.fullName, pullRequest: review.number, headSha: review.headSha },
    };
  }

  async began(orbitId: string, reviewId: string, missionId: string): Promise<void> {
    await this.reviews.began(orbitId, reviewId, missionId, this.clock.now().toISOString());
  }

  // ---- what Work asks -------------------------------------------------------------------------------------------------------------

  async standing(orbitId: string, missionId: string): Promise<string | null> {
    const s = await this.reviews.ofMission(orbitId, missionId);
    if (s === null) return "What this work is about is not kept any more.";
    if (OVER.includes(s.review.state)) return s.review.reason ?? "Nothing waits for this work any more.";
    const fate = await this.fate(orbitId, s, false);
    return fate.is === "ends" ? fate.why.words : null;
  }

  async files(orbitId: string, missionId: string, employeeId: string): Promise<{ files: MissionFile[]; withheld: string[] }> {
    const s = await this.reviews.ofMission(orbitId, missionId);
    if (s === null) return { files: [], withheld: [] };
    const barred = await this.access.barred(orbitId, employeeId, s.review);
    if (barred !== null) return { files: [], withheld: [`The change this work is about: ${clause(barred)}.`] };
    return { files: (await this.reviews.files(orbitId, s.review.id)).map((f) => ({ missionId, name: f.name, about: f.about })), withheld: [] };
  }

  async read(orbitId: string, missionId: string, name: string): Promise<Buffer> {
    const s = await this.reviews.ofMission(orbitId, missionId);
    const file = s === null ? undefined : (await this.reviews.files(orbitId, s.review.id)).find((f) => f.name === name);
    if (s === null || file === undefined) throw new Error(`${name} is no file of this work`);
    return this.files_.read(orbitId, s.review.id, file);
  }

  // The draft its root hands in, held to the change it is about. Taken again, it takes the place of the one before; what the
  // person made of that one stays theirs.
  async answered(orbitId: string, missionId: string, artifacts: readonly { name: string; sha256: string; size: number }[]): Promise<(handoffId: string) => Promise<void>> {
    const known = await this.reviews.ofMission(orbitId, missionId);
    if (known !== null) await this.reviews.hold(orbitId, known.review.id);
    const over = await this.standing(orbitId, missionId);
    if (known === null || over !== null) throw conflictWith("review_over", `This draft is not taken: ${clause(over ?? "what it is about is not kept any more")}.`);
    const { review } = known;
    const draft = await this.draftIn(orbitId, review, artifacts);
    return async (handoffId) => {
      const at = this.clock.now().toISOString();
      await this.reviews.drafted(orbitId, review.id, handoffId, draft, at);
      await askCheck(this.jobs, orbitId, review.id, handoffId);
    };
  }

  private async draftIn(orbitId: string, review: Review, artifacts: readonly { name: string; sha256: string; size: number }[]): Promise<HeldDraft> {
    const no = (why: string): Error => conflictWith("review_not_accepted", `The draft is not taken: ${why}. /input/${GUIDE} says what ${REVIEW_DRAFT_FILE} is to be; put it right and hand it in again.`);
    const given = artifacts.find((a) => a.name === REVIEW_DRAFT_FILE);
    if (given === undefined) throw no(`there is no ${REVIEW_DRAFT_FILE} in /output`);
    if (given.size > DRAFT_BYTES) throw no(`${REVIEW_DRAFT_FILE} is larger than ${DRAFT_BYTES / 1024} KiB`);
    const text = this.artifacts.read(orbitId, given.sha256)?.toString("utf8");
    if (text === undefined) throw new Error(`${REVIEW_DRAFT_FILE} was handed in and is not there`);
    const files = await this.reviews.files(orbitId, review.id);
    const read = (f: (typeof files)[number]): Promise<Buffer> => this.files_.read(orbitId, review.id, f);
    const list = files.find((f) => f.name === FILES);
    if (list === undefined) throw no("the change it is about is not kept any more");
    const patch: Buffer[] = [];
    for (const f of files.filter((x) => x.kind === "diff")) patch.push(await read(f));
    const held = heldTo(new ShownChange(listedFiles((await read(list)).toString("utf8")), Buffer.concat(patch).toString("utf8")), text);
    if (!held.ok) throw no(held.problems.join("; "));
    return held.draft;
  }
}
