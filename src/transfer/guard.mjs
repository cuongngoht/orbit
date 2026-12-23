// A PACKAGE IS SOMEBODY ELSE'S FILE. What this module holds it to, before anything in it is believed:
//
//   the file    a regular file, never a link; no larger than a package may be, asked BEFORE it is read; valid UTF-8
//   the text    no deeper than a package nests, counted before it is parsed; JSON; and byte for byte the one way this
//               engine writes a document -- which is what refuses a repeated key, since a parser keeps the last of two
//               and would let a reader and a checker see different documents
//   the keys    none that a JavaScript object answers to by itself
//   the paths   relative to the repository, with forward slashes, and never climbing out of it
//   the values  nothing shaped like a credential, nothing that would show as something else than it is, or as Orbit's own
//               words, and on the way out nothing naming a folder of this machine
//
// A refusal says which rule and where, and never repeats what it found: the reader of an error is a terminal, a log and
// sometimes a model, and a hostile file's words belong in none of them.
import { PLACEHOLDERS } from "../engined.mjs";
import { Refused } from "../errors.mjs";
import { canonicalJson } from "../hash.mjs";
import { printable, severalLines, unseen } from "../printable.mjs";
import { SECRETS } from "../scrub.mjs";
import { LIMITS } from "./vocab.mjs";

export const refused = (code, says) => Object.assign(new Refused(says), { code });

// ---- the file ----------------------------------------------------------------------------------------------------

const FILE_RULES = [
  { code: "PACKAGE_MISSING", when: (io, file) => io.kind(file) === null, says: () => "there is no such package" },
  { code: "PACKAGE_LINK", when: (io, file) => io.kind(file) === "symlink", says: () => "the package is a symbolic link — name the file itself" },
  { code: "PACKAGE_NOT_A_FILE", when: (io, file) => io.kind(file) !== "file", says: () => "the package is not a regular file" },
  { code: "PACKAGE_TOO_LARGE", when: (io, file) => io.size(file) > LIMITS.packageBytes, says: () => `the package is larger than ${LIMITS.packageBytes / 1024 / 1024} MiB, the most this engine reads` },
];

export function textOf(io, file) {
  const broken = FILE_RULES.find((r) => r.when(io, file));
  if (broken) throw refused(broken.code, broken.says());
  return decoded(io.bytes(file));
}

function decoded(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw refused("PACKAGE_NOT_TEXT", "the package is not valid UTF-8 text"); }
}

// ---- the text ----------------------------------------------------------------------------------------------------

export const written = (doc) => `${canonicalJson(doc)}\n`;

export function documentOf(text) {
  if (tooDeep(text)) throw refused("PACKAGE_TOO_DEEP", `the package nests deeper than ${LIMITS.depth} levels`);
  const doc = parsed(text);
  if (answersByItself(doc)) throw refused("PACKAGE_KEY", "the package holds a key no document of Orbit's may have");
  return doc;
}

export function asWritten(doc, text) {
  if (written(doc) !== text) throw refused("PACKAGE_NOT_CANONICAL", "the package is not written the way Orbit writes one — a key is repeated, or it was edited after it was made");
  return doc;
}

function parsed(text) {
  try { return JSON.parse(text); }
  catch { throw refused("PACKAGE_NOT_JSON", "the package is not valid JSON"); }
}

// Brackets outside strings, in one pass that stops at the limit: everything after this may walk the document by calling
// itself, and a document nested a million deep would end that walk in a crash rather than a refusal.
const NESTS = { "[": 1, "{": 1, "]": -1, "}": -1 };

function tooDeep(text) {
  const at = { depth: 0, deepest: 0 };
  for (let i = 0; i < text.length && at.deepest <= LIMITS.depth; i += 1) i = text[i] === '"' ? closingQuote(text, i) : nested(at, NESTS[text[i]] ?? 0, i);
  return at.deepest > LIMITS.depth;
}

function nested(at, by, i) {
  at.depth += by;
  at.deepest = Math.max(at.deepest, at.depth);
  return i;
}

function closingQuote(text, from) {
  let i = text.indexOf('"', from + 1);
  while (i > 0 && escaped(text, i)) i = text.indexOf('"', i + 1);
  return i < 0 ? text.length : i;
}

