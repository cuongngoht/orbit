// WHAT A RESULT COMES TO, AND WHAT FOLLOWS (0.9.1, ADR 0069; pure). Whoever did the work says how it meets what was asked. Beside
// that stands what Orbit Web found itself: in what it wrote down while the work was done (execution/domain/shown.ts), in whether
// what it is about is still as it was, in what ran on the change it proposes, and in what a colleague says who had no part in it.
// The worst of these is what the result comes to.
//
// What is wrong goes back to whoever did it while that can help, and a bounded number of times. Everything else is its owner's:
// with what was found, and why it stops there. Nothing here accepts anything.
import type { CheckVerdict, EvidenceKind, EvidenceView, HandoffAnswers, ResponsibilityDocument, ShownView, VerificationOutcome } from "@orbit-web/contracts";
import type { Evidence } from "../../execution/domain/shown.js";
import type { Now } from "./evaluation.js";
import { sizeOf } from "./facts.js";
import { backoff } from "./looks.js";
import { isOneThing, type Occurrence } from "./occurrence.js";

// One thing that was looked for: `missing` and `unmet` are what whoever did the work can mend.
export type Finding = Omit<Evidence, "of"> & { of: EvidenceView["of"] };

const oneLine = (s: string, max = 300): string => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

// What a piece of work has to show (null: nobody looks for anything, and its result is its owner's to judge as any other is).
// Whether something is still as it was can be told of one thing: of several at once nobody is asked that.
export function showsOf({ verification: v }: Pick<ResponsibilityDocument, "verification">, o: Pick<Occurrence, "what">): EvidenceKind[] | null {
  if (v.by === "nobody") return null;
  const shows = v.evidence.filter((k) => k !== "revision" || isOneThing(o));
  return v.by === "evidence" && shows.length === 0 ? null : shows;
}

// Who looks at its result after Orbit Web did (null: nobody does). Whom a person names now, or else whom they named when the
// work began: work that was to be checked by somebody is not let off that because its responsibility says less today.
export function reviewerOf(now: Pick<ResponsibilityDocument, "verification"> | null, then: Pick<ResponsibilityDocument, "verification">): string | null {
  const named = [now, then].find((d) => d !== null && d.verification.by === "employee");
  return named?.verification.reviewerId ?? null;
}

// ---- what has to be asked of others ------------------------------------------------------------------------------------------------

// What they say of it (null: nobody asked for that, and there is nothing to say) -- or that they could not be asked this time, and
// may be the next (`retry`), or what there is to wait for (`waits`).
export type Asked = { finding: Finding | null } | { retry: string } | { waits: string };

export const unheard = (of: Finding["of"], words: string): Finding => ({ of, outcome: "BLOCKED", words: oneLine(words, 500), details: [], missing: [], unmet: [], keys: [of] });

// How long anything is waited for, and how often that is looked at: soon at first, and then less often.
const PATIENCE = 24 * 60 * 60_000;
const [SOON, SELDOM] = [60_000, 15 * 60_000];
export const isOverdue = (since: number, now: number): boolean => now - since >= PATIENCE;
export const nextAsked = (since: number, now: number): number => Math.min(now + Math.min(SELDOM, Math.max(SOON, (now - since) / 4)), Math.max(now + SOON, since + PATIENCE));

const UNASKED: Partial<Record<Finding["of"], string>> = { revision: "Whether what it is about is still as it was could not be asked", checks: "What ran on what it proposes could not be asked" };
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

// `tries`: how often in a row somebody could not be asked before, of at most `most`; `since`: since when something is waited for.
export interface HowLong {
  now: number;
  tries: number;
  most: number;
  since: number | null;
  seed: string;
}
// Everything that was found, once all of it was answered or nobody waits for it any more -- or when it is asked again.
export function answered(all: readonly { of: Finding["of"]; said: Asked }[], { now, tries, most, since, seed }: HowLong): { findings: Finding[] } | { until: number; tries: number; since: number | null } {
  const unasked = all.some(({ said }) => "retry" in said);
  if (unasked && tries < most) return { until: now + backoff(tries + 1, seed), tries: tries + 1, since };
  const began = since ?? now;
  if (all.some(({ said }) => "waits" in said) && !isOverdue(began, now)) return { until: nextAsked(began, now), tries: unasked ? tries : 0, since: began };
  return {
    findings: all.flatMap(({ of, said }) => {
      if ("finding" in said) return said.finding ?? [];
      return unheard(of, "retry" in said ? `${UNASKED[of] ?? "It could not be asked"}: ${said.retry}` : `${sentence(said.waits)}, and nobody waits for that longer than a day.`);
    }),
  };
}

