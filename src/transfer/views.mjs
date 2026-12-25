// WHAT A TERMINAL IS TOLD (0.7.0, ADR 0066): each command's answer as lines, and nothing an answer does not hold -- `--json`
// prints the same answer whole.
//
// A label comes out of a record, and a record may have come out of somebody else's file: it is shown as one quoted line,
// never as more. A long list is shown in part, and says how long it is.
import { groupedBy } from "../grouped.mjs";
import { listed } from "../portable.mjs";
import { quote } from "../quote.mjs";
import { forReview, passedOver } from "./plan.mjs";
import { typedAs } from "./request.mjs";
import { ACTIONS, COLUMNS, HOLDS_UP, TRANSFER } from "./vocab.mjs";

const NAME = 14;

const line = (name, text) => `${name.padEnd(NAME)}${text}`;

const block = (name, lines) => lines.map((text, i) => line(i ? "" : name, text));

const told = (parts) => parts.flat().filter((l) => l !== null).join("\n");

const many = (n) => n.toLocaleString("en-US");

const SIZES = [
  { least: 1024 * 1024, says: (n) => `${(n / 1024 / 1024).toFixed(1)} MiB` },
  { least: 1024, says: (n) => `${(n / 1024).toFixed(1)} KiB` },
  { least: 0, says: (n) => `${n} bytes` },
];

const sizeOf = (bytes) => SIZES.find((s) => bytes >= s.least).says(bytes);

// The first column is words and reads from the left; the rest are numbers and line up on the right.
function table(name, head, rows) {
  const cells = [head, ...rows].map((r) => r.map((c) => (typeof c === "number" ? many(c) : c)));
  const wide = head.map((_, i) => cells.reduce((most, r) => Math.max(most, r[i].length), 0));
  return block(name, cells.map((r) => r.map((c, i) => (i ? c.padStart(wide[i] + 2) : c.padEnd(wide[i]))).join("")));
}

// At most `most` of a list, each as its own lines, and how many more there are.
const some = (items, most, sayOne, rest) => [...items.slice(0, most).flatMap(sayOne), ...(items.length > most ? [rest(items.length - most)] : [])];

const nextLines = (next) => block("NEXT", next.flatMap((n) => ((typed) => (typed ? [typed, `  ${n.says}`] : [n.says]))(typedAs(n))));

// ---- whose it is, and what a file is -------------------------------------------------------------------------------------

const placed = ({ branch, commit }) => [branch && quote(branch, 80), commit && commit.slice(0, 12)].filter(Boolean).join(" at ") || "no commit yet";

const projectLines = (p) => [
  line("PROJECT", `${quote(p.name, 80)} · ${placed(p)}`),
  line("IDENTITY", p.confirmed ? `confirmed (${p.id}) — another checkout of it is recognised by itself` : `not confirmed (${p.id}) — it has no remote and no declared id, so on another machine a person has to say it is this one, or both declare one: node <engine>/cli/init.mjs . --project-id=your-id`),
];

const packageLines = (p) => [
  line("PACKAGE", `${p.id} · ${sizeOf(p.bytes)} · made ${p.createdAt.slice(0, 10)} by Orbit ${p.engine}`),
  line("INTEGRITY", `${p.integrity} — it is whole, just as it was made`),
  line("PUBLISHER", `${p.publisher} — nothing says who made it, so nothing in it is verified here`),
  line("ENCRYPTION", `${p.encryption} — whoever holds the file can read it`),
];

const REVISIONS = {
  same: "the very commit this checkout is at",
  ahead: "this checkout has moved on since",
  behind: "a later commit than this checkout is at",
  diverged: "this checkout and that one have each gone their own way since they parted",
  unknown: "a commit this checkout does not have, so the two cannot be compared",
};

const aboutLines = (a) => (a.match ? [line("PROJECT", `${a.match.word} — ${a.match.because} (${a.project})`), line("REVISION", `${placed(a)} — ${REVISIONS[a.revision]}`)] : [line("PROJECT", `${a.project} · ${placed(a)}`)]);

const beforeLines = (before) => block("BEFORE", some(before, 3, (t) => [`${t.id}${begunAt(t.at)} · ${t.says}`], (n) => `… and ${many(n)} earlier`));

