// THE CHANGE A REVIEW IS ABOUT, as git tells it between two pinned commits (pure): which files, and which lines of them it
// shows. It is read from two answers of the same `git diff`, which name the files in the same order: the list (`--raw
// --numstat -z`), whose names are exact whatever characters they hold, and the patch, whose lines are what a person sees.
//
// A finding of a draft is held to this: a line the patch does not show is no line of the change.
import type { ReviewSide } from "@orbit-web/contracts";

export type ChangeKind = "added" | "modified" | "removed" | "renamed" | "copied" | "retyped";

export interface ChangedFile {
  // Its name as the change leaves it (of a removed one: as it was), and what it was called before when that was another.
  path: string;
  was: string | null;
  kind: ChangeKind;
  // Its text's own names in git (null: there is none on that side, or it is a submodule).
  before: string | null;
  after: string | null;
  // Null: not text.
  additions: number | null;
  deletions: number | null;
}

export interface Change {
  files: ChangedFile[];
  additions: number;
  deletions: number;
}

const KIND: Record<string, ChangeKind> = { A: "added", M: "modified", D: "removed", R: "renamed", C: "copied", T: "retyped" };
const NOTHING = /^0+$/;
const FILE_MODE = /^(100|120)/;

// `git diff --raw --numstat -z --no-abbrev --find-renames <from> <to>`: first every file's modes, names in git and paths,
// then every file's counts, both in one order.
export function changeOf(raw: string): Change {
  const parts = raw.split("\0");
  const files: ChangedFile[] = [];
  let at = 0;
  for (; parts[at]?.startsWith(":"); ) {
    const [modeBefore, modeAfter, before, after, letter] = (parts[at] as string).slice(1).split(" ") as [string, string, string, string, string];
    const kind = KIND[letter.charAt(0)];
    if (kind === undefined) throw new Error("git named a change of a kind it does not have");
    const two = kind === "renamed" || kind === "copied";
    const [first, second] = [parts[at + 1] as string, two ? (parts[at + 2] as string) : null];
    files.push({
      path: second ?? first,
      was: second === null ? null : first,
      kind,
      before: NOTHING.test(before) || !FILE_MODE.test(modeBefore) ? null : before,
      after: NOTHING.test(after) || !FILE_MODE.test(modeAfter) ? null : after,
      additions: null,
      deletions: null,
    });
    at += two ? 3 : 2;
  }
  for (const f of files) {
    const [added, removed, path] = (parts[at] ?? "").split("\t");
    if (added === undefined || removed === undefined || path === undefined) throw new Error("git counted fewer files than it named");
    if (added !== "-") Object.assign(f, { additions: Number(added), deletions: Number(removed) });
    // A file with two names has them after its counts.
    at += path === "" ? 3 : 1;
  }
  const sum = (k: "additions" | "deletions"): number => files.reduce((n, f) => n + (f[k] ?? 0), 0);
  return { files, additions: sum("additions"), deletions: sum("deletions") };
}

// ---- the patch ------------------------------------------------------------------------------------------------------------

const START = "diff --git ";

// The patch in its parts, each from its own first line on.
function piecesOf(patch: string): string[] {
  const out: string[] = [];
  let from = patch.startsWith(START) ? 0 : -1;
  while (from >= 0) {
    // A line of a file's text always has a sign of its own before it, so this is always a file's first line.
    const next = patch.indexOf(`\n${START}`, from);
    out.push(patch.slice(from, next < 0 ? undefined : next + 1));
    from = next < 0 ? -1 : next + 1;
  }
  return out;
}

// The patch, file by file, for the files of its list. Git shows a file that became something else (a symbolic link, say) as
// one that went and one that came: both are that file's.
export function patchesOf(files: readonly Pick<ChangedFile, "kind">[], patch: string): string[] {
  const pieces = piecesOf(patch);
  let at = 0;
  const out = files.map((f) => pieces.slice(at, (at += f.kind === "retyped" ? 2 : 1)).join(""));
  if (at !== pieces.length) throw new Error("git's list of the change and its patch name different files");
  return out;
}

// The lines a file's patch shows, by their numbers: as the change leaves it, and as it was.
export type ShownLines = Record<ReviewSide, Map<number, string>>;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function linesOf(patch: string): ShownLines {
  const shown: ShownLines = { new: new Map(), old: new Map() };
  let [before, after, leftBefore, leftAfter] = [0, 0, 0, 0];
  for (const line of patch.split("\n")) {
    if (leftBefore === 0 && leftAfter === 0) {
      const h = HUNK.exec(line);
      if (h !== null) [before, leftBefore, after, leftAfter] = [Number(h[1]), Number(h[2] ?? 1), Number(h[3]), Number(h[4] ?? 1)];
      continue;
    }
    const [sign, text] = [line.charAt(0), line.slice(1)];
    if (sign === "\\") continue;
    if (sign !== "+") {
      shown.old.set(before, text);
      before += 1;
      leftBefore -= 1;
    }
    if (sign !== "-") {
      shown.new.set(after, text);
      after += 1;
      leftAfter -= 1;
    }
  }
  return shown;
}

// ---- a line, looked up -----------------------------------------------------------------------------------------------------

// The change by its files' names, each with the lines the patch shows of it.
export class ShownChange {
  private readonly byPath = new Map<string, { patch: string; lines: ShownLines | null }>();

  constructor(files: readonly Pick<ChangedFile, "path" | "was" | "kind">[], patch: string) {
    const patches = patchesOf(files, patch);
    files.forEach((file, i) => {
      const entry = { patch: patches[i] as string, lines: null };
      this.byPath.set(file.path, entry);
      if (file.was !== null && file.kind === "renamed" && !this.byPath.has(file.was)) this.byPath.set(file.was, entry);
    });
  }

  has(path: string): boolean {
    return this.byPath.has(path);
  }

  // The text of a line as the change shows it (null: it does not).
  line(path: string, side: ReviewSide, line: number): string | null {
    const e = this.byPath.get(path);
    if (e === undefined) return null;
    e.lines ??= linesOf(e.patch);
    return e.lines[side].get(line) ?? null;
  }

  // Which lines of a file it shows on a side, as ranges a person reads.
  ranges(path: string, side: ReviewSide): string {
    const e = this.byPath.get(path);
    if (e === undefined) return "";
    e.lines ??= linesOf(e.patch);
    const out: [number, number][] = [];
    for (const n of [...e.lines[side].keys()].sort((a, b) => a - b)) {
      const last = out.at(-1);
      if (last !== undefined && last[1] === n - 1) last[1] = n;
      else out.push([n, n]);
    }
    return out.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(", ");
  }
}
