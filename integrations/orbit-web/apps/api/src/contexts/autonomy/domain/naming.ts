// WHAT A NAME IN SOMEBODY'S WORDS MEANS (0.9.1, ADR 0069; pure): a person says "the tools repository", "project Logistics",
// "Vy" -- and each is looked up among what is really there. One thing is called that: it is meant. Several are, or none: that
// is asked back, with what there is that comes near, and nothing is taken in its place.
//
// Names are compared as people mean them: in any case, however their letters were put together (a macOS keyboard writes "ế" in
// three characters), and without their marks where whoever wrote them left those out. A link, or the address something is
// cloned from, names what it leads to.
//
// An AI says which words name something; whether those words were said at all is looked up here as well.

export interface Called {
  // Its kind, and its own id: `repository:<uuid>`.
  id: string;
  // As a person is shown it.
  name: string;
  // What else it is called.
  also: readonly string[];
}

export type Meant = { is: Called } | { why: "not_said" | "ambiguous" | "unknown"; near: Called[] };

// ---- names, compared -------------------------------------------------------------------------------------------------------------

export const folded = (s: string): string => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
// (đ is a letter of its own, and no d with a mark on it.)
export const unmarked = (s: string): string => folded(s).normalize("NFD").replace(/\p{M}+/gu, "").replace(/đ/g, "d").normalize("NFC");
const hasMarks = (s: string): boolean => unmarked(s) !== folded(s);

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
// The address of something at GitHub or Azure DevOps, as the name it has there: `owner/name`, `organization/project/name`.
const LINKS: readonly [RegExp, (m: RegExpExecArray) => string][] = [
  [/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)/i, (m) => `${m[1]}/${m[2]}`],
  [/^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s?#]+)/i, (m) => `${m[1]}/${m[2]}`],
  [/^(?:https?:\/\/)?(?:[^@/\s]+@)?dev\.azure\.com\/([^/\s]+)\/([^/\s?#]+)(?:\/_git\/([^/\s?#]+))?/i, (m) => [m[1], m[2], m[3]].filter((x) => x !== undefined).join("/")],
  [/^(?:https?:\/\/)?([^./\s]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/\s?#]+)(?:\/_git\/([^/\s?#]+))?/i, (m) => [m[1], m[2], m[3]].filter((x) => x !== undefined).join("/")],
  [/^(?:ssh:\/\/)?git@ssh\.dev\.azure\.com[:/]v3\/([^/\s]+)\/([^/\s]+)\/([^/\s?#]+)/i, (m) => `${m[1]}/${m[2]}/${m[3]}`],
];
function asNamed(s: string): string {
  for (const [is, name] of LINKS) {
    const m = is.exec(s.trim());
    if (m !== null) return decoded(name(m)).replace(/\.git$/i, "");
  }
  return s;
}

// ---- whether it was said -----------------------------------------------------------------------------------------------------------

// What may stand in the middle of a name: one ends at a space, a bracket or a quotation mark, and not at a slash or a dot.
const INSIDE = /[^\s"'“”„‘’«»「」『』()[\]{}<>,;!?]/u;
const LATIN = /[\p{Script=Latin}\p{N}]/u;
const MOST = 20;
// (Nobody says one name more often in a few pages.)
const LOOKS = 200;

// As what it stands in these words, each with what belongs to it there ("tools" in "acme/tools" is that). A name of Latin
// letters is no part of a longer word; beside those of other scripts there is no space to tell by.
function saidAs(said: string, words: string): string[] {
  const [s, w] = [folded(said), folded(words)];
  const cuts = (a: string, b: string): boolean => LATIN.test(a) && LATIN.test(b);
  const found = new Set<string>();
  let i = s === "" ? -1 : w.indexOf(s);
  for (let n = 0; i >= 0 && n < LOOKS && found.size < MOST; n++, i = w.indexOf(s, i + 1)) {
    if (cuts(w.charAt(i - 1), s.charAt(0)) || cuts(s.slice(-1), w.charAt(i + s.length))) continue;
    let [from, until] = [i, i + s.length];
    while (from > 0 && INSIDE.test(w.charAt(from - 1))) from--;
    while (until < w.length && INSIDE.test(w.charAt(until))) until++;
    found.add(w.slice(from, until).replace(/^[.:]+|[.:]+$/g, ""));
  }
  return [...found];
}
export const wasSaid = (said: string, words: string): boolean => saidAs(said, words).length > 0;

// ---- looking it up ------------------------------------------------------------------------------------------------------------------

const namesOf = (c: Called): readonly string[] => [c.name, ...c.also];
const only = (found: readonly Called[]): Called[] => [...new Map(found.map((c) => [c.id, c])).values()];
const exactly = (form: string, of: readonly Called[]): Called[] => {
  const as = folded(asNamed(form));
  const same = of.filter((c) => namesOf(c).some((n) => folded(n) === as));
  return same.length > 0 || hasMarks(as) ? same : of.filter((c) => namesOf(c).some((n) => unmarked(n) === as));
};
// Somebody is called by a part of their name: "Vy" is Trần Khánh Vy, where nobody else is.
const inPart = (form: string, of: readonly Called[]): Called[] => {
  const parts = (n: string, as: (s: string) => string): string => ` ${as(n)} `;
  const same = of.filter((c) => parts(c.name, folded).includes(parts(form, folded)));
  return same.length > 0 || hasMarks(form) ? same : of.filter((c) => parts(c.name, unmarked).includes(parts(form, unmarked)));
};

// How much two names have in common: of their pairs of letters, 0 to 1.
const pairs = (s: string): string[] => [...s].slice(0, -1).map((c, i) => `${c}${[...s][i + 1]}`);
function alike(a: string, b: string): number {
  const [x, y] = [pairs(a), pairs(b)];
  const left = [...y];
  const shared = x.filter((p) => {
    const i = left.indexOf(p);
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  }).length;
  return x.length + y.length === 0 ? 0 : (2 * shared) / (x.length + y.length);
}
const NEAR = 5;
const CLOSE = 0.55;
// What comes near a name, the nearest first: what it is a part of, or is a part of it, and what is spelled much like it.
export function nearTo(said: string, of: readonly Called[]): Called[] {
  const s = unmarked(asNamed(said)).slice(0, 200);
  const score = (c: Called): number => Math.max(...namesOf(c).map((n) => {
    const name = unmarked(n).slice(0, 200);
    return s.length > 1 && name.length > 1 && (name.includes(s) || s.includes(name)) ? 1 : alike(s, name);
  }));
  return of.map((c) => ({ c, n: score(c) })).filter(({ n }) => n >= CLOSE).sort((a, b) => b.n - a.n || (a.c.name < b.c.name ? -1 : 1)).slice(0, NEAR).map(({ c }) => c);
}

// What `said` means among these, where it stands in `words`. (`inPart`: they are people. `beside`: what else may be meant, where
// none of these is: never taken, only offered.)
export function meant(said: string, words: string, of: readonly Called[], how: { inPart?: boolean; beside?: readonly Called[] } = {}): Meant {
  const forms = saidAs(said, words);
  const near = (): Called[] => only([...exactly(said, how.beside ?? []), ...nearTo(said, [...of, ...(how.beside ?? [])])]).slice(0, NEAR);
  if (forms.length === 0) return { why: "not_said", near: only([...exactly(said, of), ...near()]).slice(0, NEAR) };
  // (As it stands there, and then as it was named: "tools" of "tools/readme.md" is no name of anything but tools.)
  for (const look of how.inPart === true ? [exactly, inPart] : [exactly]) {
    for (const form of [...forms, said]) {
      const found = only(look(form, of));
      if (found.length === 1) return { is: found[0] as Called };
      if (found.length > 1) return { why: "ambiguous", near: found.slice(0, MOST) };
    }
  }
  return { why: "unknown", near: near() };
}
