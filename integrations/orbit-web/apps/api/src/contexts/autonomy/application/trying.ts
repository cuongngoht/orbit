// ONE DOCUMENT, TRIED OUT (0.9.1, ADR 0069): everything a responsibility that says this would have found -- or finds now, or
// would be given to do -- and what would come of each, asked of the very code that finds and judges (watching.ts, judging.ts)
// and of the same last questions an employee's turn asks (domain/evaluation.ts). What is different is said where it is: it is
// taken to be switched on with its owner's yes, and its employee to be at work.
//
// Whoever calls reads in a transaction that can write nothing (simulation.service.ts), and nobody outside is asked: what a
// provider would say of a copy of its repository, and why a check failed, is only known when work begins.
import { Inject, Injectable } from "@nestjs/common";
import { isSettledOccurrence, SIMULATION_LIMITS, type WorkStep, type ResponsibilityDocument, type ResponsibilityTrigger, type SimulatedPiece, type SimulatedSource, type SimulatedThing, type SimulationExample } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import type { DomainError } from "../../shared/domain.js";
import { anythingToDo, firstLook, isItsBusiness, lastWord } from "../domain/evaluation.js";
import { byTheClock, nameOf, type WrittenAt } from "../domain/listens.js";
import { BY_HAND, type Found, type Gathering, type Occurrence } from "../domain/occurrence.js";
import { inOrder, placed } from "../domain/precedence.js";
import { heeded, isAsked } from "../domain/reading.js";
import { reasonOf } from "../domain/reasons.js";
import type { Responsibility } from "../domain/responsibility.js";
import { asFound, beginsAs, comesTo, deniedAs, givenAs, inItsTime, keyOf, madeUp, mismatchOf, once, pieceOf, said, settledAs, type Came } from "../domain/simulation.js";
import { timeFound } from "../domain/time-findings.js";
import { nextDues } from "../domain/times.js";
import { workedOn } from "../domain/work.js";
import type { WorkingTime } from "../domain/working-time.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ReadingsRepository } from "../infrastructure/readings.repository.js";
import type { SourceRead } from "../infrastructure/source-reads.repository.js";
import { digestOf, readingKeyOf } from "./digest.js";
import type { PolicySays } from "./employee-policy.js";
import { ExistingWork } from "./existing-work.js";
import { Judging } from "./judging.js";
import { Places } from "./places.js";
import type { Stand } from "./standings.js";
import { Watching, type SourceSaid } from "./watching.js";
import type { Watch } from "./work-sources.js";
import { WorkStarts } from "./work-starts.js";

const L = SIMULATION_LIMITS;
const DAY_MS = 86_400_000;
// How much of a source one look reads (watching.ts asks its sources for no more).
const A_LOOK = 100;
const iso = (ms: number): string => new Date(ms).toISOString();

export interface RepositoryNamed {
  id: string;
  fullName: string;
  project: string | null;
}
// For whom, and as of when: the same for every document that is tried.
export interface World {
  orbitId: string;
  e: EmployeeOfProfile;
  // Its employee as they are taken to be set, and at work.
  s: Stand;
  now: number;
  // (null: as far back as it would look by itself.)
  days: number | null;
  // What this is about, as it is kept (null: it is not yet), and how many pieces of work it has begun.
  kept: Responsibility | null;
  started: number;
  // Where it is with each of its sources, if it is watching them now.
  places: readonly SourceRead[];
  // What the account's policy says of beginning any of it.
  begins: PolicySays;
  examples: readonly (SimulationExample & { repository: RepositoryNamed | null })[];
}

export interface Tried {
  basis: "told" | "so" | "given";
  days: number | null;
  things: SimulatedThing[];
  // What is its business as well, and was asked nothing further.
  unasked: Found[];
  piece: SimulatedPiece | null;
  // (What they are called is whoever's who asks.)
  sources: Omit<SimulatedSource, "name">[];
  examples: SimulatedThing[];
  // When each of what would have been a piece of work of its own came.
  came: number[];
  // As what the first of them that may begin stands among everything its employee has to do (null: none may).
  standsAs: WorkStep | null;
}

// A document as the responsibility it would be, for its employee.
interface Its extends World {
  r: Responsibility;
  clocks: WrittenAt;
  lacks: (o: Pick<Occurrence, "repositories">) => Promise<DomainError | null>;
}
// One thing, and what would come of it. (`o` null: nothing was asked of it. `waited`: it was found before, and is open.)
interface Answered {
  f: Found;
  o: Occurrence | null;
  came: Came;
  asksAi: boolean;
  waited?: boolean;
}

const IN_LINE = ["begins", "asks", "off_hours"];
// What would be a piece of work, or would have been -- or was one, for it began on it itself.
const isWork = ({ outcome, reason }: Came): boolean => IN_LINE.includes(outcome) || outcome === "over" || reason.code === "started";