// ---- what it is about now ------------------------------------------------------------------------------------------------------

// `asked`: its responsibility asks for that (else only that it is not so any more is said: nobody mends what is moot). `itsOwn`:
// its own work changed it -- a ticket it was let close is no news to it.
export function asItWas(n: Now, title: string, { asked, itsOwn }: { asked: boolean; itsOwn: boolean }): Asked {
  const about = `"${oneLine(title, 200)}"`;
  const found = (outcome: VerificationOutcome, words: string): Asked => ({ finding: { of: "revision", outcome, words, details: [], missing: [], unmet: [], keys: outcome === "PASSED" ? [] : ["revision"] } });
  if ("failing" in n) return asked ? { retry: n.failing } : { finding: null };
  if ("barred" in n) return { finding: asked ? unheard("revision", `Whether what it is about is still as it was, nobody can say: ${n.barred}`) : null };
  if (n.so) return asked ? found("PASSED", `What it is about, ${about}, is as it was.`) : { finding: null };
  if (itsOwn) return asked ? found("PASSED", `What it is about, ${about}, is not as it was: its own work changed it.`) : { finding: null };
  return found("FAILED", `What it is about, ${about}, is not so any more${n.why === undefined ? "." : `: ${n.why}`}`);
}

// ---- what ran on the change it proposes ------------------------------------------------------------------------------------------

export interface Proposed {
  // The company's repository it is in.
  repositoryId: string;
  // As its provider calls it (acme/tools#12), the branch it is made from, and the one commit and the files it proposes.
  where: string;
  branch: string;
  commit: string;
  files: readonly string[];
  at: string;
}
//   well      it ended, and nothing is wrong     badly     it ended, and something is
//   runs      it has not ended                   stopped   it ended before it came to anything
export interface Ran {
  name: string;
  stands: "well" | "badly" | "runs" | "stopped";
  // How its provider says that.
  said: string;
  // What went wrong in one word that stays the same (null: nobody can say), and in a person's.
  mark: string | null;
  words: string | null;
}
export interface RanOn {
  on: Proposed;
  ran: readonly Ran[];
}

// Whatever runs on a change by itself is there within moments of it: some of it a moment before the rest, and what is not there
// after so long does not start by itself.
const SETTLES = 60_000;
const STARTS_WITHIN = 5 * 60_000;
const STANDS: Record<Ran["stands"], (r: Ran) => string> = {
  well: () => "went well",
  badly: (r) => `failed${r.words === null ? "" : `: ${oneLine(r.words)}`}`,
  runs: () => "has not ended",
  stopped: (r) => `did not come to an end (${oneLine(r.said, 60)})`,
};

