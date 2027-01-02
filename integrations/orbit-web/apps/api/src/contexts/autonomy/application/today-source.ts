// ITS OWNER'S ORBIT TODAY, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). What is on it is its owner's alone, so it is
// read only where they let this one employee read it, and of it only what is in the repositories the responsibility names and
// its employee may read anyway: nobody learns here of a place that is not theirs, and nothing of a conversation. Orbit Today
// asks the providers; here only what it wrote down is read, and where it has not read a place as it should, that is said.
//
// It is its owner's own work, so what they put off there is put off for their employee as well: nothing is begun on it before
// then. (A responsibility that hears of the same thing from a source of the company's governs it by its own authority.)
import { Inject, Injectable } from "@nestjs/common";
import type { ResponsibilitySource, StandingCondition } from "@orbit-web/contracts";
import { TodayBoardService } from "../../today/application/board.service.js";
import { itemKey } from "../../today/domain/entry.js";
import { putOffUntil } from "../../today/domain/plan.js";
import { TodayBoardReader, type ItemRecord } from "../../today/infrastructure/board.reader.js";
import { TodayPlanRepository } from "../../today/infrastructure/plans.repository.js";
import type { Now } from "../domain/evaluation.js";
import type { ToDo } from "../domain/gathering.js";
import type { Found, Occurrence } from "../domain/occurrence.js";
import { asOnToday, everyRoundOnToday, happenedOnToday, momentsOnToday, onToday, standsOnToday, subjectOf, thereOnToday, type OnToday } from "../domain/today-findings.js";
import { kindOfSubject, kindsFor, readingOf, type Reading } from "../domain/today-reading.js";
import type { Thing } from "../domain/provider-findings.js";
import { reasonOf } from "../domain/reasons.js";
import { MomentsRepository } from "../infrastructure/moments.repository.js";
import { TodayToldReader } from "../infrastructure/today-told.reader.js";
import { Places } from "./places.js";
import { readTo, type Between, type Read, type Watch, type WorkSource } from "./work-sources.js";

type OfToday = Extract<ResponsibilitySource, { kind: "today" }>;

// What one look takes at most, and how much of what was written down of one thing is looked through.
const EVENTS = 100;
const OF_ONE = 50;
const iso = (ms: number): string => new Date(ms).toISOString();
const NOT_THERE: Reading = { of: [], any: false, behind: null, unwatched: true };

const conditionOf = (w: Watch): StandingCondition | null => (w.r.document.trigger.kind === "condition" ? w.r.document.trigger.condition : null);
const notItsToRead = (w: Watch): string => `${w.e.name} may not read your Orbit Today.`;

interface There extends Reading {
  // What of it its employee may not know, in words (null: all of it may be known) -- and whether that is everything.
  lost: string | null;
  barred: boolean;
}

@Injectable()
export class TodaySource implements WorkSource<OfToday> {
  readonly kind = "today";
  readonly stays = true;