@Injectable()
export class Trying {
  constructor(
    @Inject(Watching) private readonly watching: Watching,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(ExistingWork) private readonly existing: ExistingWork,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ReadingsRepository) private readonly readings: ReadingsRepository,
    @Inject(Places) private readonly places: Places,
  ) {}

  async run(w: World, d: ResponsibilityDocument): Promise<Tried> {
    const r = asTaken(w, d);
    // (What is missing for its work is the same for everything that is about the same repositories.)
    const lacks = new Map<string, Promise<DomainError | null>>();
    const t: Its = {
      ...w, r, clocks: { clock: iso(w.now), computer: new Date().toISOString() },
      lacks: (o) => {
        const key = workedOn(d, o).join();
        const known = lacks.get(key) ?? this.starts.lacks(w.orbitId, r, w.e, o, w.started);
        lacks.set(key, known);
        return known;
      },
    };
    const of = d.trigger.kind === "event" || d.trigger.kind === "condition" ? await this.oneByOne(t, d.trigger.kind === "event") : await this.together(t, d.trigger);
    return { ...of, examples: await this.examples(t) };
  }

  // ---- what is found one by one -----------------------------------------------------------------------------------------------

  private async oneByOne(t: Its, told: boolean): Promise<Omit<Tried, "examples">> {
    const { orbitId, r, now } = t;
    const days = told ? (t.days ?? L.days.usual) : null;
    const w: Watch = { ...this.judging.watch(t), replay: true };
    const seen = await this.watching.lookBack(w, this.from(t, w, (days ?? 0) * DAY_MS, !told), L.told / A_LOOK);
    const found = once(seen.found, r.document).map((f) => (f.toldAt === undefined ? f : { ...f, toldAt: byTheClock(f.source, f.toldAt, t.clocks) }));
    const before = new Map((t.kept === null ? [] : await this.occurrences.foundBefore(orbitId, r.id, found)).map((o) => [keyOf(o), o]));
    const answered: Answered[] = [];
    const left: { f: Found; o: Occurrence; waited: boolean }[] = [];
    for (const [n, f] of found.entries()) {
      const was = before.get(keyOf(f));
      const settled = was === undefined ? null : settledAs(was);
      const waited = was !== undefined && !isSettledOccurrence(was.state);
      // (A yes to what it says now is none to what it would say.)
      const o = waited ? { ...was, revision: r.revision, ...(r.digest === t.kept?.digest ? {} : { approvalId: null }) } : asFound(f, r, n, iso(now));
      const first = settled === null ? firstLook({ o, r, employee: t.s.state, started: t.started, now }) : null;
      if (settled !== null) answered.push({ f, o: null, came: settled, asksAi: false });
      else if (first !== null && first.to !== "READY") answered.push({ f, o, came: comesTo(first, o), asksAi: false });
      else left.push({ f, o, waited });
    }
    // (Of more than it is asked about, the newest are.)
    left.sort((a, b) => Date.parse(b.o.foundAt) - Date.parse(a.o.foundAt));
    for (const { f, o, waited } of left.slice(0, L.judged)) {
      const its = await this.comes(t, o, false);
      answered.push({ f, ...its, came: inItsTime(its.came, t.s.settings, f.toldAt ?? null), waited });
    }
    const unasked = left.slice(L.judged).map((x) => x.f);
    const at = (f: Found): number => (f.toldAt === undefined ? now : Date.parse(f.toldAt));
    return {
      basis: told ? "told" : "so", days, unasked, piece: null, ...inLine(t, answered),
      came: [...answered.filter((a) => isWork(a.came)).map((a) => at(a.f)), ...unasked.map(at)],
      sources: await this.heard(t, w, seen.sources, seen.found, told),
    };
  }

  // What would come of one thing its responsibility is for. (`made`: a person made it up.)
  private async comes(t: Its, was: Occurrence, made: boolean): Promise<Pick<Answered, "o" | "came" | "asksAi">> {
    const { orbitId, r, s, started, now } = t;
    const { c, verdict } = await this.judging.would({ orbitId, o: was, r, s, started, now }, () => t.lacks(was), made);
    const { o } = c;
    if (verdict.to !== "READY") return { o, came: comesTo(verdict, o), asksAi: false };
    const approved = await this.judging.approved(c);
    const asksAi = isAsked(r.document, o) && !approved;
    const reading = asksAi ? await this.readings.ofKey(orbitId, r.employeeId, readingKeyOf(r.document, o)) : null;
    const read = reading?.state === "read" ? reading.said : null;
    const word = read === null ? null : heeded(read);
    if (word !== null && "no" in word) return { o, came: comesTo({ to: "NO_ACTION", reason: word.no, decision: "NO_ACTION" }), asksAi: false };
    const named = approved || made ? null : await this.existing.naming(orbitId, r, o);
    const last = lastWord(r.document, s.settings, { policy: { verdict: t.begins.policy, reasonCodes: t.begins.reasonCodes }, approved, named: named !== null, said: word?.asks ?? null });
    return { o, came: "denied" in last ? deniedAs(last.denied) : { ...beginsAs(last.asks), missionId: named?.id ?? null }, asksAi: asksAi && read === null };
  }

  // ---- what there is to do about, all of it -------------------------------------------------------------------------------------

  private async together(t: Its, trigger: Extract<ResponsibilityTrigger, { kind: "time" | "manual" }>): Promise<Omit<Tried, "examples">> {
    const { r, s, now } = t;
    const d = r.document;
    const back = t.days !== null ? t.days * DAY_MS : trigger.kind === "time" ? betweenTimes(trigger, s.settings, now) : DAY_MS;
    const w = this.judging.watch(t);
    const up = d.sources.length === 0 ? null : await this.judging.thereIs(t, this.from(t, w, back, t.days === null));
    const answered = (up?.things ?? []).map(({ item, newsAt, out }, n): Answered => {
      const f: Found = { ...item, entry: item.entry ?? null, correlationId: "", ...(newsAt === null ? {} : { toldAt: byTheClock(item.source, newsAt, t.clocks) }) };
      const o = asFound(f, r, n, iso(now));
      return { f, o: null, came: givenAs(out, o, up?.atIt.get(item.subject) ?? [], now), asksAi: false };
    });
    const gathered = up?.gathered ?? null;
    const nothing = anythingToDo(gathered);
    const g: Gathering | null = gathered === null || "failing" in gathered ? null : gathered;
    const came = nothing !== null && nothing.to !== "READY" ? comesTo(nothing) : await this.asOne(t, trigger);
    const piece = pieceOf(came, { given: g?.items.length ?? 0, leftOut: g?.leftOut ?? 0 });
    return {
      basis: "given", days: null, unasked: [], came: [], things: answered.map((a) => shownAs(t, a)), piece,
      standsAs: piece.outcome === "begins" || piece.outcome === "asks" ? (placed(asOnePiece(t, trigger), r, s.settings, now)?.standsAs ?? null) : null,
      sources: await this.heard(t, w, up?.sources ?? [], answered.map((a) => a.f), true),
    };
  }

  // What would come of the one piece of work there is. (Whoever has it run themselves says yes by that: only the policy may ask.)
  private async asOne(t: Its, trigger: Extract<ResponsibilityTrigger, { kind: "time" | "manual" }>): Promise<Came> {
    if (trigger.kind === "time") return (await this.comes(t, asOnePiece(t, trigger), true)).came;
    const lacks = await t.lacks({ repositories: [] });
    if (lacks !== null) return deniedAs(reasonOf("not_ready", lacks.message));
    const last = lastWord({ askBeforeStart: false }, { mode: "internal", backgroundAllowed: true }, { policy: { verdict: t.begins.policy, reasonCodes: t.begins.reasonCodes }, approved: false, named: false, said: null });
    return "denied" in last ? deniedAs(last.denied) : beginsAs(last.asks);
  }

  // ---- what a person made up -----------------------------------------------------------------------------------------------------

  private async examples(t: Its): Promise<SimulatedThing[]> {
    const { r, now } = t;
    const d = r.document;
    const things: Answered[] = [];
    for (const [n, x] of t.examples.entries()) {
      const f = madeUp(x, n + 1, d, x.repository, iso(now));
      const o = asFound(f, r, n, iso(now));
      const before = await this.beyond(t, x);
      const its = before !== null ? { o, came: before, asksAi: false } : d.trigger.kind === "event" || d.trigger.kind === "condition" ? await this.comes(t, o, true) : { o, came: givenAs(isItsBusiness(d, o) ? null : "not_matching", o, [], now), asksAi: false };
      things.push({ f, ...its, came: inItsTime(its.came, t.s.settings, f.toldAt ?? null) });
    }
    return things.map((a) => shownAs(t, a));
  }

  // Why it would never come to ask anything of it (null: it would).
  private async beyond({ orbitId, e, r }: Its, x: World["examples"][number]): Promise<Came | null> {
    const { trigger, sources } = r.document;
    if (sources.length === 0) return said("not_matching", "looks_nowhere");
    if (trigger.kind === "event" && x.event !== null && !trigger.events.includes(x.event)) return said("not_matching", "other_event");
    if (x.repository === null) return null;
    const { id } = x.repository;
    if (!sources.some((s) => s.kind !== "orbit" && s.repositories.includes(id))) return said("not_matching", "elsewhere");
    const { lost } = await this.places.of(orbitId, e, [id]);
    return lost === null ? null : comesTo({ to: "BLOCKED", reason: reasonOf("no_access", lost), failure: "AUTHORIZATION", until: null });
  }

  // ---- its sources ---------------------------------------------------------------------------------------------------------------

  // From when on each of them is read: since so long ago -- or (`its`) from where the responsibility is with it, if it watches it.
  private from({ places }: Its, w: Watch, back: number, its: boolean): SourceRead[] {
    return this.watching.watchedFor(w, back).map((p) => (its ? places.find((x) => x.source === p.source) : undefined) ?? p);
  }

  private async heard(t: Its, w: Watch, of: readonly SourceSaid[], found: readonly Found[], since: boolean): Promise<Tried["sources"]> {
    const heardAt = await this.watching.heardAt(w);
    return t.r.document.sources.map(nameOf).flatMap((source) => {
      const its = of.find((x) => x.source === source);
      const at = heardAt.get(source) ?? null;
      if (its === undefined) return [];
      const { said: s, from } = its;
      const cut = "cut" in s && s.cut;
      return [{
        source, from: since ? byTheClock(source, from, t.clocks) : null, until: cut ? byTheClock(source, s.until, t.clocks) : t.clocks.clock, found: new Set(found.filter((f) => f.source === source).map(keyOf)).size,
        heardAt: at === null ? null : byTheClock(source, at, t.clocks), failing: "failing" in s ? s.failing : null, missing: "failing" in s ? null : s.missing, cut,
      }];
    });
  }
}

