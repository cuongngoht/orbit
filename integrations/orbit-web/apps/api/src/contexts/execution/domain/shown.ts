// WHAT SHOWS A RESULT (0.9.1, ADR 0069; pure). An employee says of its own work what it came to, and names what shows it. That it
// says so is nothing by itself: here everything it names is looked up among what Orbit Web wrote down itself while that attempt
// went on -- the files it handed in, the commands it ran and how they ended, what it was given, what it read and where its sandbox
// went. One table says what each kind of evidence comes to. It is asked twice: when a result is handed in, where what is missing
// can still be mended and is said at once, and afterwards, where its owner reads it.
import {
  shownOf,
  type CriterionAnswer, type EvidenceKind, type HandoffAnswers, type ShownView, type VerificationOutcome,
} from "@orbit-web/contracts";
import type { Tells } from "./command-line.js";
import { sizeInWords } from "./file-says.js";

export interface SeenFile {
  name: string;
  size: number;
  // Why it says nothing (null: it says something).
  wrong: string | null;
}

export interface SeenCommand {
  command: string;
  // (Null: it did not end by itself.)
  exitCode: number | null;
  timedOut: boolean;
  tells: Tells;
  at: string;
}

// Something that has a name, and when this attempt was given it or first read from there.
export interface SeenThere {
  name: string;
  at: string | null;
}

// Everything Orbit Web knows of one attempt, as far as what it names goes (namedIn).
export interface SeenAttempt {
  // What it handed in.
  files: readonly SeenFile[];
  // What it was given in /input, and the words of what it was begun about.
  inputs: readonly SeenThere[];
  about: string;
  // Whether it could run anything in its sandbox, and what it ran there, each by its number: 1 is the first.
  shell: boolean;
  commands: ReadonlyMap<number, SeenCommand>;
  // What it read from databases.
  queries: readonly { id: string; database: string; ok: boolean; rows: number; at: string }[];
  // The repositories it was given, each with the commit it was given, and those it asked its providers about (null), as they are
  // called there.
  repositories: readonly (SeenThere & { commit: string | null })[];
  // What else it read that has a name: a mailbox's address, a Teams account, a database.
  read: readonly SeenThere[];
  // The hosts its sandbox reached.
  hosts: readonly SeenThere[];
  // Whether pages may have come to it on a way Orbit Web does not see: its runtime looked something up on the web, or what it
  // read (an issue, a mail, a chat, a company's own system) holds the addresses of some.
  elsewhere: boolean;
}

// What one of its names comes to. `counts`: it shows something, as far as Orbit Web can tell.
export interface Looked extends ShownView {
  counts: boolean;
}

const oneLine = (s: string, max = 120): string => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

// ---- one command ------------------------------------------------------------------------------------------------------------

export const endedWell = (c: SeenCommand): boolean => c.exitCode === 0 && !c.timedOut;
const showsIt = (c: SeenCommand): boolean => c.tells !== "nothing" && (!endedWell(c) || c.tells === "all");

export function commandInWords(c: SeenCommand): string {
  const what = `\`${oneLine(c.command)}\``;
  if (c.timedOut) return `${what} did not end in its time`;
  if (c.exitCode === null) return `${what} was stopped before it ended`;
  if (c.tells === "nothing") return `${what} only prints what it was told to`;
  if (c.exitCode !== 0) return `${what} ended with exit code ${c.exitCode}`;
  return c.tells === "all" ? `${what} ended well` : `${what} ended well, which says so only of what it ran last`;
}

// ---- one name ------------------------------------------------------------------------------------------------------------------

// The first two parts of a repository's name are what its pages' addresses begin with (owner/name, organization/project).
const placeOf = (repository: string): string => `/${repository.split("/").slice(0, 2).join("/")}`.toLowerCase();

