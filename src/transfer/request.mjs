// WHAT A COMMAND WAS ASKED FOR (0.7.0, ADR 0066): its words and its flags, read one way. A command takes the ones its row
// names, and refuses any other before it reads a thing: a flag nobody knew, quietly ignored, is how somebody learns
// afterwards that `--dryrun` was no preview.
//
//   requestOf(command, args)  -> { word, asked, strategy, plan, mapped, output, reuse, apply, again, instead }
//     again(...more)             the same request once more, with `more` after it
//     instead(command, ...more)  the same words given to another command
//   typedAs({ run, typed })   -> what somebody types to go on: `run`, a line to copy, or -- where a word of it cannot be
//                                printed inside a command -- `typed`, which says the same in words. Both of the above
//                                answer so, and there is always one of the two
//
// `asked` says WHICH records, in the one form everything after this reads -- absent when it was not said, and in one order
// however it was typed, so one request has one plan.
import { flag, has, words } from "../learn/args.mjs";
import { present } from "../portable.mjs";
import { printable } from "../printable.mjs";
import { quote } from "../quote.mjs";
import { refused } from "./guard.mjs";
import { isTransferId } from "./room.mjs";
import { DEFAULT_STRATEGY, STRATEGY_NAMES, TRANSFER, onlyLooks } from "./vocab.mjs";

// The flags that pick records by name: the field each fills, and the category it is a word about. Naming a playbook asks
// for the playbooks, whatever else `--only` asks for beside them.
const PICKS = { skill: { field: "skills", of: "skills" }, provides: { field: "provides", of: "skills" } };

const PICKED = ["only", ...Object.keys(PICKS), "with-dependencies"];

const PACKAGE = "the package's file";
const TRANSFER_WORD = "a transfer by its id — `history` lists them";

// `word` is what a command is given to work on, and `resumed` what `import` still takes when that is an import that stopped:
// it goes on as it was planned, so there is nothing left to choose.
export const TAKES = Object.freeze({
  list: { word: null, flags: ["only", "drafts"] },
  export: { word: null, flags: ["all", ...PICKED, "except", "drafts", "output", "dry-run", "apply"] },
  inspect: { word: PACKAGE, flags: ["only"] },
  verify: { word: PACKAGE, flags: [] },
  import: { word: `${PACKAGE}, or the id of an import that is not finished`, flags: [...PICKED, "strategy", "plan", "map", "human", "reuse-skills", "dry-run", "apply"], resumed: ["dry-run", "apply"] },
  history: { word: null, flags: [] },
  status: { word: TRANSFER_WORD, flags: [] },
  rollback: { word: TRANSFER_WORD, flags: [] },
});

// The flags that take a value, each with one as an example.
const VALUED = { only: "architecture,knowledge", skill: "pricing-review", provides: "report.generate", except: "k-0123456789ab", output: "../project.orbit", strategy: "merge", plan: "pln-0123456789ab", map: "prj-0123456789ab" };

const AGAINST = [["apply", "dry-run"], ["all", "only"], ["all", "skill"], ["all", "provides"]];

const read = (arg) => ({ name: arg.slice(2).split("=")[0], value: arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : null });

const partsOf = (value) => String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const valued = (f) => Object.hasOwn(VALUED, f.name);

const shown = (word) => quote(printable(word), 40);

const saidIn = (x) => new Set(x.flags.map((f) => f.name));

// In order, and the first thing wrong is what is said.
const RULES = [
  { finds: (x) => x.flags.find((f) => !x.takes.includes(f.name)), says: (x, f) => `${x.command} does not take --${shown(f.name)}` },
  { finds: (x) => x.flags.find((f, i) => x.flags.findIndex((g) => g.name === f.name) < i), says: (x, f) => `--${f.name} is there twice, and only one of them could be meant` },
  { finds: (x) => x.flags.find((f) => valued(f) && !partsOf(f.value).length), says: (x, f) => `--${f.name} needs a value, as in --${f.name}=${VALUED[f.name]}` },
  { finds: (x) => x.flags.find((f) => !valued(f) && f.value !== null), says: (x, f) => `--${f.name} takes no value` },
  { finds: (x) => ((said) => AGAINST.find((pair) => pair.every((name) => said.has(name))))(saidIn(x)), says: (x, [one, other]) => `--${one} and --${other} ask for two different things` },
  { finds: (x) => (x.word && !x.words.length ? x.word : undefined), says: (x, word) => `${x.command} needs ${word}` },
  { finds: (x) => x.words[x.word ? 1 : 0], says: (x, word) => `${x.command} does not know what to do with "${shown(word)}"` },
  { finds: (x) => x.flags.find((f) => f.name === "strategy" && !STRATEGY_NAMES.includes(f.value)), says: () => `there is no such strategy — one of ${STRATEGY_NAMES.join(", ")}` },
];