// `asked`: its responsibility asks for it (else what ran is said, and that nothing did is not). `waiting`, `refused`: how many changes
// it wants to propose wait for somebody's approval, and how many were not approved.
export function ranWell(of: readonly RanOn[], { asked, waiting, refused, now }: { asked: boolean; waiting: number; refused: number; now: number }): Asked {
  if (asked && waiting > 0) return { waits: waiting === 1 ? "a change it wants to propose waits for approval" : `${waiting} changes it wants to propose wait for approval` };
  const at = ({ on }: RanOn): string => `${on.where} at ${on.commit.slice(0, 12)}`;
  const since = (x: RanOn): number => now - Date.parse(x.on.at);
  const unended = of.find((x) => x.ran.some((r) => r.stands === "runs") || since(x) < (x.ran.length === 0 ? STARTS_WITHIN : SETTLES));
  if (unended !== undefined) return { waits: `what runs on ${at(unended)} has not ended` };
  // (Whoever said no to it is not asked again by sending it back.)
  if (of.length === 0 && asked && refused > 0) return { finding: unheard("checks", "What it wants to propose was not approved, so nothing could run on it.") };
  if (of.length === 0) {
    const none: Finding = { of: "checks", outcome: "INSUFFICIENT_EVIDENCE", words: "It proposed no change, so nothing ran on one.", details: [], missing: ["you proposed no change that Orbit Web knows of, so nothing could run on it: propose it as a pull request"], keys: ["checks"], unmet: [] };
    return { finding: asked ? none : null };
  }
  const all = of.flatMap((x) => x.ran.map((r) => ({ r, where: at(x), said: `${oneLine(r.name, 120)} ${STANDS[r.stands](r)}` })));
  const [well, badly] = [all.filter(({ r }) => r.stands === "well"), all.filter(({ r }) => r.stands === "badly")];
  if (!asked && well.length + badly.length === 0) return { finding: null };
  const silent = of.filter((x) => x.ran.length === 0).map((x) => `nothing ran on ${at(x)}`);
  const gaps = [...silent, ...all.filter(({ r }) => r.stands === "stopped").map((x) => `on ${x.where}, ${x.said}`)];
  const short = asked && gaps.length > 0;
  const words = badly.length > 0 ? `Of what ran on what it proposes, ${badly.length} failed.` : short ? `Not everything that should show it did: ${gaps.join("; ")}.` : gaps.length > 0 ? "Nothing that ran on what it proposes failed." : "Everything that ran on what it proposes went well.";
  return {
    finding: {
      of: "checks",
      outcome: badly.length > 0 ? "FAILED" : !short ? "PASSED" : well.length > 0 ? "PARTIAL" : "INSUFFICIENT_EVIDENCE",
      words: oneLine(words, 500),
      details: [...all.map((x) => `${x.where}: ${x.said}`), ...silent],
      missing: badly.map((x) => `on ${x.where}, ${x.said}`),
      unmet: [],
      keys: [...new Set([...badly.map(({ r }) => `check:${r.mark ?? oneLine(r.name, 120)}`), ...(badly.length === 0 && short ? ["checks"] : [])])].sort(),
    },
  };
}

// ---- what a colleague says of it ---------------------------------------------------------------------------------------------------

const VERDICT: Record<CheckVerdict["criteria"][number]["met"], string> = { yes: "met", partly: "met in part", no: "not met", cannot_tell: "nothing shows whether it is met" };

export function colleagueSays(v: CheckVerdict, criteria: readonly string[], name: string): Finding {
  const of = (n: number): string => `criterion ${n} ("${oneLine(criteria[n - 1] ?? "", 200)}")`;
  const [unmet, untold] = [v.criteria.filter((c) => c.met === "no" || c.met === "partly"), v.criteria.filter((c) => c.met === "cannot_tell")];
  const none = v.criteria.every((c) => c.met === "no");
  const changes = unmet.length > 0 ? v.corrections.map((c) => `${name} asks for this to change: ${oneLine(c, 500)}`) : [];
  return {
    of: "colleague",
    outcome: unmet.length > 0 ? (none ? "FAILED" : "PARTIAL") : untold.length > 0 ? "INSUFFICIENT_EVIDENCE" : "PASSED",
    words: unmet.length > 0
      ? `${name}, who had no part in it, finds ${unmet.length} of the ${v.criteria.length} criteria not met, or met in part.`
      : untold.length > 0 ? `${name}, who had no part in it, cannot tell of ${untold.length} of the ${v.criteria.length} criteria whether they are met.` : `${name}, who had no part in it, finds every criterion met.`,
    details: [...v.criteria.map((c) => `${c.n}. ${oneLine(criteria[c.n - 1] ?? "", 200)}: ${VERDICT[c.met]}, ${name} says: ${oneLine(c.why, 300)}`), ...(unmet.length === 0 ? v.corrections.map((c) => `${name} would still change: ${oneLine(c)}`) : [])],
    missing: untold.map((c) => `nothing you handed in shows ${name}, who checked it, whether ${of(c.n)} is met: ${oneLine(c.why)}`),
    unmet: [...unmet.map((c) => `${of(c.n)} is ${VERDICT[c.met]}, says ${name}, who checked it: ${oneLine(c.why, 500)}`), ...changes],
    keys: [...unmet, ...untold].map((c) => c.n).sort((a, b) => a - b).map((n) => `colleague:${n}`),
  };
}