// An import goes from room to room, and so does whoever looks: beside one that is not over, nothing promises that all of what
// it brought was there to be seen, or none.
const unfinishedLines = (open) => (open ? [line("UNFINISHED", `${open.id} is ${open.says}, so some of its records may be among these and some not: ${TRANSFER} status ${open.id} says how far it is`)] : []);

// ---- what leaves -----------------------------------------------------------------------------------------------------------

const staysLines = (categories) => block("STAYS", categories.flatMap((c) => c.stays.map((s) => `${c.title}: ${many(s.count)}, and each ${s.says}`)));

const unreadableLines = (unreadable) => block("DAMAGED", some(unreadable, 5, (says) => [quote(says, 240)], (n) => `… and ${many(n)} more`));

const neverLines = (never) => block("NEVER", ["in a package, whatever is asked for:", `  ${never.join(" · ")}`]);

const staying = (c) => c.stays.reduce((n, s) => n + s.count, 0);

const RECORDS_SHOWN = 100;

// A record by the name it goes by: its id, and what it says where that is not the same thing.
const nameOf = (r) => (r.label?.startsWith(r.id) ? quote(r.label, 160) : `${r.id}  ${r.stays ? `stays: it ${r.stays}` : quote(r.label, 160)}`);

const recordLines = (categories) => block("RECORDS", categories.filter((c) => c.records?.length).flatMap((c) => [`${c.title}:`, ...some(c.records, RECORDS_SHOWN, (r) => [`  ${nameOf(r)}`], (n) => `  … and ${many(n)} more — --json has every one`)]));

export const sayList = (x) => told([
  projectLines(x.project),
  table("HERE", ["", "kept", "can leave", "stay"], x.categories.map((c) => [c.title, c.leaves + staying(c), c.leaves, staying(c)])),
  unfinishedLines(x.unfinished),
  staysLines(x.categories),
  unreadableLines(x.unreadable),
  recordLines(x.categories),
  neverLines(x.never),
  nextLines(x.next),
]);

const EXPORTS = {
  NOTHING: "nothing of what was asked for can leave, so there is no package to write",
  UNCHANGED: "this very package is already there, and nothing was written",
  PREVIEW: "nothing is written yet",
  WRITTEN: "the package is written, and was read back whole",
};

const neededLines = (needs) => block("NEEDS", ((mine) => (mine.length ? ["the machine it goes to has to bring, by itself:", ...some(mine, 10, neededBy, (n) => `  … and ${many(n)} more`)] : []))(needs.filter((n) => !n.shipped)));

const neededBy = (n) => [`  ${n.capability} — ${many(n.count)} record(s) of ${n.by.join(" and ")} need it`, ...(n.held ?? []).map((h) => `    ${quote(h.id, 80)} provides it here, and stays here`)];

const circleLines = (circles) => block("CIRCLE", some(circles, 5, (c) => [`${listed(c.map((x) => x.id), 5)} wait for each other`], (n) => `… and ${many(n)} more like it`));

const namedLines = (named) => block("STILL NAMED", named.length ? [...some(named, 5, namedBy, (n) => `… and ${many(n)} more like it`), "--except takes what speaks of it as well, if that is to stay too"] : []);

const namedBy = (n) => [`${n.id} stays, and what leaves still speaks of it:`, ...some(n.by, 5, (r) => [`  ${nameOf(r)}`], (more) => `  … and ${many(more)} more`)];

export const sayExport = (x) => told([
  line(x.state, EXPORTS[x.state]),
  projectLines(x.project),
  table("LEAVES", ["", "records", "stay"], x.categories.map((c) => [c.title, c.leaves, staying(c)])),
  unfinishedLines(x.unfinished),
  staysLines(x.categories),
  unreadableLines(x.unreadable),
  neverLines(x.never),
  neededLines(x.needs),
  circleLines(x.circles),
  namedLines(x.named),
  ...(x.records ? [line("PACKAGE", `${x.package.id} · ${many(x.records)} record(s) · ${sizeOf(x.package.bytes)} · neither encrypted nor signed: whoever holds the file can read it`), line("FILE", x.path)] : []),
  nextLines(x.next),
]);