function escaped(text, i) {
  let n = 0;
  while (text[i - 1 - n] === "\\") n += 1;
  return n % 2 === 1;
}

// ---- the keys ----------------------------------------------------------------------------------------------------

const OWN_ANSWERS = new Set(["__proto__", "constructor", "prototype"]);

const isObject = (v) => typeof v === "object" && v !== null;

const answersByItself = (value) => isObject(value) && (Object.keys(value).some((k) => OWN_ANSWERS.has(k)) || Object.values(value).some(answersByItself));

// ---- the paths ---------------------------------------------------------------------------------------------------

// `a::src/x` is a path in a project's second checkout (src/frontend/composite.mjs), so one letter and TWO colons is not
// a drive.
const PATH_RULES = [
  (p) => typeof p !== "string" || p === "",
  (p) => p.length > LIMITS.pathLength,
  (p) => /^([\\/]|~[\\/]|[A-Za-z]:(?!:))/.test(p),
  (p) => p.includes("\\"),
  (p) => p.split("/").includes(".."),
  (p) => printable(p) !== p || /[\n\t]/.test(p),
];

export const unsafePath = (path) => PATH_RULES.some((rule) => rule(path));

// ---- the values --------------------------------------------------------------------------------------------------

// The shapes src/scrub.mjs masks, less the two that are not credentials: an address names a person, and a long run of
// hex is what every commit and digest in a package looks like. Two more are refused here and masked nowhere, because
// neither has a line to mask: a private key's block, and an address with a password inside it.
const NOT_CREDENTIALS = new Set(["upn", "blob"]);

const CREDENTIAL_BLOCKS = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /:\/\/[^\s/:@]+:(?!\[redacted\])[^\s/@]+@/];

const MASKS = SECRETS.filter((s) => !NOT_CREDENTIALS.has(s.name));

// Asked of what a shape MATCHED, never as "would masking change it": `Password=[redacted]` is a mask already, and the
// next pass would only spell it another way.
const IS_A_MASK = /\[(redacted|token)\]$/;

const credential = (text) => CREDENTIAL_BLOCKS.some((re) => re.test(text)) || MASKS.some((m) => [...text.matchAll(m.re)].some(([found]) => !IS_A_MASK.test(found)));

// Every string in a value, its keys included: a credential typed as a key is still one.
export function stringsOf(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  return isObject(value) ? Object.entries(value).flatMap(([k, v]) => [k, ...stringsOf(v)]) : [];
}

export const secretShaped = (value) => stringsOf(value).some(credential);

// Text a terminal would obey, or that shows something else than it says: an escape sequence, a character that reorders
// what follows it, one that is not seen at all, half of one, which no file can keep. A line that ends the way another
// system ends one is only a line.
export const unprintable = (value) => stringsOf(value).some((s) => printable(s) !== s.replace(/\r\n/g, "\n") || unseen(s) || !s.isWellFormed());

// Text that could pass for ORBIT'S OWN once it is shown among its lines: one that would take several -- each after the
// first starting where a word of Orbit's starts -- or that holds the word a line of Orbit's names its own folder by, which
// is filled in on the way out (src/engined.mjs) and would make of a sentence a command that runs.
export const speaksAsOrbit = (value) => stringsOf(value).some((s) => severalLines(s) || PLACEHOLDERS.some((word) => s.includes(word)));

const slashes = (text) => text.replace(/\\/g, "/").toLowerCase();

const literally = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `folders` are this machine's own -- the home, the checkout, the store -- handed in by the composition root. Never a
// guess at what a home folder looks like: `/home/orders` is a page of somebody's product. And only as a path that
// STARTS there: `src/home/alice.ts` is a file of the repository, whoever is signed in.
export function namesAFolderOf(folders) {
  const mine = folders.map(slashes).filter((f) => f.length > 3).map((f) => new RegExp(`(?<![a-z0-9_.-])${literally(f)}(?![a-z0-9_-])`));
  return (value) => stringsOf(value).some((s) => /[\\/]/.test(s) && mine.some((re) => re.test(slashes(s))));
}
