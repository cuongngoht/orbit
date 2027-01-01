// WHAT WAS MADE OF AN ITEM, LOOKED AFTER (Orbit Today, F5): tied to a mission that is there already, gone on with after the
// item changed, let go of; and the other way round, which items a mission came from.
//
// A link says where something came from. It decides nothing about it: the mission is Work's, the requirement and its order the
// Factory's, the item its provider's, and each goes on or ends by itself. So a link can be let go of only where the person
// tied two things together themselves; what was made FROM an item stays made from it.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { checkConfirmTodayLink, checkLinkTodayItem, isWorkforceId, type TemplateInput, type TodayLinkChanged, type TodayMissionSource, type TodayMissionSources, type TodaySharedField, type TodayTalk } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted, badRequest } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionInputRepository } from "../../work/infrastructure/mission-inputs.js";
import { MissionRepository } from "../../work/infrastructure/repositories.js";
import { sawAll } from "../domain/conversation.js";
import { givenAs } from "../domain/delegation.js";
import { itemIdOf, itemKey, ofItem } from "../domain/entry.js";
import { TodayItemRepository } from "../infrastructure/items.repository.js";
import { TodayLinkReader } from "../infrastructure/links.reader.js";
import { TodayLinkRepository, type KeptLink } from "../infrastructure/links.repository.js";
import { TodayBoardService } from "./board.service.js";

const LINK = "The link";
const LET_GO = "let go of by its person";
const iso = (at: number): string => new Date(at).toISOString();

// How far the person was shown it: the last change of an item; of a conversation, when the last message was written -- and
// they were shown all of it, as when they are done with it.
function lastChange(upTo: number | string): number {
  if (typeof upTo !== "number") throw badRequest("upTo must be the last change of the item that was shown");
  return upTo;
}
function lastMessage({ lastAt }: TodayTalk, upTo: number | string): string | null {
  if (typeof upTo !== "string") throw badRequest("upTo must be when the last message that was shown was written");
  if (!sawAll(lastAt, upTo)) throw conflictWith("more_was_written", "Somebody wrote there since you were shown it: look at it first.", { lastAt });
  return lastAt;
}

