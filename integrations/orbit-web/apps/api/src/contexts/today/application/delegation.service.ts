// GIVING WORK AWAY THAT WAITS FOR A PERSON (Orbit Today, F5): to a department, or -- of software -- as a requirement drafted
// for the Software Factory. A person's alone, and never by itself: that something was found starts nothing.
//
// TWO STEPS. The preview says exactly what would be; the confirmation names it by its digests and works everything out again,
// in one transaction that holds the account's rules, the item and whoever receives the work. What is not what was shown is
// refused with what changed, and nothing is made. What is, becomes one mission and its link, together: the link is unique
// for the item, the time it is the person's and what was made of it, so two pages, two keys and an answer that was lost on
// its way come to the same mission.
//
// The mission is made by the one command every mission is made by (MissionsService), and a requirement by the Factory's own.
// Nothing here goes around either: a department that takes no work, the policy, the guard before the Factory all say no
// here as they do there.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkDelegateTodayItem,
  checkTodayDelegation,
  isIdempotencyKey,
  type MissionAccepted,
  type TodayDelegated,
  type TodayDelegationAsk,
  type TodayDelegationChoices,
  type TodayDelegationPreview,
  type TodayPreviewChanged,
  type TodayRequirementDrafted,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { SourcesService } from "../../../modules/sources/sources.module.js";
