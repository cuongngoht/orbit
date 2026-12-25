// A PACKAGE IS SOMEBODY ELSE'S FILE. What this module holds it to, before anything in it is believed:
//
//   the file    a regular file, never a link; no larger than a package may be, asked BEFORE it is read; valid UTF-8
//   the text    no deeper than a package nests, counted before it is parsed; JSON; and byte for byte the one way this
//               engine writes a document -- which is what refuses a repeated key, since a parser keeps the last of two
//               and would let a reader and a checker see different documents
//   the keys    none that a JavaScript object answers to by itself
//   the paths   relative to the repository, with forward slashes, and never climbing out of it
//   the values  nothing shaped like a credential, nothing that would show as something else than it is, or as Orbit's own
//               words, and on the way out nothing naming a machine it was learned on, a folder there or its user
//
// A refusal says which rule and where, and never repeats what it found: the reader of an error is a terminal, a log and
// sometimes a model, and a hostile file's words belong in none of them.
import { PLACEHOLDERS } from "../engined.mjs";
import { Refused } from "../errors.mjs";
import { canonicalJson } from "../hash.mjs";
import { literally, namesOneOf } from "../portable.mjs";
import { printable, severalLines, unseen } from "../printable.mjs";
import { SECRETS, SECRET_NAME } from "../scrub.mjs";
import { LIMITS } from "./vocab.mjs";

export const refused = (code, says) => Object.assign(new Refused(says), { code });

// ---- the file ----------------------------------------------------------------------------------------------------

const MISSING = { code: "PACKAGE_MISSING", when: (io, file) => io.kind(file) === null, says: () => "there is no such package — a path that holds a space or a backslash goes in double quotes" };

const FILE_RULES = [
  MISSING,
  { code: "PACKAGE_LINK", when: (io, file) => io.kind(file) === "symlink", says: () => "the package is a symbolic link — name the file itself" },
  { code: "PACKAGE_NOT_A_FILE", when: (io, file) => io.kind(file) !== "file", says: () => "the package is not a regular file" },
  { code: "PACKAGE_TOO_LARGE", when: (io, file) => io.size(file) > LIMITS.packageBytes, says: () => `the package is larger than ${LIMITS.packageBytes / 1024 / 1024} MiB, the most this engine reads` },
];

export function textOf(io, file) {
  const broken = FILE_RULES.find((r) => r.when(io, file));
  const bytes = broken ? null : io.bytes(file);
  if (bytes === null) throw ((rule) => refused(rule.code, rule.says()))(broken ?? MISSING);
  return decoded(bytes);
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

// Every string in a value, its keys included: a credential typed as a key is still one.
export function stringsOf(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  return isObject(value) ? Object.entries(value).flatMap(([k, v]) => [k, ...stringsOf(v)]) : [];
}

// SHAPED LIKE A CREDENTIAL, asked four ways. By the shapes src/scrub.mjs masks, less the two that are not credentials: an
// address names a person, and a long run of hex is what every commit and digest in a package looks like. By four more,
// refused here and masked nowhere, because a log is masked to be read on and a file that is carried away is not. By its
// look, for a token nobody named (looksIssued). And as a name beside its value, which neither of them says alone.
//
// What none of the four can tell is said where a person decides what to send (docs/transfer.md): a token in hexadecimal
// looks like a commit, and a password that is a word looks like one.
const NOT_CREDENTIALS = new Set(["upn", "blob"]);

const MASKS = SECRETS.filter((s) => !NOT_CREDENTIALS.has(s.name));

// Asked of what a shape MATCHED, never as "would masking change it": `Password=[redacted]` is a mask already, and the
// next pass would only spell it another way.
const IS_A_MASK = /\[(redacted|token)\]$/;

// Whether a text holds one at all is asked first: most hold none, and that takes half the time of looking for every one.
const masked = (text) => MASKS.some((m) => text.search(m.re) >= 0 && [...text.matchAll(m.re)].some(([found]) => !IS_A_MASK.test(found)));

// What somebody types to be hard to guess: letters with a digit among them, which is no word of a sentence. Looked for a
// little way in and no further, so that a text saying `key=` ten thousand times is not read ten thousand times.
const TYPED = "(?=\\S{0,64}[0-9])(?=\\S{0,64}[A-Za-z])[^\\s\"'`,;()<>]{6,}";

const PASSWORD = "(?<![\\p{L}\\p{N}])(?:pass(?:word|code|phrase)|pwd|m[ậa]t kh[ẩa]u)";

const SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /:\/\/[^\s/:@]+:(?!\[redacted\])[^\s/@]+@/,
  new RegExp(`(?:access|account|encryption|private|secret|signing)[-_ ]?key["']?\\s*[:=]\\s*["']?${TYPED}`, "i"),
  new RegExp(`${PASSWORD}(?: (?:for|of|on|in|to|cho|của)(?: \\S+){1,3})? (?:is|was|là) ["'\`]?${TYPED}`, "iu"),
];