// ---- what it comes to, and what follows ---------------------------------------------------------------------------------------------

const WORST_FIRST: readonly VerificationOutcome[] = ["FAILED", "PARTIAL", "BLOCKED", "INSUFFICIENT_EVIDENCE", "PASSED"];
// (Nothing was looked for, and nothing found.)
export const comesTo = (of: readonly Finding[]): VerificationOutcome => WORST_FIRST.find((o) => of.some((f) => f.outcome === o)) ?? "INSUFFICIENT_EVIDENCE";

export const toMend = (of: readonly Finding[]): string[] => of.flatMap((f) => [...f.missing, ...f.unmet]);
// As it is kept: bounded, whatever anybody wrote.
const cutTo = (of: readonly string[], most: number, length: number): string[] => of.slice(0, most).map((x) => (x.length <= length ? x : `${x.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "")}…`));
export const kept = (f: Finding): Finding => ({ of: f.of, outcome: f.outcome, ...(f.asOf === undefined ? {} : { asOf: f.asOf }), words: oneLine(f.words, 500), details: cutTo(f.details, 30, 400), missing: cutTo(f.missing, 20, 500), unmet: cutTo(f.unmet, 20, 500), keys: cutTo(f.keys, 60, 200) });
// What was found under each name it gives. (Its names are somebody's words: past what there is room for, the last of them go.)
export type Shown = Readonly<Record<string, Omit<ShownView, "ref">>>;
const SHOWN_ROOM = 400_000;
export function shownAs(looked: readonly ShownView[]): Shown {
  let room = SHOWN_ROOM;
  return Object.fromEntries(looked.flatMap(({ ref, there, words, at }) => {
    const its = { there, words, at };
    room -= sizeOf([ref, its]);
    return room < 0 ? [] : [[ref, its] as const];
  }));
}
// Everything that is wrong, in names that stay what they are (none: nothing is).
export const wrongIn = (of: readonly Finding[]): string[] => [...new Set(of.flatMap((f) => f.keys))].sort();

// Why it goes where it goes.
export const THEN = {
  passed: "What was asked for was found.",
  sent_back: "It went back to whoever did it.",
  cannot: "Its employee says that something asked of it cannot be met as things are: that is yours to settle.",
  moved_on: "What it is about changed while it was worked on.",
  not_to_be_had: "What would show it is not to be had.",
  no_reviewer: "No colleague could check it.",
  same_again: "The same is still wrong after it went back: it is not tried again by itself.",
  revisions_spent: "It goes back to its employee by itself no more.",
  no_minutes: "There are no minutes left today for more of its own work.",
  no_grant: "The yes it was done under does not hold any more.",
  not_at_work: "Its employee does nothing by itself now.",
} as const;
export type ThenCode = keyof typeof THEN;
export interface Then {
  to: "owner" | "employee";
  code: ThenCode;
  words: string;
}
export const then = (to: Then["to"], code: ThenCode, words?: string): Then => ({ to, code, words: oneLine(words ?? THEN[code], 500) });

export interface WhatIsKnown {
  // What its employee says of it.
  answers: Pick<HandoffAnswers, "criteria"> | null;
  // All that is wrong in one name; of the look before this one, where that sent it back; and how often that happened in a row.
  failing: string | null;
  failedAs: string | null;
  sentBack: number;
  // How often it may go back by itself, and whether it may at all for how often a person had it redone.
  most: number;
  redone: boolean;
}

// How often in a row it went back by itself before a hand-in, of everything that was looked at (the newest first). What a person
// sends back, or takes up, begins that count anew.
export function timesBack(looks: readonly { handoffRevision: number; then: { to: Then["to"] } | null }[], revision: number): number {
  const earlier = looks.filter((x) => x.handoffRevision < revision);
  const ended = earlier.findIndex((x, i) => x.handoffRevision !== revision - 1 - i || x.then?.to !== "employee");
  return ended === -1 ? earlier.length : ended;
}

// What its owner has to settle first, whatever else is wrong with it (null: nothing).
export function itsOwnersFirst(of: readonly Finding[], answers: WhatIsKnown["answers"]): Then | null {
  const moved = of.find((f) => f.of === "revision" && f.outcome === "FAILED");
  if (moved !== undefined) return then("owner", "moved_on", moved.words);
  return answers !== null && answers.criteria.some((c) => c.met === "cannot") ? then("owner", "cannot") : null;
}

