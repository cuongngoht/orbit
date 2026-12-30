// THE DRAFTS, READ AND CHANGED BY THE PERSON THEY WERE PREPARED FOR. Nothing here says anything at a provider: what the
// person makes of a draft is kept beside it as their own text, and copied by them.
//
// A draft is found where it is needed: at the pull request on Orbit Today -- while that may be shown -- and at the mission
// that wrote it, which is the company's own for as long as it keeps it.
import { Inject, Injectable } from "@nestjs/common";
import { checkSavePullReviewText, isWorkforceId, type PullReviewsView, type PullReviewView } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TodayBoardService } from "../../today/application/board.service.js";
import { itemIdOf, itemKey } from "../../today/domain/entry.js";
import { ReviewRepository, type ReviewRead } from "../infrastructure/reviews.repository.js";

const REVIEW = "Review";
const RESOURCE = "today:items";

@Injectable()
export class PullReviewsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ReviewRepository) private readonly reviews: ReviewRepository,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Those of one pull request on Today, by its key there, or of one mission: the newest version first.
  async list(actor: Actor, q: { item?: unknown; mission?: unknown }): Promise<PullReviewsView> {
    if ((q.item === undefined) === (q.mission === undefined)) throw invalid("invalid_request", "Name either an item of Orbit Today or a mission.");
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const rows = q.item === undefined ? await this.ofMission(orbitId, q.mission) : await this.ofItem(orbitId, q.item, now);
      return { reviews: await this.views(orbitId, rows, now), asOf: new Date(now).toISOString() };
    });
  }

  async one(actor: Actor, id: string): Promise<PullReviewView> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const r = isWorkforceId(id) ? await this.reviews.read(orbitId, id) : null;
      if (r === null) throw missing(REVIEW);
      return (await this.views(orbitId, [r], this.clock.now().getTime()))[0] as PullReviewView;
    });
  }

  // The person's own text of a draft; null: the draft as it was handed in, again.
  async saveText(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<PullReviewView> {
    assertPerson(actor, "changes the draft of a review");
    const { orbitId } = actor.command;
    if (!isWorkforceId(id) || (await this.reviews.read(orbitId, id)) === null) throw missing(REVIEW);
    const { text } = accepted(checkSavePullReviewText(body));
    await this.governance.command(actor, "pull_review.text", id, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.plan.change", id, { subject: `pull_review:${id}` });
      const held = await this.reviews.hold(orbitId, id);
      const r = held === null ? null : await this.reviews.read(orbitId, id);
      if (r === null) throw missing(REVIEW);
      if (r.version !== expectedVersion) throw stale("This review changed since you read it: load the latest.", { version: r.version });
      if (r.draft === null) throw conflictWith("review_no_draft", "There is no draft to change yet.");
      if (r.own === text) return;
      await this.reviews.ownText(orbitId, id, text, this.clock.now().toISOString());
      await this.outbox.touched(orbitId, ["today"], r.mission?.id);
      await this.governance.recorded(actor, "pull_review.text", "pull_review", id, r.version + 1, text === null ? "the draft as it was handed in" : `their own text, ${text.length} characters`);
    });
    return this.one(actor, id);
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "reads the drafts of their reviews");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return actor.command.orbitId;
  }

  private async ofItem(orbitId: string, key: unknown, now: number): Promise<ReviewRead[]> {
    const itemId = typeof key === "string" ? itemIdOf(key) : null;
    if (itemId === null || !(await this.board.showing(orbitId, [itemId], now)).has(itemId)) throw missing("The item");
    return this.reviews.readOfItem(orbitId, itemId);
  }

  private async ofMission(orbitId: string, id: unknown): Promise<ReviewRead[]> {
    return isWorkforceId(id) ? this.reviews.readOfMission(orbitId, id) : [];
  }

  private async views(orbitId: string, rows: readonly ReviewRead[], now: number): Promise<PullReviewView[]> {
    const showing = await this.board.showing(orbitId, rows.map((r) => r.itemId), now);
    const ran = await this.reviews.ran(orbitId, rows.flatMap((r) => r.mission?.id ?? []));
    return rows.map(({ itemId, ...r }) => ({ ...r, key: showing.has(itemId) ? itemKey(itemId) : null, ran: ran.get(r.mission?.id ?? "") ?? [] }));
  }
}