const credential = (text) => masked(text) || SHAPES.some((shape) => shape.test(text)) || looksIssued(text);

const ALL_TYPED = new RegExp(`^${TYPED}$`);

const named = (value) => isObject(value) && Object.entries(value).some(([k, v]) => (typeof v === "string" ? SECRET_NAME.test(k) && ALL_TYPED.test(v) : named(v)));

export const secretShaped = (value) => named(value) || stringsOf(value).some(credential);

// A token somebody was ISSUED, by looking drawn at random, whoever issued it: in a word, a name or a version, letters and
// digits come in stretches, and drawn at random they change places every other character. Measured over seven million
// words of documentation it takes about a hundred for one, and nearly every one of those is an opaque id.
const RUNS = /[A-Za-z0-9_+/-]{16,}/g;

const DIGEST = /^(?:0x)?(?:[0-9a-f]+|[0-9A-F]+)$/;

const STRETCH = /[0-9]+|[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[A-Z]/g;

const turnsIn = (part) => (part.match(/(?<=[0-9])[A-Za-z]|(?<=[A-Za-z])[0-9]/g) ?? []).length;

// `parts` are the pieces of one run that are neither short nor a digest.
const DRAWN = [
  (parts) => ((all) => all.length >= 16 && all.length < 2.2 * parts.reduce((n, p) => n + p.match(STRETCH).length, 0))(parts.join("")),
  (parts) => parts.some((p) => p.length >= 16 && turnsIn(p) >= 4),
  (parts) => parts.some((p) => /^[A-Z0-9]{20,}$/.test(p) && turnsIn(p) >= 2),
];

const partsOf = (run) => run.split(/[^A-Za-z0-9]+/).filter((p) => p.length >= 6 && !DIGEST.test(p));

export const looksIssued = (text) => (text.match(RUNS) ?? []).map(partsOf).some((parts) => DRAWN.some((looks) => looks(parts)));

// Text a terminal would obey, or that shows something else than it says: an escape sequence, a character that reorders
// what follows it, one that is not seen at all, half of one, which no file can keep. A line that ends the way another
// system ends one is only a line.
export const unprintable = (value) => stringsOf(value).some((s) => printable(s) !== s.replace(/\r\n/g, "\n") || unseen(s) || !s.isWellFormed());

// Text that could pass for ORBIT'S OWN once it is shown among its lines: one that would take several -- each after the
// first starting where a word of Orbit's starts -- or that holds the word a line of Orbit's names its own folder by, which
// is filled in on the way out (src/engined.mjs) and would make of a sentence a command that runs.
export const speaksAsOrbit = (value) => stringsOf(value).some((s) => severalLines(s) || PLACEHOLDERS.some((word) => s.includes(word)));

// ---- what is this machine's alone ----------------------------------------------------------------------------------

// Handed in by the composition root, and never a guess at what one looks like: `/home/orders` is a page of somebody's
// product.
//
//   namesThisMachine({ folders, homes, checkouts, names, said }) -> (value) => does it name one
//     folders     the home, the store          homes   where a shell's own word for a home stands for one
//     checkouts   a folder too, and under a home known by that word as well
//     names       of its user, and of every machine known here; `said(name)` is whether the project says one itself
//                 (src/portable.mjs)
export function namesThisMachine({ folders = [], homes = [], checkouts = [], names = [], said }) {
  const [every, theirs, under] = [[...folders, ...checkouts], checkouts, homes].map((list) => list.map(plain).map(slashed));
  const [inside, spoken] = [startsInOneOf(spelled(every, theirs, under)), namesOneOf(names, said)];
  return (value) => stringsOf(value).map(plain).some((text) => inside(text) || spoken(text));
}

// A text as it reads once every address in it is spelled out -- twice, for one inside another -- and every accent is part
// of its letter.
const plain = (text) => spelledOut(spelledOut(text)).normalize("NFC");

const spelledOut = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, decodedOr);