// ---- what arrives -----------------------------------------------------------------------------------------------------------

const inColumns = (c) => COLUMNS.map((column) => column.states.reduce((n, state) => n + (c.states[state] ?? 0), 0));

const comparedLines = (compared) => (compared.length ? table("COMPARED", ["", "incoming", ...COLUMNS.map((c) => c.name)], compared.map((c) => [c.title, c.incoming, ...inColumns(c)])) : []);

const strangeLines = (unread) => block("UNREAD", unread.map((u) => `${quote(u.category, 40)}: ${u.reads === null ? "this engine has no such category" : `written in schema ${u.schemaVersion}, and this engine reads ${u.reads}`}`));

const fullLines = (full) => block("NO ROOM", full.map((f) => `${f.title}: ${many(f.held)} are here of at most ${many(f.most)}, and this would add ${many(f.adds)} — import part of it by name, with --only`));

const titlesIn = (x) => new Map(x.compared.map((c) => [c.category, c.title]));

const staleIn = (rows) => ((n) => (n ? ` — ${many(n)} of them as stale: what it was read from has changed here` : ""))(rows.filter((r) => r.state === "STALE").length);

const perAction = (rows) => Object.entries(ACTIONS).map(([action, a]) => ({ says: a.says, n: rows.filter((r) => r.action === action).length })).filter((a) => a.n).map((a) => `${many(a.n)} ${a.says}`).join(", ");

const byCategory = (rows, titles) => [...titles].map(([category, title]) => ({ title, rows: rows.filter((r) => r.category === category) })).filter((c) => c.rows.length);

const readyLines = (x) => ((each) => block("READY", each.length || x.whole || x.state === "UNCHANGED" ? each.map((c) => `${c.title}: ${perAction(c.rows)}${staleIn(c.rows)}`) : ["nothing: no record of it would be written"]))(byCategory(x.rows.filter((r) => r.action), titlesIn(x)));

const REVIEWED = 3;

// Beside a package in hand all of it is as it is now. An account says what an import came to, whenever it is asked for: what
// it was compared with then may be gone by now, or say something else.
const NOW = { stands: "because of what is here", review: "for somebody to look at, and nothing is done about any of them", here: "here" };
const THEN = { stands: "because of what was here when it was imported", review: "for somebody to look at, each as it stood when it was imported, and nothing was done about any of them", here: "here then" };

const reviewOf = (r, when) => [`  ${r.state}  ${r.label ? quote(r.label, 160) : r.id}`, `    ${r.says}`, ...(r.here ? [`    ${when.here}: ${quote(r.here, 160)}`] : []), ...(r.why ? [`    ${r.why}`] : [])];

// What gave way to what is here. That is settled, so nobody is asked about it: how many, and for which reasons.
const standLines = (rows, titles, when) => block("STANDS", rows.length ? [...byCategory(rows, titles).flatMap((c) => [`${c.title}: ${many(c.rows.length)} not brought in, ${when.stands}:`, ...some(reasonsOf(c.rows), REVIEWED, ([says, same]) => [`  ${many(same.length)}: ${says}`], (n) => `  … and ${many(n)} more reason(s)`)]), "--strategy=review shows every one of them, and writes nothing"] : []);

const reasonsOf = (rows) => [...groupedBy(rows, (r) => r.says)].sort(([, a], [, b]) => b.length - a.length);

// Every row for whoever asked for them all, and a few of each kind for everybody else.
const reviewLines = (rows, titles, when, all = false) => block("REVIEW", byCategory(rows, titles).flatMap((c) => [`${c.title}: ${many(c.rows.length)} ${when.review}`, ...some(c.rows, all ? Infinity : REVIEWED, (r) => reviewOf(r, when), (n) => `  … and ${many(n)} more — --strategy=review shows every one, and writes nothing`)]));

const DRAFTS_SHOWN = 10;

const standLine = (d) => `    ${d.capability}  ${d.stands}${d.optional ? " (optional)" : ""} — ${d.says}`;

const draftOf = (d) => [`  ${d.id}  ${d.status}`, ...d.dependencies.map(standLine), `    ${d.broken ? `no workflow would register it as it stands: ${d.broken}` : d.then}`];