// What a document would be, were it this employee's responsibility and switched on. (One that is not kept has an id that is
// nobody's.)
function asTaken({ kept, e, now }: World, d: ResponsibilityDocument): Responsibility {
  const at = iso(now);
  const nobodys = { id: randomUUID(), revision: 1, copiedFrom: null, template: null, createdBy: "", createdAt: at, updatedBy: "", updatedAt: at, version: 1 };
  return { ...(kept ?? nobodys), employeeId: e.id, state: "enabled", pause: null, document: d, problems: [], digest: digestOf(e.id, d), since: at, nextLookAt: null, lookedAt: null, retiredAt: null };
}

// How long it is from one of its times to the next, as its next two are (at most as long as what is told is kept).
function betweenTimes({ rule, timezone }: Extract<ResponsibilityTrigger, { kind: "time" }>, works: WorkingTime, now: number): number {
  const [one, two] = nextDues(rule, timezone, works, now, 2);
  return one === undefined || two === undefined ? DAY_MS : Math.min(two.at - one.at, L.days.max * DAY_MS);
}

// Its time as it would come now -- or a person's word that has it run.
function asOnePiece({ r, s, now }: Its, trigger: Extract<ResponsibilityTrigger, { kind: "time" | "manual" }>): Occurrence {
  const f: Found = trigger.kind === "time" ? timeFound(r.id, trigger, s.settings.timezone, { at: now, key: "next" }) : { subject: BY_HAND, round: "1", what: BY_HAND, workType: null, title: r.document.name, url: null, facts: {}, source: BY_HAND, entry: null, correlationId: "", causalDepth: 0, reference: "", repositories: [] };
  return asFound(f, r, 0, iso(now));
}

