// WHAT GITHUB AND AZURE DEVOPS SAY OF THEIR THINGS, AS SOMETHING A RESPONSIBILITY WATCHES (0.9.1, ADR 0069). Only of the
// repositories it names, and of those only what its employee may read now: everything else the same source heard is nobody's
// here. What is found is worked out from everything that is kept of one thing (domain/provider-findings.ts), so what came
// late, twice or in another order makes no difference.
import { Inject, Injectable } from "@nestjs/common";
import type { StandingCondition } from "@orbit-web/contracts";
import { IncomingEventRepository } from "../../automation/infrastructure/events.repository.js";
import type { Now } from "../domain/evaluation.js";
import type { ToDo } from "../domain/gathering.js";
import { nameOf } from "../domain/listens.js";
import type { Found, Occurrence } from "../domain/occurrence.js";
import { areasOf, repositoriesAt, type Repository } from "../domain/places.js";
import { asItIs, everyRound, happenedTo, lately, momentsOf, standsSo, type Thing } from "../domain/provider-findings.js";
import { MomentsRepository } from "../infrastructure/moments.repository.js";
import { deaf, EVENTS, nothingBecomesSo, SINCE_THE_LAST, type EventReader, type OfAutomation, type SourceNamed } from "./event-sources.js";
import { Places } from "./places.js";
import { readTo, type Between, type Read, type Watch } from "./work-sources.js";

// How much of what was said of one thing is looked through, the newest first: where a few are looked at, and where many are.
const OF_ONE = 50;
const OF_MANY = 10;
// How many things what has become so is looked for among.
const THINGS = 300;
const HOUR = 3_600_000;
const NO_PLACE = "Something it was sent says nowhere which repository it is about, and was passed over (an Azure DevOps build says so from resource version 2.0 on).";

type OfThings = Extract<StandingCondition, { kind: "unresolved" | "failing_repeatedly" }>;
const conditionOf = (w: Watch): StandingCondition | null => (w.r.document.trigger.kind === "condition" ? w.r.document.trigger.condition : null);
const isOfThings = (c: StandingCondition | null): c is OfThings => c?.kind === "unresolved" || c?.kind === "failing_repeatedly";

@Injectable()
export class ProviderEvents implements EventReader {
  readonly kinds = ["github", "azure_devops"] as const;

  constructor(
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(MomentsRepository) private readonly moments: MomentsRepository,
    @Inject(Places) private readonly places: Places,
  ) {}

  async happened(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<Found>> {
    const { watched, lost } = await this.places.of(w.orbitId, w.e, s.repositories);
    if (watched.length === 0) return { failing: lost ?? "It names no repository to watch there." };
    const told = await this.events.things(w.orbitId, source.id, areasOf(watched), b.from, b.until, EVENTS);
    const { things, unplaced } = await this.known(w, source, watched, told.map((x) => x.thing), OF_ONE, w.replay !== true);
    const found = w.replay === true ? everyRound : happenedTo;
    return { found: things.flatMap((t) => found(t, nameOf(s), w.r.document, b.since) ?? []), ...readTo(told.map((x) => x.receivedAt), EVENTS, b), missing: lost ?? (unplaced ? NO_PLACE : null) };
  }

  async standing(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<Found>> {
    const c = conditionOf(w);
    if (!isOfThings(c)) return nothingBecomesSo(b);
    const { watched, lost } = await this.places.of(w.orbitId, w.e, s.repositories);
    if (watched.length === 0) return { failing: lost ?? "It names no repository to watch there." };
    const areas = areasOf(watched);
    const failing = c.kind === "unresolved" ? [] : await this.events.failing(w.orbitId, source.id, areas, new Date(w.now - c.hours * HOUR).toISOString(), c.times, THINGS);
    const names = c.kind === "unresolved" ? await this.events.openItems(w.orbitId, source.id, areas, THINGS) : failing.map((f) => f.thing);
    const { things, unplaced } = await this.known(w, source, watched, names, OF_MANY, w.replay !== true);
    return { found: things.flatMap((t) => standsSo(t, nameOf(s), c, failing.find((f) => f.thing === t.history[0]?.news.thing) ?? null, w.now) ?? []), until: b.until, cut: false, missing: lost ?? (unplaced ? NO_PLACE : null) };
  }

  // (Where one of its repositories may not be read, what there is to do about is not all there is.)
  async gathered(w: Watch, source: SourceNamed, s: OfAutomation, b: Between): Promise<Read<ToDo>> {
    const { watched, lost } = await this.places.of(w.orbitId, w.e, s.repositories);
    if (watched.length === 0 || lost !== null) return { failing: lost ?? "It names no repository to watch there." };
    const told = await this.events.things(w.orbitId, source.id, areasOf(watched), b.from, b.until, SINCE_THE_LAST);
    const { things, unplaced } = await this.known(w, source, watched, told.map((x) => x.thing), OF_MANY, false);
    return { found: things.map((t) => lately(t, nameOf(s), b.from)), ...readTo(told.map((x) => x.receivedAt), SINCE_THE_LAST, b), missing: unplaced ? NO_PLACE : null };
  }

  // (While its source takes nothing, nobody here would know that it was closed since.)
  async now(w: Watch, source: SourceNamed, s: OfAutomation, o: Occurrence): Promise<Now> {
    const words = deaf(source);
    if (words !== null) return { failing: words };
    const { watched, lost } = await this.places.of(w.orbitId, w.e, o.repositories.filter((id) => s.repositories.includes(id)));
    if (watched.length === 0) return { barred: lost ?? "It is about no repository its responsibility watches now." };
    const { things, elsewhere } = await this.known(w, source, watched, [o.subject], OF_ONE, false);
    const [t] = things;
    // (What was said of it is kept for a while only: that nothing is there any more says nothing.)
    if (t === undefined) return { so: !elsewhere };
    const is = asItIs(t, o.source, o, conditionOf(w), w.now);
    return is === null ? { so: false } : { so: true, is };
  }

  // Everything that is kept of these, each once, of those that are about what is watched -- and whether any of them is about
  // something else, or says nowhere where it is. (`tells`: what happened to them is kept by the name it gets now.)
  private async known(w: Watch, source: SourceNamed, watched: readonly Repository[], names: readonly string[], each: number, tells: boolean): Promise<{ things: Thing[]; elsewhere: boolean; unplaced: boolean }> {
    const asked = [...new Set(names)];
    const histories = [...(await this.events.histories(w.orbitId, source.id, asked, each)).values()].filter((h) => h.length > 0);
    const placed = histories.map((history) => ({ history, at: repositoriesAt(watched, (history[0] as Thing["history"][number]).news) }));
    const here = placed.flatMap(({ history, at }) => (at === null || at.length === 0 ? [] : [{ history, at }]));
    const reopened = await this.events.reopenings(w.orbitId, source.id, here.map((t) => subjectOf(t)));
    const { trigger } = w.r.document;
    const states = trigger.kind === "event" && trigger.events.includes("azure.work_item_changed");
    const moments = await this.moments.named(w.orbitId, here.map((t) => subjectOf(t)), here.flatMap((t) => momentsOf(t.history, reopened.get(subjectOf(t)) ?? [], states)), tells);
    return { things: here.map((t) => ({ ...t, moments: moments.filter((m) => m.subject === subjectOf(t)) })), elsewhere: placed.some((p) => p.at?.length === 0), unplaced: placed.some((p) => p.at === null) };
  }
}

const subjectOf = (t: Pick<Thing, "history">): string => (t.history[0] as Thing["history"][number]).news.thing;