// (Whether whoever did it may do more of it now is asked where it goes back: application/going-on.ts.)
export function follows(of: readonly Finding[], k: WhatIsKnown): Then {
  if (comesTo(of) === "PASSED") return then("owner", "passed");
  const first = itsOwnersFirst(of, k.answers);
  if (first !== null) return first;
  if (toMend(of).length === 0) {
    const wrong = of.find((f) => f.outcome !== "PASSED");
    return wrong?.of === "colleague" ? then("owner", "no_reviewer", wrong.words) : then("owner", "not_to_be_had", wrong?.words);
  }
  if (k.sentBack > 0 && k.failing !== null && k.failing === k.failedAs) return then("owner", "same_again");
  if (k.sentBack >= k.most || k.redone) return then("owner", "revisions_spent", k.most === 0 ? "What its employee hands in goes back to it by your word alone." : k.redone ? "It was redone as often as it may be." : `It went back to its employee by itself ${k.most === 1 ? "once" : `${k.most} times`}, as often as it may.`);
  return then("employee", "sent_back", `It went back to whoever did it, the ${ordinal(k.sentBack + 1)} of at most ${plural(k.most, "time")}.`);
}

const ordinal = (n: number): string => (n === 1 ? "first" : n === 2 ? "second" : n === 3 ? "third" : `${n}th`);

// ---- what each of them is told --------------------------------------------------------------------------------------------------------

const OUTCOME: Record<VerificationOutcome, string> = {
  PASSED: "Everything that was looked for was found",
  PARTIAL: "Some of what was looked for was found, and some was not",
  FAILED: "Something that was looked for is not so",
  BLOCKED: "Something could not be looked at",
  INSUFFICIENT_EVIDENCE: "Nothing shows whether something asked for is so",
};
const DECISION = 1000;

// Its owner, where they are asked about it: what it came to, what of it is wrong, and why it is theirs now.
export function toItsOwner(of: readonly Finding[], t: Then, { checked }: { checked: boolean }): string {
  const outcome = comesTo(of);
  const wrong = of.filter((f) => f.outcome !== "PASSED").map((f) => f.words);
  const judged = outcome !== "PASSED" ? "" : checked ? of.find((f) => f.of === "colleague")?.words ?? "" : "Nobody judged whether it is right.";
  const why = t.code === "passed" || wrong.includes(t.words) ? "" : t.words;
  return [`${OUTCOME[outcome]}.`, ...wrong, judged, why].filter((x) => x !== "").join(" ").slice(0, DECISION);
}

const ASKED = 8000;
export interface SentBack {
  // Which hand-in, and which attempt made it.
  revision: number;
  attempt: number;
  // Which time it goes back, of how many.
  nth: number;
  most: number;
  // The minutes its employee has left for its own work today (null: nobody counts them).
  minutes: number | null;
  // Whether it proposes a change that something failed on.
  proposed: boolean;
}

// Whoever did it, where it goes back: what of it is wrong, what was found, which hand-in that was, and what is left for it.
export function toWhoeverDidIt(of: readonly Finding[], b: SentBack): string {
  const found = of.map((f) => `- ${f.of}: ${f.outcome}. ${f.words}${f.details.slice(0, 12).map((d) => `\n  - ${d}`).join("")}`);
  const head = [
    `Orbit Web looked for what shows your hand-in ${b.revision} (your attempt ${b.attempt}), and it comes to ${comesTo(of)}. It goes back to you by itself, the ${ordinal(b.nth)} of at most ${plural(b.most, "time")}.`,
    `Mend this, and hand in again:\n${toMend(of).map((c) => `- ${c}`).join("\n")}`,
    ...(b.proposed ? ["What you proposed stays as it is: put what mends it on a branch of its own, and propose that."] : []),
    `What you did is still in /work.${b.minutes === null ? "" : ` You have about ${plural(b.minutes, "minute")} left today for work nobody gave you.`}`,
  ].join("\n\n");
  return `${head}\n\nWhat was found:\n${found.join("\n")}`.slice(0, ASKED);
}