const draftLines = (drafts) => block("DRAFTS", drafts.length ? [`${many(drafts.length)} playbook(s), each a draft that nothing offers and nothing runs`, ...some(drafts, DRAFTS_SHOWN, draftOf, (n) => `  … and ${many(n)} more`)] : []);

const comingDrafts = (rows) => rows.filter((r) => r.action && r.readiness).map((r) => ({ id: r.id, ...r.readiness }));

const heldBy = (counts) => ((held) => (held.length ? `: what it holds is ${listed(held.map(([category, n]) => `${many(n)} ${category}`), 8)}` : ""))(Object.entries(counts).filter(([, n]) => n));

// In order. "Already here" is what somebody reads before they delete the file, so it is said only where it is true of all.
const UNWRITTEN = [
  { when: (x) => !x.compared.length, says: (x) => `it holds nothing of what was asked for${heldBy(x.package.counts)}` },
  { when: (x) => !x.rows.length, says: () => "there is nothing in it to write here: everything asked for is already here" },
  { when: () => true, says: () => "there is nothing in it to write here" },
];

const LOOKS = {
  AWAY: (x) => `${x.away}, so this is about the file alone`,
  LOOKED_AT: () => "nothing was written, and nothing was asked of anybody",
  PREVIEW: (x) => `nothing is written yet — this is ${x.plan}`,
  UNCHANGED: (x) => UNWRITTEN.find((u) => u.when(x)).says(x),
  HELD_UP: (x) => `${x.held.id} is ${x.held.says}, ${HOLDS_UP}`,
};

const comparison = (x) => [comparedLines(x.compared), strangeLines(x.unread), fullLines(x.full), readyLines(x), draftLines(comingDrafts(x.rows)), circleLines(x.circles), unreadableLines(x.unreadable), ...untouched(x, titlesIn(x))].flat();

const untouched = (x, titles) => (x.whole ? [reviewLines(x.rows, titles, NOW, true)] : [standLines(passedOver(x.rows), titles, NOW), reviewLines(forReview(x.rows), titles, NOW)]);

export const sayLook = (x) => told([
  line(x.state.replace("_", " "), LOOKS[x.state](x)),
  packageLines(x.package),
  aboutLines(x.about),
  x.unlocks ? line("", x.unlocks) : null,
  beforeLines(x.before ?? []),
  unfinishedLines(x.unfinished),
  ...(x.compared ? comparison(x) : [table("HOLDS", ["", "records"], Object.entries(x.package.counts)), neededLines(x.needs)]),
  nextLines(x.next),
]);

const CHECKS = {
  WHOLE: (x) => `the file is whole; ${x.away}, so whether its records hold was not asked`,
  HOLDS: () => "the file is whole, and every record in it holds to its owner's rules here",
  BROKEN: () => "the file is whole, and not everything in it could come in here",
};

export const sayVerify = (x) => told([
  line(x.state, CHECKS[x.state](x)),
  packageLines(x.package),
  aboutLines(x.about),
  strangeLines(x.unread),
  block("BROKEN", some(x.broken, 20, (b) => [`${b.category} ${b.id}: ${b.says}`], (n) => `… and ${many(n)} more — --json has every one`)),
  nextLines(x.next),
]);

// ---- what a transfer came to -------------------------------------------------------------------------------------------------

const DONE = { add: "added", refresh: "refreshed", unite: "kept beside the local one", replace: "put in place of the local one" };

const wroteOf = (c) => Object.entries(c.wrote).map(([action, n]) => `${many(n)} ${DONE[action]}`).join(", ");

// How many were read back is what an import ended with, and says nothing any more once something of it was taken back. One
// that was finished a day after it had stopped may find that somebody here has changed, or forgotten, what it had brought.
const readBack = (c) => (c.stood === null || c.undone || c.passed.length || c.stayed.length ? "" : ` — ${many(c.stood)} read back${c.stood < total(c.wrote) ? ", and the rest was changed or taken away here since" : ""}`);

const total = (counts) => Object.values(counts).reduce((n, count) => n + count, 0);

const wroteLines = (came) => block("WROTE", came.filter((c) => Object.keys(c.wrote).length).map((c) => `${c.title}: ${wroteOf(c)}${readBack(c)}`));

