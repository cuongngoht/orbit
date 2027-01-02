// WHAT WENT WRONG IN A RUN, AND WHETHER IT IS THE SAME AGAIN (pure, 0.9.1, ADR 0069): the parts of a check, a workflow or a
// build that failed, each with what it said -- in the same words for GitHub and Azure DevOps -- and the mark two failures have
// in common that are one. Whoever mends something and sees it fail the same way has not mended it: that is no matter of
// another commit, and nobody should find it out by trying for ever.
//
// WHAT IS THE SAME is what the same parts said, whatever changes from run to run: a commit, a number, a time, a duration. What
// nobody could read, or said no more than that it failed, has no mark: nobody can say whether it is the same as the last.
import { lineOf } from "../../shared/domain.js";

export interface FailedPart {
  // The job, and the step of it that failed (null: its provider names none).
  job: string;
  step: string | null;
  // What it said went wrong, the first of it first.
  says: readonly string[];
}
// As it was read: with the end of everything it wrote.
export interface ReadPart extends FailedPart {
  end: readonly string[];
}

// ---- which run --------------------------------------------------------------------------------------------------------------

// As its provider has it: a check of GitHub's (a job of GitHub Actions is one), a run of a workflow, or a build of Azure
// Pipelines.
export type RunAt =
  | { provider: "github"; owner: string; name: string; check: number }
  | { provider: "github"; owner: string; name: string; run: number }
  | { provider: "azure"; organization: string; project: string; build: number };

const named = (v: string): string | null => {
  try {
    return decodeURIComponent(v);
  } catch {
    return null;
  }
};
const numbered = (v: string): number | null => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