const takenBy = (row, word) => [...(row.resumed && isTransferId(word) ? row.resumed : row.flags), "json"];

function heldTo(command, args) {
  const [row, given] = [TAKES[command], words(args)];
  const x = { command, word: row.word, takes: takenBy(row, given[0]), words: given, flags: args.filter((a) => a.startsWith("--")).map(read) };
  const broken = RULES.map((r) => ({ r, it: r.finds(x) })).find(({ it }) => it !== undefined);
  if (broken) throw refused("USAGE", `${broken.r.says(x, broken.it)}. \`${TRANSFER}\` alone says what every command takes`);
}

const listIn = (args, name) => (flag(args, name) === undefined ? null : [...new Set(partsOf(flag(args, name)))].sort());

const orNothing = (yes) => (yes ? true : null);

function askedOf(args) {
  const picked = Object.entries(PICKS).map(([name, p]) => ({ ...p, value: listIn(args, name) })).filter((p) => p.value);
  const only = listIn(args, "only");
  const wider = only || picked.length ? [...new Set([...(only ?? []), ...picked.map((p) => p.of)])].sort() : null;
  return present({ only: wider, ...Object.fromEntries(picked.map((p) => [p.field, p.value])), except: listIn(args, "except"), dependencies: orNothing(has(args, "with-dependencies")), drafts: orNothing(has(args, "drafts")) });
}

// `apply` under a strategy that writes nothing is a look like any other: it does not finish an import that stopped, either.
export function requestOf(command, args) {
  heldTo(command, args);
  const strategy = flag(args, "strategy") ?? DEFAULT_STRATEGY;
  return { word: words(args)[0] ?? null, asked: askedOf(args), strategy, plan: flag(args, "plan") ?? null, mapped: flag(args, "map") ?? null, output: flag(args, "output") ?? null, reuse: has(args, "reuse-skills"), apply: has(args, "apply") && !onlyLooks(strategy), again: (...more) => wayOn(lineOf(command, args, more), [more]), instead: (other, ...more) => wayOn(lineOf(other, args, more), [[`\`${other}\` in the place of \`${command}\``], more]) };
}

// ---- said again ------------------------------------------------------------------------------------------------------

const wayOn = (run, withs) => (run ? { run } : { run, typed: ["the same command again", withs.filter((w) => w.length).map((w) => w.join(" ")).join(", and ")].filter(Boolean).join(", with ") });

export const typedAs = (way) => way.run ?? way.typed;

// What belongs to one run and not to the request.
const ONCE = new Set(["json", "dry-run", "apply", "plan", "human"]);

// A file is called whatever whoever sent it called it, and a line is read by whichever shell somebody has: sh, bash, zsh,
// PowerShell. So a word stands bare only where none of them sees more in it. A backslash does not -- a POSIX shell drops it,
// and on Windows every path has one -- nor does what begins with `~`, `=`, `@` or one dash, nor a comma with nothing after it.
const BARE = /^(?:--)?[\p{L}\p{N}_./][\p{L}\p{N}_./:+@=-]*(?:,[\p{L}\p{N}_./:+@=-]+)*$/u;
// Double quotes settle all of those for every one of them, but for a backslash before another or at the end.
const QUOTED = /^(?!.*\\(?:\\|$))[\p{L}\p{N}_./\\:~+@=, ()-]+$/u;

// What is left is never printed inside a command.
const SPELLINGS = [
  { when: (word) => BARE.test(word), as: (word) => word },
  { when: (word) => QUOTED.test(word), as: (word) => `"${word}"` },
  { when: () => true, as: () => null },
];

const spelled = (word) => SPELLINGS.find((s) => s.when(word)).as(word);

function lineOf(command, args, more) {
  const said = args.filter((a) => !a.startsWith("--") || !ONCE.has(read(a).name)).map(spelled);
  return said.includes(null) ? null : [TRANSFER, command, ...said, ...more].join(" ");
}