@Injectable()
export class TodayLinksService implements OnModuleInit {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayItemRepository) private readonly items: TodayItemRepository,
    @Inject(TodayLinkRepository) private readonly links: TodayLinkRepository,
    @Inject(TodayLinkReader) private readonly reader: TodayLinkReader,
    @Inject(MissionRepository) private readonly missions: MissionRepository,
    @Inject(MissionInputRepository) private readonly inputs: MissionInputRepository,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({ id: "today.requirement-links", types: ["FactoryOrderAuthorized"], handle: (e) => this.ordered(e.accountId, { requirementId: e.payload.requirementId, orderId: e.aggregateId, missionId: e.payload.missionId }) });
  }

  // Ties it to a mission that is there already. Nothing of the item goes to it: it only says that both are about one thing.
  async link(actor: Actor, key: string, body: unknown): Promise<TodayLinkChanged> {
    assertPerson(actor, "ties a mission to what waits for them");
    const { missionId } = accepted(checkLinkTodayItem(body));
    return this.command(actor, "today.link", key, async (orbitId, now) => {
      const itemId = itemIdOf(key);
      const item = itemId === null ? null : await this.board.shown(orbitId, itemId, now);
      if (itemId === null || item === null) throw missing("The item");
      const { round } = item.record.found;
      await this.governance.authorize(actor, "today.delegate", key, { item: itemId, round: String(round.number), purpose: "mission" });
      const mission = await this.missions.get(orbitId, missionId);
      if (mission === null) throw missing("The mission");
      const there = (await this.links.standing(orbitId, itemId)).find((l) => l.mission?.id === missionId);
      if (there !== undefined) return { linkId: there.id, version: there.version };
      if (mission.data.state === "cancelled" || mission.data.state === "failed") throw unprocessable("mission_ended", "That mission ended without a result: nothing of it is about this any more.");
      const linkId = randomUUID();
      const known = { knownSeq: await this.links.lastSeq(orbitId, itemId), knownMessageAt: item.record.found.talk?.lastAt ?? null };
      await this.links.insert(orbitId, { ...known, id: linkId, itemId, round: round.number, purpose: "mission", missionId, requirementId: null, orderId: null, itemRevision: item.record.revision, digest: null }, actor.command.actor, iso(now));
      await this.governance.recorded(actor, "today.link", "today_link", linkId, 1, `tied to mission ${missionId}`);
      return { linkId, version: 1 };
    });
  }

  // The work goes on as it is, whatever became of the item as far as the person was shown it.
  async confirm(actor: Actor, id: string, body: unknown, expected: number): Promise<TodayLinkChanged> {
    assertPerson(actor, "says that work goes on as it is");
    const { upTo } = accepted(checkConfirmTodayLink(body));
    return this.command(actor, "today.link.confirm", id, async (orbitId, now) => {
      const { link, talk } = await this.theirs(actor, id, expected, now);
      const lastSeq = await this.links.lastSeq(orbitId, link.itemId);
      await this.links.known(orbitId, link.id, talk === null ? { knownSeq: Math.min(lastChange(upTo), lastSeq), knownMessageAt: null } : { knownSeq: lastSeq, knownMessageAt: lastMessage(talk, upTo) });
      await this.governance.recorded(actor, "today.link.confirm", "today_link", link.id, link.version + 1, "goes on as it is");
      return { linkId: link.id, version: link.version + 1 };
    });
  }

  async end(actor: Actor, id: string, expected: number): Promise<TodayLinkChanged> {
    assertPerson(actor, "lets go of a link");
    return this.command(actor, "today.link.end", id, async (orbitId, now) => {
      const { link } = await this.theirs(actor, id, expected, now);
      if (link.purpose === "delegation" || link.orderId !== null) throw unprocessable("link_stays", "It was made from this, and that does not change. If it is not to go on, cancel the mission.");
      await this.links.end(orbitId, link.id, LET_GO, iso(now));
      await this.governance.recorded(actor, "today.link.end", "today_link", link.id, link.version + 1, "let go of");
      return { linkId: link.id, version: link.version + 1 };
    });
  }

  // Which items a mission was given or tied to, as far as its person may see them now, and what of them went with it: that
  // too only while they may.
  async ofMission(actor: Actor, missionId: string): Promise<TodayMissionSources> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:items");
    const { orbitId } = actor.command;
    return this.db.snapshot(async () => {
      if (!isWorkforceId(missionId) || (await this.missions.get(orbitId, missionId)) === null) throw missing("The mission");
      const now = this.clock.now().getTime();
      const links = await this.reader.ofMission(orbitId, missionId);
      const seen = await this.board.showing(orbitId, links.map((l) => l.itemId), now);
      const items = links.flatMap((l): TodayMissionSource[] => {
        const found = seen.get(l.itemId);
        if (found === undefined) return [];
        const { key, origin, label, title, place, done } = ofItem(found, "UTC").view;
        return [{ key, origin, label, title, place, purpose: l.purpose, linkedAt: l.linkedAt, over: done !== null }];
      });
      const given = links.some((l) => l.purpose === "delegation" && seen.has(l.itemId));
      return { missionId, items, hidden: links.length - items.length, shared: given ? await this.sharedWith(orbitId, missionId) : null, asOf: iso(now) };
    });
  }

  private async sharedWith(orbitId: string, missionId: string): Promise<TodaySharedField[] | null> {
    const kept = await this.inputs.of(orbitId, missionId);
    // (What a person gives from what waits for them is one value a name, as a template's input is.)
    return kept === null ? null : givenAs(kept.input as TemplateInput);
  }

  // A link that stands, of an item its person may see now, as they last read it; and what waits in it, of a conversation.
  private async theirs(actor: Actor, id: string, expected: number, now: number): Promise<{ link: KeptLink; talk: TodayTalk | null }> {
    const { orbitId } = actor.command;
    const link = isWorkforceId(id) ? await this.links.get(orbitId, id) : null;
    const item = link?.active === true ? await this.board.showable(orbitId, link.itemId, now) : null;
    if (link === null || item === null) throw missing(LINK);
    await this.governance.authorize(actor, "today.delegate", itemKey(link.itemId), { item: link.itemId, round: String(link.round), purpose: link.purpose });
    if (link.version !== expected) throw stale("This changed somewhere else since you read it: reload and try again.", { version: link.version });
    return { link, talk: item.talk };
  }

  private command<T>(actor: Actor, name: string, subject: string, work: (orbitId: string, now: number) => Promise<T>): Promise<T> {
    const { orbitId } = actor.command;
    return this.governance.command(actor, name, subject, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorizeRead(actor, "today.read", "today:items");
      await this.items.hold(orbitId);
      const done = await work(orbitId, this.clock.now().getTime());
      await this.outbox.touched(orbitId, ["today"]);
      return done;
    });
  }

  // A requirement that was drafted from an item was transferred: the order and the mission it became are what was made of the
  // item too. One of a later revision takes the place of the one before.
  private async ordered(orbitId: string, { requirementId, orderId, missionId }: { requirementId: unknown; orderId: string; missionId: unknown }): Promise<void> {
    if (typeof requirementId !== "string" || typeof missionId !== "string") return;
    await this.items.hold(orbitId);
    const links = (await this.links.ofRequirement(orbitId, requirementId)).filter((l) => l.orderId !== orderId);
    if (links.length === 0) return;
    const at = iso(this.clock.now().getTime());
    for (const l of links) await this.links.ordered(orbitId, l, { orderId, missionId }, at);
    await this.outbox.touched(orbitId, ["today"]);
  }
}