import { FactoryRequirementsService } from "../../factory/application/factory-requirements.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing } from "../../shared/domain.js";
import { Idempotency, requestDigest, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { MissionsService, NOTHING_AGAINST } from "../../work/application/missions.service.js";
import { BY_A_PERSON } from "../../work/domain/origin.js";
import { changedParts, type SaidMessage } from "../domain/delegation.js";
import { itemIdOf } from "../domain/entry.js";
import { goesOn } from "../domain/links.js";
import { TodayItemRepository } from "../infrastructure/items.repository.js";
import { FOLLOWED, TodayLinkRepository, type NewLink } from "../infrastructure/links.repository.js";
import { TodayReminderRepository } from "../infrastructure/reminders.repository.js";
import { TodayBoardService, type ShownItem } from "./board.service.js";
import { TodayConversationsService } from "./conversations.service.js";
import { placeOfItem, TodayReceivers } from "./delegation-receivers.js";
import { TodayDelegationTerms, type Terms } from "./delegation-terms.js";
import { TodayItemLook } from "./item-look.js";

const GIVES = "gives work that waits for them away";
const iso = (at: number): string => new Date(at).toISOString();

// What had to be asked for before the terms are worked out.
interface Asked {
  said: SaidMessage[];
  reachable: boolean;
}

@Injectable()
export class TodayDelegationService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayReceivers) private readonly receivers: TodayReceivers,
    @Inject(TodayDelegationTerms) private readonly terms: TodayDelegationTerms,
    @Inject(TodayItemLook) private readonly look: TodayItemLook,
    @Inject(TodayConversationsService) private readonly conversations: TodayConversationsService,
    @Inject(TodayItemRepository) private readonly items: TodayItemRepository,
    @Inject(TodayLinkRepository) private readonly links: TodayLinkRepository,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(SourcesService) private readonly repositories: SourcesService,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(FactoryRequirementsService) private readonly factory: FactoryRequirementsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private now = (): number => this.clock.now().getTime();

  // Who could take it.
  async choices(actor: Actor, key: string): Promise<TodayDelegationChoices> {
    const itemId = await this.reading(actor, key);
    const { orbitId } = actor.command;
    return this.db.snapshot(async () => this.receivers.choices(orbitId, await this.open(orbitId, itemId), this.now()));
  }

  // Exactly what would be given, to whom, and on what terms. Nothing is made, and nothing is held for it.
  async preview(actor: Actor, key: string, body: unknown): Promise<TodayDelegationPreview> {
    const itemId = await this.reading(actor, key);
    const ask = accepted(checkTodayDelegation(body));
    await this.governance.authorizeRead(actor, "today.delegate", key);
    const { orbitId } = actor.command;
    const asked = await this.askedFor(actor, key, itemId, ask);
    return this.db.snapshot(async () => {
      const item = await this.open(orbitId, itemId);
      return this.shown(orbitId, item, await this.terms.of(orbitId, { item, ask, ...asked, now: this.now() }, false));
    });
  }

  // Gives it, on the terms the person was shown.
  async delegate(actor: Actor, key: string, body: unknown, idempotencyKey: unknown): Promise<StoredAnswer> {
    const itemId = await this.reading(actor, key);
    const { basis, ...ask } = accepted(checkDelegateTodayItem(body));
    const { orbitId } = actor.command;
    const once = this.once(actor, "today.delegate", idempotencyKey, { key, ...ask, basis });
    const before = await this.db.tx(() => once.answered());
    if (before !== null) return before;
    const asked = await this.askedFor(actor, key, itemId, ask);
    return this.command(actor, "today.delegate", key, once, async (now) => {
      const item = await this.open(orbitId, itemId);
      await this.authorize(actor, key, item, "delegation");
      const terms = await this.terms.of(orbitId, { item, ask, ...asked, now }, true);
      const changed = changedParts(basis, terms.shown.basis);
      if (changed.length > 0) throw conflictWith("preview_changed", "Something this stands on changed since you were shown it: look at it as it is now.", { changed, preview: await this.shown(orbitId, item, terms) } satisfies TodayPreviewChanged);
      if (terms.follows !== null) await this.links.end(orbitId, terms.follows, FOLLOWED, iso(now));
      const linkId = randomUUID();
      const answer = await this.make(actor, terms, `today:${linkId}`);
      const mission = answer.body as MissionAccepted;
      await this.linked(actor, linkId, item, { purpose: "delegation", missionId: mission.missionId, requirementId: null, digest: requestDigest(basis) }, now);
      await this.governance.recorded(actor, "today.delegate", "today_item", itemId, item.record.found.round.number, saidOf(terms));
      return { status: answer.status, body: { linkId, mission } satisfies TodayDelegated };
    });
  }

  // Drafts a software requirement from it, in the person's words, by the Factory's own command: accepting it, looking at its
  // transfer and transferring it stay what they are there. Drafting makes no order, no mission and no run.
  async requirement(actor: Actor, key: string, body: unknown, idempotencyKey: unknown): Promise<StoredAnswer> {
    const itemId = await this.reading(actor, key);
    const { orbitId } = actor.command;
    const once = this.once(actor, "today.requirement", idempotencyKey, { key, body });
    return this.command(actor, "today.requirement", key, once, async (now) => {
      const item = await this.open(orbitId, itemId);
      await this.authorize(actor, key, item, "requirement");
      const before = (await this.links.standing(orbitId, itemId)).find((l) => l.purpose === "requirement" && l.round === item.record.found.round.number);
      if (before !== undefined && goesOn({ ...before, followed: false })) throw conflictWith("already_drafted", "A software requirement was drafted from it already: go on with that one.", { requirementId: before.requirement?.id });
      if (before !== undefined) await this.links.end(orbitId, before.id, FOLLOWED, iso(now));
      const requirement = await this.factory.draftRequirement(actor, body);
      const linkId = randomUUID();
      await this.linked(actor, linkId, item, { purpose: "requirement", missionId: null, requirementId: requirement.id, digest: null }, now);
      await this.governance.recorded(actor, "today.requirement", "today_item", itemId, item.record.found.round.number, `a software requirement was drafted from it: ${requirement.id}`);
      return { status: 201, body: { linkId, requirement } satisfies TodayRequirementDrafted };
    });
  }

  // ---- what both steps do --------------------------------------------------------------------------------------------------

  // The item a key names, for whoever may read their list. What is Orbit's own is decided where it is decided.
  private async reading(actor: Actor, key: string): Promise<string> {
    assertPerson(actor, GIVES);
    await this.governance.authorizeRead(actor, "today.read", "today:items");
    const itemId = itemIdOf(key);
    if (itemId === null) throw missing("The item");
    return itemId;
  }

  // As it may be shown now, while it is the person's: what is over is not given away any more.
  private async open(orbitId: string, itemId: string): Promise<ShownItem> {
    const item = await this.board.shown(orbitId, itemId, this.now());
    if (item === null) throw missing("The item");
    if (item.record.found.round.ended !== null) throw conflictWith("item_over", "It is not yours any more where it is kept: there is nothing left of it to give.");
    return item;
  }

  // Everything that is asked of somebody else, before anything is held: the item as its provider has it now, the messages
  // chosen of a conversation, and whether a copy of its repository can be made at all.
  private async askedFor(actor: Actor, key: string, itemId: string, ask: TodayDelegationAsk): Promise<Asked> {
    const { orbitId, actor: by, correlationId } = actor.command;
    const item = await this.open(orbitId, itemId);
    const said = await this.conversations.chosen(orbitId, key, ask.messages);
    if (item.record.found.talk === null) await this.look.again(orbitId, item.record.found, { by, correlationId });
    return { said, reachable: ask.copy && (await this.isReachable(item)) };
  }

  // A copy is made with Orbit Web's own sign-in at the provider, never with the person's.
  private async isReachable(item: ShownItem): Promise<boolean> {
    const place = placeOfItem(item);
    if (place?.name === undefined) return false;
    return (await this.repositories.find(place.connector, { owner: place.owner, project: place.project, name: place.name }).catch(() => null)) !== null;
  }

  // The preview whole: with what speaks for the department it goes to.
  private async shown(orbitId: string, item: ShownItem, { shown }: Terms): Promise<TodayDelegationPreview> {
    const { kind, department } = shown.receiver;
    const fit = kind !== "department" ? null : ((await this.receivers.departments(orbitId, item)).find((d) => d.id === department?.id)?.fit ?? null);
    return { ...shown, fit };
  }

  private make(actor: Actor, { template, mission, input }: Terms, key: string): Promise<StoredAnswer> {
    if (template !== null) return this.templates.createMission(actor, template, input, key, BY_A_PERSON);
    // The copy it brings along was asked about before anything was held (askedFor): the terms name none that cannot be made.
    return this.missions.create(actor, mission, key, BY_A_PERSON, Object.keys(input).length === 0 ? null : { template: null, input }, null, NOTHING_AGAINST);
  }

  private authorize(actor: Actor, key: string, item: ShownItem, purpose: "delegation" | "requirement"): Promise<unknown> {
    const { id, round } = item.record.found;
    return this.governance.authorize(actor, "today.delegate", key, { item: id, round: String(round.number), purpose });
  }

  // Ties what was made to the item as it is now. The person has it in hand: what they were reminded of about it is read.
  private async linked(actor: Actor, id: string, item: ShownItem, made: Pick<NewLink, "purpose" | "missionId" | "requirementId" | "digest">, now: number): Promise<void> {
    const { orbitId, actor: by } = actor.command;
    const { found, revision } = item.record;
    const known = { knownSeq: await this.links.lastSeq(orbitId, found.id), knownMessageAt: found.talk?.lastAt ?? null };
    await this.links.insert(orbitId, { ...made, ...known, id, itemId: found.id, round: found.round.number, orderId: null, itemRevision: revision }, by, iso(now));
    await this.reminders.readOf(orbitId, `item:${found.id}`, iso(now));
  }

  // A command under a key of its own, with everything it stands on held: the account's rules, then what is known of its items.
  private command(actor: Actor, name: string, key: string, once: Once, work: (now: number) => Promise<StoredAnswer>): Promise<StoredAnswer> {
    const { orbitId } = actor.command;
    return this.governance.command(actor, name, key, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorizeRead(actor, "today.read", "today:items");
      const before = await once.answered();
      if (before !== null) return before;
      await this.items.hold(orbitId);
      const answer = await work(this.now());
      await this.outbox.touched(orbitId, ["today"]);
      await once.keep(answer);
      return answer;
    });
  }

  private once(actor: Actor, operation: string, key: unknown, request: unknown): Once {
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", "Send an Idempotency-Key header (8-128 letters, digits, dots, dashes, colons or underscores) with it.");
    const scope: IdempotencyScope = { orbitId: actor.command.orbitId, actor: actor.command.actor, operation, key };
    return { answered: () => this.idempotency.begin(scope, request), keep: (answer) => this.idempotency.complete(scope, request, answer) };
  }
}

// One request, whose first answer is its answer.
interface Once {
  answered(): Promise<StoredAnswer | null>;
  keep(answer: StoredAnswer): Promise<void>;
}

// What the account's record says of it: to whom, and which fields of the item went along -- never what stood in them.
function saidOf({ shown: { receiver, shared, access } }: Terms): string {
  const gave = shared.length === 0 ? "nothing of the item" : shared.map((f) => f.name).join(", ");
  return `to ${receiver.employee.name}; gave ${gave}${access.copies.length > 0 ? "; with a copy of its repository" : ""}`.slice(0, 300);
}
