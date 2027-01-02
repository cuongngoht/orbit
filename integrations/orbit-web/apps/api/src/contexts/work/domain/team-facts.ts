// WHOM A PART COULD GO TO, IN WHAT IS KNOWN OF THEM (Work, pure; 0.9.1). A lead's AI chooses who does a part. What it is told
// of each person and department it may give one to is what the office's own records say of them now: whether they could take
// it, what they know, what they look after by themselves, what of this work's repositories they may read and what was accepted
// of them there, what they have in hand, and how their results went. One line each, in this order, and nothing in it is a
// judgement: what nothing is known of is left out, and too few results to say anything by are not counted.

export interface KnownRepository {
  name: string;
  access: "none" | "reads" | "writes";
  // How often a result of theirs that worked in it was accepted, and when last (null: never).
  accepted: number;
  last: string | null;
  // How much of what they have in hand works in it.
  inHand: number;
}

export interface KnownResults {
  resolved: number;
  accepted: number;
  // Of those, accepted as they were first handed in.
  atOnce: number;
}

export interface KnownPerson {
  // Why they could take nothing now (null: they could).
  away: string | null;
  skills: readonly string[];
  looksAfter: readonly { name: string; repositories: readonly string[] }[];
  repositories: readonly KnownRepository[];
  holds: number;
  waiting: number;
  // null: nobody is to be told, or too few to say anything by.
  results: KnownResults | null;
}

export interface KnownDepartment {
  // What it is there for, as its owner wrote it.
  does: string;
  // Who works there now, its manager among them.
  people: number;
  skills: readonly string[];
  repositories: readonly { name: string; readers: number }[];
  // What its manager has in hand: everything that goes there goes to them first.
  holds: number;
  waiting: number;
  results: KnownResults | null;
}

// So many results, and no fewer, say something of whoever handed them in.
export const ENOUGH_RESULTS = 5;
export const RESULT_DAYS = 90;
// Nobody reads a page about each of sixty people to give one part away.
export const KNOWN_PEOPLE = 60;
const LINE = 900;
const AT_MOST = { skills: 12, duties: 5, does: 300 } as const;

const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);
const plain = (s: string, max: number): string => cut(s.replace(/\s+/g, " ").trim(), max);
const list = (of: readonly string[], most: number): string => `${of.slice(0, most).map((x) => plain(x, 60)).join(", ")}${of.length > most ? `, and ${of.length - most} more` : ""}`;
const times = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

const MAY = { none: "may not read it", reads: "may read it", writes: "may read and change it" } as const;
function saidOf(r: KnownRepository): string {
  const accepted = r.accepted === 0 ? "" : `, ${times(r.accepted, "result", "results")} of theirs there accepted${r.last === null ? "" : ` (the last on ${r.last.slice(0, 10)})`}`;
  return `${r.name}: ${MAY[r.access]}${accepted}${r.inHand > 0 ? `, ${r.inHand} in hand there now` : ""}`;
}
const inHand = (holds: number, waiting: number): string => (holds + waiting === 0 ? "nothing in hand" : `${times(holds, "piece of work", "pieces of work")} in hand${waiting > 0 ? `, ${waiting} more waiting` : ""}`);
const went = (r: KnownResults | null): string[] => (r === null || r.resolved < ENOUGH_RESULTS ? [] : [`last ${RESULT_DAYS} days: ${r.accepted} of ${r.resolved} results accepted, ${r.atOnce} as first handed in`]);
const said = (parts: readonly string[]): string => cut(parts.join("; "), LINE);

export const knownOf = (p: KnownPerson): string =>
  said([
    ...(p.away === null ? [] : [`cannot take work now: ${plain(p.away, 160)}`]),
    ...(p.skills.length === 0 ? [] : [`skills: ${list(p.skills, AT_MOST.skills)}`]),
    ...p.looksAfter.slice(0, AT_MOST.duties).map((d) => `looks after "${plain(d.name, 80)}"${d.repositories.length === 0 ? "" : ` (${list(d.repositories, 3)})`}`),
    ...p.repositories.map(saidOf),
    inHand(p.holds, p.waiting),
    ...went(p.results),
  ]);

export const knownOfDepartment = (d: KnownDepartment): string =>
  said([
    ...(d.does.trim() === "" ? [] : [`is there for: ${plain(d.does, AT_MOST.does)}`]),
    times(d.people, "person works there", "people work there"),
    ...(d.skills.length === 0 ? [] : [`skills: ${list(d.skills, AT_MOST.skills)}`]),
    ...d.repositories.map((r) => `${r.name}: ${r.readers === 0 ? "nobody there may read it" : `${r.readers} there may read it`}`),
    `its manager has ${inHand(d.holds, d.waiting)}`,
    ...went(d.results),
  ]);