// The run an address is that of (null: it is that of none).
export function runAt(url: string): RunAt | null {
  const g = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/(actions\/)?runs\/(\d{1,16})(?:[/?#]|$)/.exec(url);
  if (g !== null) {
    const [owner, name, n] = [named(g[1] as string), named(g[2] as string), numbered(g[4] as string)];
    if (owner === null || name === null || n === null) return null;
    return g[3] === undefined ? { provider: "github", owner, name, check: n } : { provider: "github", owner, name, run: n };
  }
  const a = /^https:\/\/dev\.azure\.com\/([^/?#]+)\/([^/?#]+)\/_build\/results\?(?:[^#]*&)?buildId=(\d{1,16})(?:[&#]|$)/.exec(url);
  const [organization, project, n] = a === null ? [null, null, null] : [named(a[1] as string), named(a[2] as string), numbered(a[3] as string)];
  return organization === null || project === null || n === null ? null : { provider: "azure", organization, project, build: n };
}

// ---- what it wrote ---------------------------------------------------------------------------------------------------------

// How much of a failure is read, kept and told.
export const FAILURE_LIMITS = { parts: 8, says: 24, last: 5, name: 120, line: 300, end: 150, wrote: 1_000, told: 3, words: 600 } as const;

// (Both providers put the moment before each line of a log, and a runner's own words behind "##[...]".)
const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
// eslint-disable-next-line no-control-regex -- the colours of a terminal are what is taken out
const COLOURS = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR = /^##\[error\]/;
const bare = (l: string): string => l.replace(STAMP, "").replace(COLOURS, "").trimEnd();

// The end of a log, as somebody would read it: up to the last thing its runner calls an error -- what comes after that only
// puts things away. (A line may be as long as whatever was printed in it: nobody reads on for ever.)
export function endOf(log: string): string[] {
  const lines = log.split(/\r?\n/).map(bare);
  const last = lines.findLastIndex((l) => ERROR.test(l));
  return (last === -1 ? lines : lines.slice(0, last + 1)).filter((l) => l !== "").slice(-FAILURE_LIMITS.end).map((l) => l.slice(0, FAILURE_LIMITS.wrote).replace(/[\uD800-\uDBFF]$/, ""));
}

// The lines of it that say that something went wrong, and which are told. (What was thrown is called by a name of its own: a
// TypeError, a NullPointerException.)
const TELLS = /(?:errors?|exceptions?)(?:[^a-z]|$)|(?:^|[^a-z])(?:err!|fail(?:s|ed|ure|ures|ing)?|assert\w*|expected|panic(?:ked)?|fatal|not ok|cannot|can't|could not|unable to|undefined|traceback|timed out|denied|refused)(?:[^a-z]|$)|[✖✗×❌]/i;
// What a runner says of any step that failed, and no more than that it did.
const SAYS_NOTHING = /^(?:process completed with exit code \d+\.?|(?:\S+ )?exited with code '?-?\d+'?\.?|the process '.*' failed with exit code -?\d+\.?)$/i;

const line = (v: string, max: number): string => lineOf(v.replace(/\s+/g, " "), max);
const once = (lines: readonly string[]): string[] => [...new Set(lines.map((l) => line(l.replace(ERROR, ""), FAILURE_LIMITS.line)).filter((l) => l !== ""))];

const says = (lines: readonly string[]): string[] => lines.filter((l) => !SAYS_NOTHING.test(l));

// What a part said went wrong: what its runner was told of it, and what its log says; where no line of that sounds like it, the
// last it wrote -- and where there is none, that it failed.
export function saysOf(told: readonly string[], end: readonly string[]): string[] {
  const all = once([...told, ...end.filter((l) => TELLS.test(l))]);
  const [more, last] = [says(all), says(once(end)).slice(-FAILURE_LIMITS.last)];
  return (more.length > 0 ? more : last.length > 0 ? last : all).slice(0, FAILURE_LIMITS.says);
}

// As it is read: bounded, each name in one line, and nothing that is there twice.
export function failedParts(parts: readonly ReadPart[]): ReadPart[] {
  const seen = new Set<string>();
  const kept: ReadPart[] = [];
  for (const p of parts) {
    const part = { job: line(p.job, FAILURE_LIMITS.name), step: p.step === null ? null : line(p.step, FAILURE_LIMITS.name), says: once(p.says).slice(0, FAILURE_LIMITS.says) };
    const key = JSON.stringify(part);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ ...part, end: p.end });
  }
  return kept.slice(0, FAILURE_LIMITS.parts);
}

// ---- whether it is the same ------------------------------------------------------------------------------------------------

// What a line says without what is another each time.
const PASSING: readonly [RegExp, string][] = [
  [/\b\d{4}-\d\d-\d\d[t ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:z|[+-]\d\d:?\d\d)?/g, "<time>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>"],
  [/\b(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b/g, "<id>"],
  [/\d+(?:[.,]\d+)*/g, "<n>"],
];
export const sameWords = (said: string): string => PASSING.reduce((s, [what, by]) => s.replace(what, by), said.normalize("NFKC").toLowerCase()).replace(/\s+/g, " ").trim();

// The mark of a failure: where its run is at home, which parts of it failed, and what they said (null: none of them said
// anything). The same on whichever commit, branch or pull request it turns up, and whether a job or its whole workflow is told
// of. (`hash`: nothing here makes one.)
export function markOf(at: RunAt, parts: readonly FailedPart[], hash: (v: unknown) => string): string | null {
  if (!parts.some((p) => says(p.says).length > 0)) return null;
  const said = parts.map((p) => JSON.stringify([sameWords(p.job), p.step === null ? null : sameWords(p.step), [...new Set(p.says.map(sameWords))].sort()]));
  const home = at.provider === "github" ? [at.owner, at.name] : [at.organization, at.project];
  return hash({ at: [at.provider, ...home.map((n) => n.toLowerCase())], parts: [...new Set(said)].sort() });
}

// What went wrong, for somebody to read: the first of what each part said.
export function failureInWords(parts: readonly FailedPart[]): string {
  return line(parts.map((p) => `${p.job}${p.step === null ? "" : ` › ${p.step}`}${p.says.length === 0 ? "" : `: ${p.says.slice(0, FAILURE_LIMITS.told).join(" / ")}`}`).join("; "), FAILURE_LIMITS.words);
}
