// WHAT A CHANGE TOUCHES, and which of it is held apart (Factory domain, pure; ADR 0067 F8a).
//
// It is read from the list git makes of two trees, whose names are exact whatever characters they hold -- never from the
// text of a patch, where git writes some names another way and whoever wrote the patch could have written less than it does.
//
// Two sets of files are held apart: those the project's binding protects, and those that decide how a change is built,
// checked or reviewed. Both are rules of one kind, read by one matcher, so a rule an owner writes means what the built-in
// ones mean: from the repository's root, a name covers what is beneath it, `*` is anything within one name, `?` one
// character of it, `**` any number of folders. A letter's case never matters: on some systems it names the same file.

export type TouchedKind = "added" | "changed" | "removed";

export interface TouchedFile {
  readonly path: string;
  readonly kind: TouchedKind;
  // What git keeps under that name before and after (null: nothing).
  readonly was: string | null;
  readonly now: string | null;
}

const KINDS: Record<string, TouchedKind> = { A: "added", M: "changed", T: "changed", D: "removed" };
const ENTRY = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])$/;
const NOTHING = "000000";

// `git diff-tree -r -z --raw --no-renames --no-abbrev <before> <after>`: for each file its modes, its names in git and a
// letter, then its path.
export function touchedOf(raw: string): TouchedFile[] {
  const parts = raw.split("\0");
  if (parts.pop() !== "" || parts.length % 2 !== 0) throw new Error("git's list of what the change touches is not whole");
  const files: TouchedFile[] = [];
  for (let at = 0; at < parts.length; at += 2) {
    const [, was, now, letter] = ENTRY.exec(parts[at] as string) ?? [];
    const kind = KINDS[letter ?? ""];
    const path = parts[at + 1] as string;
    if (was === undefined || now === undefined || kind === undefined || path === "") throw new Error("git's list of what the change touches could not be read");
    files.push({ path, kind, was: was === NOTHING ? null : was, now: now === NOTHING ? null : now });
  }
  return files;
}

const PLAIN = new Set([null, "100644", "100755"]);
const CALLED: Record<string, string> = { "120000": "a symbolic link", "160000": "a submodule" };

// Why the change is not one that can be proposed for somebody to read: something other than a plain file is in it.
export function notPlain(files: readonly TouchedFile[]): string[] {
  return files.flatMap((f) => {
    const mode = [f.now, f.was].find((m) => !PLAIN.has(m));
    return mode === undefined ? [] : [`${f.path} is ${CALLED[mode as string] ?? `of a kind git calls ${mode as string}`}`];
  });
}

// ---- the rules --------------------------------------------------------------------------------------------------------------

// Files that decide how a change is built, checked, released or reviewed: at both providers, and of what builds images here.
export const DECIDING_FILES: readonly string[] = [
  ".github/workflows/**",
  ".github/actions/**",
  "azure-pipelines*.yml",
  "azure-pipelines*.yaml",
  ".azure-pipelines/**",
  "Jenkinsfile",
  "Dockerfile",
  "docker/**",
  "infra/**",
  "terraform/**",
  "CODEOWNERS",
  ".github/CODEOWNERS",
  "docs/CODEOWNERS",
];

// A pattern with stars held against what it may name. Only the last star passed is ever gone back to, so whatever an owner
// writes takes no longer than the two lengths together allow.
function holds<P, I>(pattern: readonly P[], items: readonly I[], any: (p: P) => boolean, one: (p: P, i: I) => boolean): boolean {
  let [p, i, star, from] = [0, 0, -1, 0];
  while (i < items.length) {
    if (p < pattern.length && any(pattern[p] as P)) {
      [star, from] = [p, i];
      p += 1;
    } else if (p < pattern.length && one(pattern[p] as P, items[i] as I)) {
      p += 1;
      i += 1;
    } else if (star >= 0) {
      p = star + 1;
      from += 1;
      i = from;
    } else return false;
  }
  return pattern.slice(p).every(any);
}

const ANY_FOLDERS = "**";
const partsOf = (v: string): string[] => v.normalize("NFC").toLowerCase().split("/").filter((p) => p !== "");
const nameHolds = (glob: string, name: string): boolean => holds([...glob], [...name], (c) => c === "*", (c, x) => c === "?" || c === x);

// Whether a rule covers a path. What stands beneath what it names is covered too.
export function covers(rule: string, path: string): boolean {
  return holds([...partsOf(rule), ANY_FOLDERS], partsOf(path), (p) => p === ANY_FOLDERS, nameHolds);
}

// Those of the paths a rule covers.
export function covered(rules: readonly string[], paths: readonly string[]): string[] {
  return paths.filter((path) => rules.some((r) => covers(r, path)));
}

// Those held apart: they decide how a change is built, checked or reviewed, or the project's own rules protect them.
export const guardedOf = (paths: readonly string[], protectedPaths: readonly string[]): string[] => covered([...DECIDING_FILES, ...protectedPaths], paths);

// Paths as a person reads them in a sentence: a few by name, then how many more.
export const pathWords = (paths: readonly string[], shown = 5): string => (paths.length <= shown ? paths.join(", ") : `${paths.slice(0, shown).join(", ")} and ${paths.length - shown} more`);