function pageOf(url: string, s: SeenAttempt): { there: boolean | null; words: string; at?: string | null } {
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return { there: false, words: "it is no address of a page" };
  }
  const bare = url.replace(/#.*$/, "").replace(/[/.,;)]+$/, "");
  if (s.about.includes(bare)) return { there: true, words: "it is named in what the work was begun about" };
  let path = at.pathname.toLowerCase();
  try {
    path = decodeURIComponent(path);
  } catch {
    // (Left as it is written.)
  }
  const repository = s.repositories.map((r) => r.name).find((r) => path === placeOf(r) || path.startsWith(`${placeOf(r)}/`));
  if (repository !== undefined) return { there: true, words: `it is a page of ${repository}, which it was given or asked about` };
  const host = s.hosts.find((h) => h.name === at.hostname.toLowerCase());
  if (host !== undefined) return { there: true, words: `its sandbox reached ${at.hostname}`, at: host.at };
  if (s.elsewhere) return { there: null, words: "Orbit Web does not see which pages it opened" };
  return { there: false, words: `nothing it did in this attempt reached ${at.hostname}` };
}

export function lookUp(ref: string, s: SeenAttempt): Looked {
  const it = shownOf(ref);
  const is = (there: boolean | null, words: string, { counts = there !== false, at = null }: { counts?: boolean; at?: string | null } = {}): Looked => ({ ref, there, words, at, counts });
  if (it.kind === "file") {
    const f = s.files.find((x) => x.name === it.name);
    return f === undefined ? is(false, `there is no ${oneLine(it.name)} in what was handed in`) : is(true, `${f.name}, ${f.wrong ?? sizeInWords(f.size)}`, { counts: f.wrong === null });
  }
  if (it.kind === "input") {
    const given = s.inputs.find((x) => x.name === it.name);
    return given === undefined ? is(false, `it was given no ${oneLine(it.name)} to read`) : is(true, `${it.name}, which it was given to read`, given);
  }
  if (it.kind === "command") {
    const c = s.commands.get(it.n);
    return c === undefined ? is(false, `it ran no command ${it.n} in this attempt`) : is(true, commandInWords(c), { counts: showsIt(c), at: c.at });
  }
  if (it.kind === "query") {
    const q = s.queries.find((x) => x.id === it.id);
    return q === undefined ? is(false, "it read nothing from a database that has that receipt") : is(true, q.ok ? `it read ${q.database}: ${q.rows} row${q.rows === 1 ? "" : "s"}` : `it asked ${q.database}, and was not answered`, { counts: q.ok, at: q.at });
  }
  if (it.kind === "repository") {
    const r = s.repositories.find((x) => x.name.toLowerCase() === it.name.toLowerCase());
    if (r === undefined) return is(false, `it was not given ${oneLine(it.name)}, and did not ask about it`);
    return is(true, `${it.path === null ? "" : `${oneLine(it.path)} in `}${r.name}${r.commit === null ? "" : `, as it was at ${r.commit.slice(0, 12)}`}`, r);
  }
  if (it.kind === "page") {
    const { there, words, at } = pageOf(it.url, s);
    return is(there, words, at === undefined ? {} : { at });
  }
  const named = [...s.read, ...s.repositories].find(({ name }) => name.length > 2 && it.words.toLowerCase().includes(name.toLowerCase()));
  return named === undefined ? is(null, "nothing Orbit Web can look for", { counts: false }) : is(true, `it read ${named.name} in this attempt`, { at: named.at });
}

// ---- what each kind of evidence comes to -----------------------------------------------------------------------------------------

export interface HandedIn {
  answers: HandoffAnswers;
  // What its result claims, and where each is from.
  claims: readonly { text: string; from: readonly string[] }[];
  deliverables: readonly { name: string; required: boolean }[];
}