const countLines = (name, came, field, says) => block(name, came.filter((c) => c[field]).map((c) => `${c.title}: ${many(c[field])}, ${says}`));

const alongLines = (along) => block("ALONG", along.map((a) => `${many(a.records)} that ${a.transfer} had to leave here when it was taken back, because this import had brought them too, or written over them`));

// Whether something else here implies one of them is asked by the run NEXT names, and by nobody here.
const sinceLines = (since) => block("FOUND SINCE", since.map((c) => `${c.title}: ${many(c.records.length)}, found here by what is gone now, and here until a run looks again: ${listed(c.records.map((r) => quote(r.label, 80)), 5)}`));

const alone = (r) => [`  ${r.label ? quote(r.label, 160) : r.id}`, `    ${r.why}`];

const aloneLines = (name, came, field) => block(name, came.filter((c) => c[field].length).flatMap((c) => [`${c.title}: ${many(c[field].length)}`, ...some(c[field], 5, alone, (n) => `  … and ${many(n)} more — --json has every one`)]));

const cameFrom = (t) => [line("PACKAGE", `${t.package}${t.source.commit ? ` · from ${placed(t.source)}` : ""}${t.source.engine ? ` · made by Orbit ${t.source.engine}` : ""}`), line("STRATEGY", t.strategy)];

const ACCOUNTS = {
  export: (t) => [line("PACKAGE", `${t.package} · ${sizeOf(t.bytes)}`), line("FILE", `${t.path}${t.there ? "" : " — it is not there any more"}`), table("LEFT WITH", ["", "records"], Object.entries(t.counts))],
  import: (t) => [cameFrom(t), t.damaged ? line("DAMAGED", t.damaged) : null, wroteLines(t.came), countLines("TAKEN BACK", t.came, "undone", "as before the import"), alongLines(t.along), countLines("UNSETTLED", t.came, "unsettled", "begun and not said to be done: some of them may be here"), countLines("NOT REACHED", t.came, "unreached", t.looked ? "not written" : "not written, as far as its journal says"), aloneLines("LEFT ALONE", t.came, "left"), aloneLines("PASSED ON", t.came, "passed"), aloneLines("STAYED", t.came, "stayed"), sinceLines(t.foundSince), draftLines(t.drafts), unreadableLines(t.unreadable), standLines(t.stands, titlesIn(t), THEN), reviewLines(t.review, titlesIn(t), THEN)],
};

const begunAt = (at) => (at ? ` · begun ${at.slice(0, 16).replace("T", " ")} UTC` : "");

// Nobody here sees another session, and what one has written by now is all there is to tell it by.
const AT_IT = "cut short, or another session is at it now: look again in a moment, and if it has got further by then, let it go on";

const accountLines = (t) => [line(t.stage.replace("_", " "), `${t.id}${begunAt(t.at)}${t.open || !t.kind ? ` — ${t.says}` : ""}`), ...(t.open ? [line("", AT_IT)] : []), ...(t.lost ? [line("DAMAGED", `${many(t.lost)} line(s) of its journal could not be read, and were left as they are`)] : []), ...(t.kind ? ACCOUNTS[t.kind](t) : [])];

export const sayAccount = (t) => told([...accountLines(t), nextLines(t.next)]);

const RESUMED = "this finished an import that had stopped, as it was planned then";

export const sayImport = (x) => (x.transfer ? told([...accountLines(x.transfer), ...(x.resumed && x.state === "IMPORTED" ? [line("RESUMED", RESUMED)] : []), nextLines(x.next)]) : sayLook(x));

// Those an import has brought: so far, of one that is still bringing them, and in all of one that is being taken back.
const written = (t) => (t.records === undefined ? "—" : `${many(t.records)}${t.stage === "IMPORTING" ? " so far" : ""}`);

export const sayHistory = (x) => told([x.transfers.length ? table("TRANSFERS", ["", "", "", "records"], x.transfers.map((t) => [`${t.id}  ${(t.at ?? "").slice(0, 16).replace("T", " ")}`, t.stage, t.package ?? "", written(t)])) : line("TRANSFERS", "none yet: nothing was exported from this project, or imported into it")]);
