// WHAT THE EXIT CODE OF A COMMAND LINE SAYS (0.9.1, ADR 0069; pure). A shell answers with the exit code of what it ran last.
// Behind a pipe, a `;` or an `||` that is nobody's who ran before: `npm test | tail` ends well whatever its tests did. So a
// command line speaks for everything in it only where each part goes on from one that ended well, or where it says itself that it
// stops at the first that does not.
//
// What a command does is not known here, and is not judged: whoever reads a result sees the line itself. Only what merely
// prints what it was told to (`echo done`) is left out, since that shows nothing.

// One part of a command line, and what is between it and the one before.
type Joint = "first" | "and" | "or" | "then" | "pipe" | "beside";
interface Part {
  joint: Joint;
  words: string;
}

// Where each part begins: what is quoted, commented out or handed to a program to read (<<EOF) is none of the shell's.
// Null where that cannot be told: a text handed over that nothing closes.
function partsOf(line: string): Part[] | null {
  const parts: Part[] = [];
  let words = "";
  let joint: Joint = "first";
  const waiting: { end: string; tabs: boolean }[] = [];
  const close = (next: Joint): void => {
    if (words.trim() !== "") parts.push({ joint, words: words.trim() });
    // (An empty part joins nothing: a line that ends in `;`, two line ends in a row.)
    if (words.trim() !== "" || parts.length === 0) joint = parts.length === 0 ? "first" : next;
    words = "";
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i] as string;
    const next = line[i + 1] ?? "";
    if (c === "\\") {
      words += next === "\n" ? " " : c + next;
      i += 1;
    } else if (c === "'" || c === '"') {
      const from = i;
      for (i += 1; i < line.length && line[i] !== c; i += 1) if (c === '"' && line[i] === "\\") i += 1;
      words += line.slice(from, i + 1);
    } else if (c === "#" && (words === "" || /\s$/.test(words))) {
      while (i + 1 < line.length && line[i + 1] !== "\n") i += 1;
    } else if (line.startsWith("<<<", i)) {
      words += "<<<";
      i += 2;
    } else if (c === "<" && next === "<") {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]{1,100})'|"([^"\n]{1,100})"|([^\s;&|<>()]{1,100}))/.exec(line.slice(i, i + 220));
      if (m !== null) waiting.push({ end: m[2] ?? m[3] ?? m[4] ?? "", tabs: m[1] === "-" });
      words += m?.[0] ?? c;
      i += (m?.[0].length ?? 1) - 1;
    } else if (c === "\n") {
      for (const w of waiting.splice(0)) {
        const after = pastText(line, i, w);
        if (after === null) return null;
        i = after;
      }
      close("then");
    } else if (c === ";") {
      close("then");
    } else if (c === "|") {
      if (next === "|" || next === "&") i += 1;
      close(next === "|" ? "or" : "pipe");
    } else if (c === "&" && next === "&") {
      i += 1;
      close("and");
    } else if (c === "&" && next !== ">" && !/[<>]$/.test(words)) {
      close("beside");
      // (What is put beside the rest is over when nobody looks, though nothing comes after it.)
      if (parts.length > 0 && line.slice(i + 1).trim() === "") parts.push({ joint: "beside", words: "" });
    } else {
      words += c;
    }
  }
  close("then");
  return waiting.length > 0 ? null : parts;
}

// Past the text handed to a program, which begins on the line after `from`: to the end of the line that closes it (null: none does).
function pastText(line: string, from: number, w: { end: string; tabs: boolean }): number | null {
  let at = from + 1;
  while (at < line.length) {
    const to = line.indexOf("\n", at);
    const said = line.slice(at, to === -1 ? line.length : to);
    if ((w.tabs ? said.replace(/^\t+/, "") : said) === w.end) return to === -1 ? line.length : to;
    if (to === -1) break;
    at = to + 1;
  }
  return null;
}

const firstWord = (words: string): string => /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*[({\s]*([^\s;]*)/.exec(words)?.[1] ?? "";
// What is asked rather than run: that it does not hold is no failure, and the shell goes on.
const ASKS = new Set(["if", "while", "until", "!", "elif"]);
const PRINTS = new Set(["echo", "printf", "true", ":", "exit", "sleep", "pwd", "date"]);
// What only makes ready for what comes: nothing rests on how it ended.
const READIES = new Set(["set", "export", "source", ".", "unset", "umask", "ulimit", "shopt", "trap"]);
const SHAPES = new Set(["cd", "for", "in", "case", "then", "do", "done", "else", "fi", "esac", "{", "}", ")", ""]);

export function speaksForAll(line: string): boolean {
  const parts = partsOf(line);
  if (parts === null || parts.length === 0) return false;
  // Whether it goes on where something did not end well: said by `set -e`, and by `pipefail` for what is inside a pipe.
  let [stops, pipes] = [false, false];
  let before = "";
  for (const p of parts) {
    const first = firstWord(p.words);
    const holds: Record<Joint, boolean> = { first: true, and: true, or: false, then: stops || READIES.has(before), pipe: stops && pipes, beside: false };
    if (!holds[p.joint] || ASKS.has(first)) return false;
    if (first === "set") {
      if (/\s-[a-z]*e|\s-o\s+errexit/.test(p.words)) stops = true;
      if (/\s\+[a-z]*e|\s\+o\s+errexit/.test(p.words)) stops = false;
      if (/pipefail/.test(p.words)) pipes = !/\s\+[a-z]*o\s+pipefail/.test(p.words);
    }
    before = first;
  }
  return true;
}

// What its exit code tells: how everything in it ended, how what it ran last did, or nothing, where all it does is print what it
// was told to. (Said of the whole line, when it is run: what is kept of a long one is cut.)
export type Tells = "all" | "last" | "nothing";
export const tellsOf = (line: string): Tells => (onlyPrints(line) ? "nothing" : speaksForAll(line) ? "all" : "last");

// Whether all it does is print what it was told to.
export const onlyPrints = (line: string): boolean => (partsOf(line) ?? []).every((p) => [PRINTS, READIES, SHAPES].some((of) => of.has(firstWord(p.words))));