// Everything a hand-in names, whatever for; and what of it is looked up by itself: in what it says of the criteria, and in where
// its claims are from.
export const namesIn = (h: Pick<HandedIn, "answers" | "claims">): string[] => [...new Set([...h.answers.criteria.flatMap((a) => a.shownBy), ...h.claims.flatMap((c) => c.from)])];
export interface Named {
  commands: number[];
  queries: string[];
  hosts: string[];
}
export function namedIn(h: Pick<HandedIn, "answers" | "claims">): Named {
  const all = namesIn(h).map(shownOf);
  const hostOf = (url: string): string[] => (URL.canParse(url) ? [new URL(url).hostname.toLowerCase()] : []);
  return {
    commands: [...new Set(all.flatMap((x) => (x.kind === "command" ? [x.n] : [])))].sort((a, b) => a - b),
    queries: [...new Set(all.flatMap((x) => (x.kind === "query" ? [x.id] : [])))],
    hosts: [...new Set(all.flatMap((x) => (x.kind === "page" ? hostOf(x.url) : [])))],
  };
}

export interface Evidence {
  of: EvidenceKind;
  outcome: VerificationOutcome;
  // To its owner: what was found, and the single things that rests on.
  words: string;
  details: string[];
  // When the oldest of what that rests on was given, run or read (left out: none of it has a time).
  asOf?: string;
  // To whoever did the work: what is not there, or shown by nothing they name; and what they say themselves is not met.
  missing: string[];
  unmet: string[];
  // The same, each in a word that stays what it is however it is put: what is wrong a second time is known by it.
  keys: string[];
}
// What was asked for: the kinds of evidence, and the acceptance criteria in their order.
export interface Asked {
  shows: readonly EvidenceKind[];
  criteria: readonly string[];
}

// What an attempt's own record can show. (What its work is about now, and what a provider runs on its change, are asked elsewhere.)
export const OF_ITS_ATTEMPT = ["deliverables", "criteria", "sources", "limits", "commands"] as const satisfies readonly EvidenceKind[];
export type OfItsAttempt = (typeof OF_ITS_ATTEMPT)[number];

const outcomeOf = (right: number, of: number, none: VerificationOutcome): VerificationOutcome => (right === of ? "PASSED" : right === 0 ? none : "PARTIAL");

const numbered = (n: number, criterion: string): string => `criterion ${n} ("${oneLine(criterion, 200)}")`;

function deliverables(h: HandedIn, s: SeenAttempt): Evidence {
  const looked = h.deliverables.map((d) => ({ ...d, file: s.files.find((f) => f.name === d.name) }));
  const wrong = looked.filter((d) => (d.file === undefined ? d.required : d.file.wrong !== null));
  return {
    of: "deliverables",
    outcome: outcomeOf(looked.length - wrong.length, looked.length, "FAILED"),
    words: wrong.length === 0 ? "Every file it had to hand in is there, and says something." : `Of the ${looked.length} files it had to hand in, ${wrong.length} ${wrong.length === 1 ? "is" : "are"} missing or cannot be read.`,
    details: looked.map((d) => `${d.name}: ${d.file === undefined ? (d.required ? "missing" : "left out, as it may be") : (d.file.wrong ?? sizeInWords(d.file.size))}`),
    missing: wrong.map((d) => (d.file === undefined ? `${d.name} is not there: write it into /output` : `${d.name} in /output says nothing: ${d.file.wrong}`)),
    unmet: [],
    keys: wrong.map((d) => `file:${d.name}`),
  };
}

const SAID: Record<CriterionAnswer["met"], string> = { yes: "met", partly: "met in part", no: "not met", cannot: "cannot be met as things are" };