  constructor(
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayPlanRepository) private readonly plans: TodayPlanRepository,
    @Inject(TodayToldReader) private readonly written: TodayToldReader,
    @Inject(MomentsRepository) private readonly moments: MomentsRepository,
    @Inject(Places) private readonly places: Places,
  ) {}

  // (What it waits for that Orbit Today never tells of is its other sources' to tell.)
  async happened(w: Watch, s: OfToday, b: Between): Promise<Read<Found>> {
    const kinds = kindsFor(w.r.document);
    if (kinds.length === 0) return { found: [], until: b.until, cut: false };
    const there = await this.there(w, s.repositories, kinds);
    if (!there.any) return { failing: wordsOf(there) };
    const lately = await this.written.lately(w.orbitId, there.of.map((x) => x.id), b.from, b.until, EVENTS);
    const known = await this.known(w, there, [...new Set(lately.map((x) => x.itemId))], b.since, w.replay !== true);
    const found = w.replay === true ? everyRoundOnToday : happenedOnToday;
    return { found: known.flatMap(({ i, thing }) => found(thing, i, w.r.document, b.since, w.works.timezone) ?? []), ...readTo(lately.map((x) => x.at), EVENTS, b), missing: missingOf(there) };
  }

  async standing(w: Watch, s: OfToday, b: Between): Promise<Read<Found>> {
    const c = conditionOf(w);
    const kinds = kindsFor(w.r.document);
    if (c === null || kinds.length === 0) return { found: [], until: b.until, cut: false };
    const there = await this.there(w, s.repositories, kinds);
    if (!there.any) return { failing: wordsOf(there) };
    const known = await this.known(w, there, null, iso(w.now), w.replay !== true);
    return { found: known.flatMap(({ i, thing }) => standsOnToday(thing, i, c, w.works, w.now) ?? []), until: b.until, cut: false, missing: missingOf(there) };
  }

  // (Where a part of it is not read as it should be, what there is to do about is not all there is.)
  async gathered(w: Watch, s: OfToday, b: Between): Promise<Read<ToDo>> {
    const kinds = kindsFor(w.r.document);
    if (kinds.length === 0) return { found: [], until: b.until, cut: false };
    const there = await this.there(w, s.repositories, kinds);
    const words = missingOf(there);
    if (!there.any || words !== null) return { failing: words ?? wordsOf(there) };
    const known = await this.known(w, there, null, b.from, false);
    const off = await this.putOff(w, known);
    return { found: known.flatMap(({ i, thing }) => (off.has(i.id) ? [] : [thereOnToday(thing, i, b.from, w.works.timezone)])), until: b.until, cut: false };
  }

  async now(w: Watch, s: OfToday, o: Occurrence): Promise<Now> {
    const there = await this.there(w, o.repositories.filter((id) => s.repositories.includes(id)), [kindOfSubject(o.subject)]);
    if (there.barred) return { barred: there.lost ?? "It is about no repository its responsibility watches now." };
    if (there.unwatched) return { so: false, why: "Your Orbit Today does not watch it any more." };
    if (!there.any) return { failing: wordsOf(there) };
    const [is] = await this.known(w, there, o.entry === null ? [] : [o.entry], iso(w.now), false);
    if (is === undefined) return { so: false };
    if (is.unsure) return { failing: "Its provider does not say how it stands now." };
    const found = asOnToday(is.thing, is.i, o, conditionOf(w), w.works, w.now);
    if (found === null) return { so: false };
    const off = (await this.putOff(w, [is])).get(is.i.id);
    return { so: true, is: found, later: off === undefined ? null : { reason: reasonOf(off.waits ? "waiting_on" : "snoozed"), until: off.until } };
  }

  // (Of several places, what is said of them is as old as the one that was not read for the longest.)
  async heardAt(w: Watch, s: OfToday): Promise<string | null> {
    const ids = new Set((await this.there(w, s.repositories, kindsFor(w.r.document))).of.map((x) => x.id));
    const read = (await this.board.watching(w.orbitId)).filter((x) => ids.has(x.view.id)).map((x) => x.view.lastSuccessAt);
    return read.length === 0 || read.includes(null) ? null : (read as string[]).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  }

  // Which of these its owner put off on their list, and until when.
  private async putOff(w: Watch, of: readonly { i: OnToday; round: number }[]): Promise<Map<string, { until: string | null; waits: boolean }>> {
    const plans = await this.plans.all(w.orbitId, of.map(({ i }) => itemKey(i.id)));
    return new Map(of.flatMap(({ i, round }) => {
      const off = putOffUntil(plans.get(itemKey(i.id)), round, w.now);
      return off === null ? [] : [[i.id, off] as const];
    }));
  }

  // What of Today is its to read: the sources that read what it watches there, and how they stand.
  private async there(w: Watch, ids: readonly string[], kinds: Parameters<typeof readingOf>[1]): Promise<There> {
    if (!w.readsToday) return { ...NOT_THERE, lost: notItsToRead(w), barred: true };
    const { watched, lost } = await this.places.of(w.orbitId, w.e, ids);
    return watched.length === 0 ? { ...NOT_THERE, lost, barred: true } : { ...readingOf(watched, kinds, await this.board.watching(w.orbitId)), lost, barred: false };
  }

  // These of its owner's things (null: all there are), as far as they are its owner's now: each with everything there is to
  // know of it. (`tells`: what happened to them is kept by the name it gets now.)
  private async known(w: Watch, there: There, only: readonly string[] | null, since: string, tells: boolean): Promise<{ i: OnToday; thing: Thing; round: number; unsure: boolean }[]> {
    const records = (await this.kept.items(w.orbitId, there.of.map((x) => x.id), iso(w.now), only)).filter((r) => r.found.round.ended === null && r.found.kind !== "conversation");
    const ids = records.map((r) => r.found.id);
    const [whose, told, again] = [await this.written.whose(w.orbitId, ids), await this.written.told(w.orbitId, ids, since, OF_ONE), await this.written.again(w.orbitId, ids)];
    const { trigger } = w.r.document;
    const states = trigger.kind === "event" && trigger.events.includes("azure.work_item_changed");
    const all = records.flatMap((r) => {
      const at = there.of.filter((x) => r.found.sources.includes(x.id));
      const [first] = at;
      const of = whose.get(r.found.id);
      if (first === undefined || of === undefined) return [];
      const i = asThing(r, first.place, of);
      return [{ i, at: [...new Set(at.flatMap((x) => x.at))], round: r.found.round.number, unsure: r.found.unsure, told: told.filter((x) => x.itemId === i.id), again: again.filter((x) => x.itemId === i.id) }];
    });
    const moments = await this.moments.named(w.orbitId, all.map((x) => subjectOf(x.i)), all.flatMap((x) => momentsOnToday(x.i, x.told, x.again, states)), tells);
    return all.map(({ i, at, round, unsure, told: said }) => ({ i, round, unsure, thing: onToday(i, said, since, moments.filter((m) => m.subject === subjectOf(i)), at) }));
  }
}

const asThing = (r: ItemRecord, place: OnToday["place"], { owner, movedAt }: { owner: string; movedAt: string }): OnToday => {
  const { found: f } = r;
  return {
    id: f.id, provider: f.provider as OnToday["provider"], objectKey: r.objectKey, place, kind: f.kind as OnToday["kind"], label: f.label, title: f.title, url: f.url, itemType: f.itemType, state: f.providerState, author: f.author, assignee: f.assignee,
    owner, dueAt: f.dueAt, base: r.baseRef, commit: r.headSha, draft: f.draft, fork: r.fork, createdAt: r.createdAt, open: f.round.ended === null, round: { startedAt: f.round.startedAt, basis: f.round.basis }, movedAt,
  };
};

const missingOf = (t: There): string | null => [t.lost, t.behind].filter((x) => x !== null).join(" ").slice(0, 300) || null;
const wordsOf = (t: There): string => missingOf(t) ?? "It names no repository to watch there.";