// An address in bytes of some other alphabet still spells its slashes and its plain letters the way every one does.
function decodedOr(bytes) {
  try { return decodeURIComponent(bytes); }
  catch { return bytes.replace(/%[0-7][0-9a-f]/gi, (byte) => decodeURIComponent(byte)); }
}

// However many slashes stand between two names and whichever way they lean; one before a blank only keeps it for a shell.
const slashed = (text) => text.replace(/\\(?= )/g, "").replace(/[\\/]+/g, "/").toLowerCase();

// What follows writes a folder as a PATTERN: every way a system or a shell of one machine has to spell it.

// Windows gives a folder whose name is long, or holds a blank, a short one beside it: the first six letters of it, or two
// and a sum of the rest, then a number. What becomes there of a letter outside ASCII differs, so anything may stand for it.
function shortOf(name) {
  const letters = name.replace(/(?<=.)\.[^.]*$/, "").replace(/[ .]/g, "").slice(0, 6);
  const plainly = /^[\x21-\x7e]*/.exec(letters)[0];
  const others = plainly === letters ? "" : `[^/~]{0,${6 - plainly.length}}`;
  return `(?:${literally(plainly)}${others}|${literally(plainly.slice(0, 2))}[0-9a-f]{4})~\\d+(?:\\.[^/.]{1,3})?`;
}

const SHORT_ALREADY = /^[\x21-\x2d\x2f-\x7e]{0,8}(?:\.[\x21-\x2d\x2f-\x7e]{1,3})?$/;

const eitherWay = (name) => (SHORT_ALREADY.test(name) ? literally(name) : `(?:${literally(name)}|${shortOf(name)})`);

const steps = (path) => path.split("/").map(eitherWay).join("/");

// A drive by its letter, and as Git's shell, Linux on Windows and Cygwin each mount it.
const ON_A_DRIVE = /^(?:([a-z]):|\/(?:mnt\/|cygdrive\/)?([a-z]))(\/.+)$/;

const wayTo = (folder) => ((m) => (m ? `(?:${m[1] ?? m[2]}:|/(?:mnt/|cygdrive/)?${m[1] ?? m[2]})${steps(m[3])}` : steps(folder)))(ON_A_DRIVE.exec(folder));

// The word each shell has for the home of whoever is at it.
const HOME = "(?:~|\\$\\{?(?:env:)?(?:home|userprofile)\\}?|%(?:home|userprofile|homedrive%%homepath)%)";

const underHomes = (checkout, homes) => homes.filter((home) => checkout.startsWith(`${home}/`)).map((home) => HOME + steps(checkout.slice(home.length)));

const spelled = (folders, checkouts, homes) => [...new Set([...folders.filter((f) => f.length > 3).map(wayTo), ...checkouts.flatMap((c) => underHomes(c, homes))])];

// Only as a path that STARTS there: `src/home/alice.ts` is a file of the repository, whoever is signed in.
function startsInOneOf(folders) {
  const mine = new RegExp(`(?<![a-z0-9_.-])(?:${folders.join("|")})(?![a-z0-9_-])`);
  return (text) => folders.length > 0 && /[\\/]/.test(text) && mine.test(slashed(text));
}