function criteria(h: HandedIn, s: SeenAttempt, asked: Asked): Evidence {
  // (Where what it tried has to have ended well, something that did not shows nothing by itself.)
  const counts = (x: Looked): boolean => {
    const it = shownOf(x.ref);
    const c = it.kind === "command" && asked.shows.includes("commands") ? s.commands.get(it.n) : undefined;
    return x.counts && (c === undefined || endedWell(c));
  };
  const looked = asked.criteria.map((criterion, i) => {
    const a = h.answers.criteria.find((x) => x.n === i + 1) ?? null;
    const named = (a?.shownBy ?? []).map((r) => lookUp(r, s));
    const met = a?.met ?? null;
    return { n: i + 1, criterion, a, named, met, isShown: named.some(counts) };
  });
  const says = (c: (typeof looked)[number]): boolean => c.met === "yes" || c.met === "partly";
  const met = looked.filter((c) => c.met === "yes" && c.isShown);
  const unshown = looked.filter((c) => c.a === null || (says(c) && !c.isShown));
  const unmet = looked.filter((c) => c.a !== null && c.met !== "yes");
  const outcome: VerificationOutcome = met.length === looked.length ? "PASSED" : unmet.length === 0 ? (met.length > 0 ? "PARTIAL" : "INSUFFICIENT_EVIDENCE") : met.length > 0 || unmet.some((c) => c.met === "partly") ? "PARTIAL" : "FAILED";
  return {
    of: "criteria",
    outcome,
    words: outcome === "PASSED" ? "It says of every criterion that it is met, and names what shows it." : `Of the ${looked.length} criteria, it says of ${met.length} that ${met.length === 1 ? "it is" : "they are"} met and names what shows it.`,
    details: looked.map((c) => `${c.n}. ${oneLine(c.criterion, 200)}: ${c.a === null ? "it does not speak to it" : `${SAID[c.a.met]}, it says: ${oneLine(c.a.how, 300)}`}${says(c) && !c.isShown ? " (nothing it names shows that)" : ""}`),
    missing: unshown.map((c) => {
      if (c.a === null) return `it says nothing of ${numbered(c.n, c.criterion)}`;
      const why = c.named.filter((x) => x.there !== false).map((x) => `${oneLine(x.ref)}: ${x.words}`);
      return `nothing you name for ${numbered(c.n, c.criterion)} shows that it is ${SAID[c.a.met]}${why.length > 0 ? ` (${why.join("; ")})` : ""}`;
    }),
    unmet: unmet.map((c) => `${numbered(c.n, c.criterion)} is ${SAID[c.met as CriterionAnswer["met"]].replace(/^cannot/, "one that cannot")}, as you say yourself: ${oneLine(c.a?.how ?? "", 300)}`),
    keys: [...new Set([...unshown, ...unmet].map((c) => c.n))].sort((a, b) => a - b).map((n) => `criterion:${n}`),
  };
}

function sources(h: HandedIn, s: SeenAttempt): Evidence {
  const looked = h.claims.map((c, i) => ({ n: i + 1, text: oneLine(c.text, 200), from: c.from.map((r) => lookUp(r, s)) }));
  const wrong = looked.filter((c) => c.from.length === 0 || c.from.some((x) => x.there === false));
  const [oldest] = looked.flatMap((c) => c.from.flatMap((x) => x.at ?? [])).sort();
  return {
    of: "sources", ...(oldest === undefined ? {} : { asOf: oldest }),
    outcome: looked.length === 0 ? "INSUFFICIENT_EVIDENCE" : outcomeOf(looked.length - wrong.length, looked.length, "INSUFFICIENT_EVIDENCE"),
    words: looked.length === 0 ? "It claims nothing, so nothing says where it is from." : wrong.length === 0 ? "Everything it claims says where it is from." : `Of the ${looked.length} things it claims, ${wrong.length} ${wrong.length === 1 ? "does" : "do"} not say where ${wrong.length === 1 ? "it is" : "they are"} from.`,
    details: looked.map((c) => `"${c.text}": ${c.from.length === 0 ? "it does not say where that is from" : c.from.map((x) => `${oneLine(x.ref)} (${x.words})`).join("; ")}`),
    missing: looked.length === 0
      ? ["claims says nothing: say what your result rests on, one thing each, and in `from` where each of them is from"]
      : looked.filter((c) => c.from.length === 0).map((c) => `claim ${c.n} ("${c.text}") does not say where it is from: name that in its \`from\``),
    unmet: [],
    keys: wrong.length > 0 || looked.length === 0 ? ["sources"] : [],
  };
}