// All of them, and of those that would be begun, or asked about, which comes first. (What was not found before has not waited.)
function inLine(t: Its, all: readonly Answered[]): Pick<Tried, "things" | "standsAs"> {
  const line = inOrder(all.flatMap(({ o, came, waited }) => (o === null || !IN_LINE.includes(came.outcome) ? [] : (placed(waited === true ? o : { ...o, foundAt: iso(t.now) }, t.r, t.s.settings, t.now) ?? []))));
  const places = new Map(line.map((p, n) => [p.o.id, { place: n + 1, why: p.why }]));
  return { things: all.map((a) => ({ ...shownAs(t, a), ...(a.o === null ? {} : places.get(a.o.id)) })), standsAs: line[0]?.standsAs ?? null };
}

function shownAs({ r }: Its, { f, o, came, asksAi }: Answered): SimulatedThing {
  const { title, workType, url, facts } = o ?? f;
  const none = came.outcome === "not_matching" && came.reason.code === "not_matching" ? mismatchOf(r.document, { title, workType, facts }) : { wanted: [], conditions: [] };
  return {
    key: keyOf(f), source: f.source, what: f.what, workType: workType as SimulatedThing["workType"], title, url, reference: f.reference, toldAt: f.toldAt ?? null,
    outcome: came.outcome, reason: came.reason, until: came.until, missionId: came.missionId, asksAi, place: null, why: [], ...none,
  };
}