function limits(h: HandedIn): Evidence {
  const said = h.answers.limits;
  const none = said.length === 0;
  return {
    of: "limits",
    outcome: none ? "INSUFFICIENT_EVIDENCE" : "PASSED",
    words: none ? "It does not say what it could not find out, took for granted or is unsure of." : "It says what it does not know.",
    details: said.map((x) => oneLine(x, 500)),
    missing: none ? ["limits says nothing: say what you could not find out, what you took for granted and what you are unsure of, one thing each (and where there is really nothing, say that)"] : [],
    unmet: [],
    keys: none ? ["limits"] : [],
  };
}

function commands(h: HandedIn, s: SeenAttempt): Evidence {
  const named = namedIn(h).commands.flatMap((n) => {
    const c = s.commands.get(n);
    return c === undefined ? [] : [{ n, c }];
  });
  const well = named.some(({ c }) => endedWell(c) && showsIt(c));
  const badly = named.filter(({ c }) => !endedWell(c));
  // (Nobody can mend that: it is said to its owner.)
  if (!well && !s.shell) return { of: "commands", outcome: "BLOCKED", words: "It could run nothing that tries its result: its sandbox gave it no shell.", details: [], missing: [], unmet: [], keys: ["commands"] };
  return {
    of: "commands",
    outcome: well ? "PASSED" : badly.length > 0 ? "FAILED" : "INSUFFICIENT_EVIDENCE",
    words: well ? "What it ran to try its result ended well." : badly.length > 0 ? "What it ran to try its result did not end well." : "It names nothing it ran that tries its result.",
    details: named.map(({ n, c }) => `${n}. ${commandInWords(c)}`),
    missing: well ? [] : [`${badly.length > 0 ? `what you ran to try your result did not end well (${badly.map(({ n, c }) => `command ${n}: ${commandInWords(c)}`).join("; ")})` : "nothing you name shows that your result was tried"}: run what tries it (its tests, its build) as a command of its own, without a pipe or anything after it, and name it by its number`],
    unmet: [],
    keys: well ? [] : ["commands"],
  };
}

export const evidenceOf = (kind: OfItsAttempt, h: HandedIn, s: SeenAttempt, asked: Asked): Evidence =>
  kind === "deliverables" ? deliverables(h, s) : kind === "criteria" ? criteria(h, s, asked) : kind === "sources" ? sources(h, s) : kind === "limits" ? limits(h) : commands(h, s);

// ---- at the door -------------------------------------------------------------------------------------------------------------------

// What is named and is not there: said whatever else is.
function falseNames(h: HandedIn, s: SeenAttempt): string[] {
  const of = (where: string, refs: readonly string[]): string[] => refs.map((r) => lookUp(r, s)).filter((x) => x.there === false).map((x) => `${where} names ${oneLine(x.ref)}, and ${x.words}`);
  return [...h.answers.criteria.flatMap((a) => of(`criterion ${a.n}`, a.shownBy)), ...h.claims.flatMap((c, i) => of(`claim ${i + 1}`, c.from))];
}

// Whether whoever did it says itself that it is not done.
export const saysNotDone = (a: HandoffAnswers): boolean => a.criteria.some((c) => c.met === "no" || c.met === "cannot");

// What stands in the way of a hand-in, while its employee can still mend it (nothing: it is taken). Whoever says itself that its
// work is not done is believed, and what it has is taken as it is: only what it names has to be there.
export function inTheWay(h: HandedIn, s: SeenAttempt, asked: Asked): string[] {
  const wrong = falseNames(h, s);
  if (saysNotDone(h.answers)) return wrong;
  return [...wrong, ...OF_ITS_ATTEMPT.filter((k) => asked.shows.includes(k)).flatMap((k) => evidenceOf(k, h, s, asked).missing)];
}
