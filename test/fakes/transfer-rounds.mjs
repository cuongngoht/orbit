// AN IMPORT AND ITS UNDOING, over a disk in memory: what two machines know of one project, the machine an import arrives
// at, and every way a process may end on the way. What any of it comes to is asked in test/transfer-transaction.test.mjs
// (killed, or put to sleep), test/transfer-disk.test.mjs (the power goes, the disk fills) and test/transfer-order.test.mjs
// (several imports, taken back in any order).
import { makeFact } from "../../src/architecture/model.mjs";
import { ingest as practised } from "../../src/engineering/ingest.mjs";
import { compared } from "../../src/engineering/replay.mjs";
import { ingest } from "../../src/knowledge/ingest.mjs";
import { claimId } from "../../src/knowledge/model.mjs";
import { replayed } from "../../src/knowledge/replay.mjs";
import { makeLesson } from "../../src/learn/lesson.mjs";
import { promote } from "../../src/learn/promote.mjs";
import { accountOf } from "../../src/transfer/account.mjs";
import { ALWAYS } from "../../src/store/atomic.mjs";
import { importedBy, takenBackBy } from "../../src/transfer/apply.mjs";
import { outcomesOf, stageOf } from "../../src/transfer/journal.mjs";
import { GOOD, manifestFor } from "./playbook.mjs";
import { bringing } from "./transfer.mjs";
import { copyOf, diskOf, later, ownersOn, packageHolding, processOn } from "./transfer-world.mjs";

const HASH = "a".repeat(64);

// ---- what two machines know ------------------------------------------------------------------------------------------

export const module = (name, statement) => ({ kind: "module", key: `src/${name}`, statement, scope: [`src/${name}`], evidence: [{ orders: "src/orders/place.mjs", stock: "src/stock/reserve.mjs", billing: "src/billing/invoice.mjs" }[name]], source: "repository", confidence: "certain" });

export const claim = (over = {}) => ({ subject: "order.place", relation: "causes", object: "stock.reserved", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", ...over });

export const gap = (because, over = {}) => ({ capability: "stock.view.read", needs: [{ subject: "order.place", consequence: "stock.reserved", observation: "stock.view", context: {}, conditional: false, because, by: "claim", ...over }] });

export const practice = (name, statement, over = {}) => ({ kind: "convention", key: name, statement, scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", unknowns: [], ...over });

export const seen = (about, over = {}) => ({ kind: "saw", family: "failures", topic: "orbit-ui-failures", about, key: "step 3 click orders/Save", statement: `${about} stops at step 3 click orders/Save, on another machine.`, applies: [about], notWhen: [], ...over });

const told = (statement, over = {}) => ({ kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: statement, statement, applies: ["anything touching case:place-order"], notWhen: [], ...over });

export const playbook = (n) => ({ manifest: { ...manifestFor(), engine: ">=0.6.0" }, files: [{ name: "SKILL.md", text: GOOD.replace("Never mark a row", `Never (${n}) mark a row`) }] });

// The same one, for something else.
const [ONE, ANOTHER] = ["release-checklist-verification", "release-notes-verification"];

function another({ manifest, files }) {
  return { manifest: { ...manifest, id: ANOTHER, provides: ["release.notes.verification"] }, files: files.map(({ name, text }) => ({ name, text: text.replaceAll(ONE, ANOTHER) })) };
}

export const by = (owners, category) => owners.providers.find((p) => p.category === category);

const readFrom = (owners, value) => ({ scopes: Object.fromEntries([...(value.scope ?? value.evidence)].map((s) => [s, owners.source.fingerprints([s])[s].hash])) });

// What either of two imports brings, word for word: it is here when the later one comes, and that one writes nothing of it.
const BOTH = [
  ["architecture", { ...module("orders", "An order is placed here and nowhere else"), key: "src/orders/place.mjs" }, readFrom],
  ["knowledge", claim({ object: "order.numbered" }), readFrom],
  ["gaps", { ...gap([claimId(claim({ object: "order.numbered" }))]), capability: "ledger.view.read" }],
  ["skills", another(playbook(1)), () => ({ version: "1.0.0" })],
  ["vocabulary", { id: "follows", role: "observation", cardinality: "many", doc: "what comes after it" }],
  ["engineering", practice("names-say-what", "A function is named for what it gives"), readFrom],
  ["lessons", told("Close the ledger last")],
];

const EARLIER = [
  ["architecture", module("stock", "Stock is kept here, an earlier reading"), () => ({ scopes: { "src/stock": HASH } })],
  ["knowledge", claim({ object: "mail.sent" }), () => ({ scopes: { "src/orders/place.mjs": HASH } })],
  ["gaps", gap([claimId(claim({ object: "mail.sent" }))])],
  ["skills", playbook(1), () => ({ version: "1.0.0" })],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "one", doc: "an earlier meaning" }],
  ["engineering", practice("one-operation-one-file", "Each operation is a file, an earlier reading"), () => ({ scopes: { "src/orders": HASH } })],
  ["lessons", told("Seed the ledger first", { notWhen: ["an earlier word"] }), () => ({ commit: "1234567" })],
  ...BOTH,
];

export const LATER = [
  ["architecture", module("stock", "Stock is reserved here"), readFrom],
  ["architecture", module("orders", "Orders are placed here"), readFrom],
  ["architecture", module("billing", "Invoices are made here"), readFrom],
  ["knowledge", claim({ object: "mail.sent" }), readFrom],
  ["knowledge", claim(), readFrom],
  ["knowledge", claim({ subject: "stock.reserved", relation: "made-with", object: "ledger.table", evidence: ["src/stock/reserve.mjs"] }), readFrom],
  ["knowledge", claim({ object: "audit.written" }), readFrom],
  ["gaps", gap([claimId(claim())], { consequence: "mail.sent" })],
  ["skills", playbook(2), () => ({ version: "1.1.0" })],
  ["vocabulary", { id: "watches", role: "observation", cardinality: "many", doc: "what looks at it" }],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "many", doc: "another meaning" }],
  ["engineering", practice("one-operation-one-file", "Each operation of orders is a file of its own"), readFrom],
  ["engineering", practice("no-shared-state", "Nothing here keeps state between two orders", { strength: "adopted", source: "human-declared-memory" }), readFrom],
  ["engineering", practice("errors-are-typed", "An error carries the word it is known by"), readFrom],
  ["lessons", told("Seed the ledger first", { notWhen: ["on a fresh database"] })],
  ["lessons", seen("case:place-order")],
  ["lessons", seen("case:refund-order"), () => ({ commit: "1234567" })],
  ["lessons", told("Run it after the import", { notWhen: ["never"] })],
  ...BOTH,
];

// And what the same machine says of the same things later still.
export const LATEST = [
  ["architecture", module("stock", "Stock is counted here"), readFrom],
  ["knowledge", claim({ object: "mail.sent", because: "the mail goes out once the stock is held" }), readFrom],
  ["skills", playbook(3), () => ({ version: "1.2.0" })],
  ["engineering", practice("one-operation-one-file", "Each operation is a file named for what it does"), readFrom],
  ["lessons", told("Seed the ledger first", { notWhen: ["on a shared database"] })],
];

export const packageOf = (owners, records) => packageHolding(records.map(([category, value, origin]) => [by(owners, category), value, origin?.(owners, value) ?? {}]));

// What a machine knows for itself, before anything was ever brought to it.
export function untouched() {
  const disk = diskOf();
  const owners = ownersOn(disk);
  owners.arch.save(makeFact(module("billing", "what this machine reads there itself"), { now: () => "2026-12-01T00:00:00.000Z", status: "fresh" }));
  ingest({ ...owners.world, now: () => "2026-12-02T00:00:00.000Z" }, [claim({ subject: "stock.reserved", relation: "made-with", object: "stock.table", evidence: ["src/stock/reserve.mjs"] })], { seenBy: { host: "laptop-b", at: "2026-12-02T00:00:00.000Z" } });
  practised(owners.building, [practice("errors-are-typed", "Errors here are strings")], { seenBy: { host: "laptop-b", at: "2026-12-02T00:00:00.000Z" } });
  owners.learn.save(makeLesson({ ...told("Run it after the import"), state: "validated" }, { now: () => "2026-12-02T00:00:00.000Z", host: "laptop-b" }));
  return disk;
}

// The machine an import arrives at: an earlier import in every room, and words of its own beside it.
export function destination(at = "2026-12-20T09:00:00.000Z") {
  const disk = untouched();
  carriedOut({ ...disk, now: () => at }, packageOf(ownersOn(disk), EARLIER), "preserve-local");
  return disk;
}

// Two records to a batch, so every room has a first, a middle and a last one.
export const BATCH = 2;

export const carriedOut = (io, doc, strategy) => ((owners) => importedBy(owners.t, owners.providers, { ...bringing(owners.providers, doc, { strategy }), batch: BATCH }))(ownersOn(io));

export const stands = (io) => ownersOn(io).stands();

export const survived = (fn) => {
  try { return { value: fn() }; }
  catch (error) { return { error }; }
};

// Every write a process may die at: that one is not made at all, or, when it was a line being added to a file, only half of
// it. The very last is the lock let go of, and a process that dies there has done everything it was asked.
export function* deaths({ writes, appends }) {
  for (let dies = 1; dies <= writes; dies += 1) yield { dies, torn: false, at: `killed at write ${dies} of ${writes}` };
  for (const dies of appends) yield { dies, torn: true, at: `killed half-way through write ${dies} of ${writes}` };
}

export function lifeOf(before, run) {
  const { io, life } = processOn(copyOf(before));
  run(io);
  return life;
}

export function cutShort(before, run, death) {
  const disk = copyOf(before);
  const { error } = survived(() => run(processOn(disk, death).io));
  later(disk);
  return { disk, error };
}

// Killed as it adds the last line it had to add.
export function cutAtItsEnd(disk, run) {
  survived(() => run(processOn(disk, { dies: lifeOf(disk, run).appends.at(-1) }).io));
  later(disk);
}

export const stagesIn = (io) => ((t) => t.list().map((id) => stageOf(t.fold(id)).name))(ownersOn(io).t);

export const takenBack = (io, id) => ((owners) => takenBackBy(owners.t, owners.providers, id, "terminal"))(ownersOn(io, { durable: ALWAYS }));

// Where a journal, played again from its first line, does not end where its store does: the ids it is about.
export function astray(io) {
  const { know, eng } = ownersOn(io);
  const [said, stored] = [replayed(know.journalLines()), new Map(know.all().map((c) => [c.id, c]))];
  const word = (c) => JSON.stringify(c && [c.source, c.strength, c.confidence, c.support.sessions, c.support.against]);
  return [...[...new Set([...said.keys(), ...stored.keys()])].filter((id) => word(said.get(id)) !== word(stored.get(id))), ...compared(eng.all(), eng.observations()).filter((r) => r.state !== "same").map((r) => r.id)];
}

// What a session on this machine records of the very things the package was about.
export function recordedHere(io) {
  const { world, building, learn } = ownersOn(io);
  const here = { seenBy: { host: "laptop-b", at: "2026-12-24T00:00:00.000Z" } };
  ingest(world, [claim(), claim({ object: "mail.sent" }), claim({ object: "audit.written" })], here);
  practised(building, [practice("no-shared-state", "Nothing is kept between two orders"), practice("errors-are-typed", "Errors here are strings")], here);
  promote(learn, [{ ...seen("case:refund-order"), for: 2, against: 0, hosts: 1, runs: 2, sessions: ["a", "b"], fe_commit: "abcdef1", firstSeen: "2026-12-23T00:00:00.000Z", confirmed: "2026-12-24T00:00:00.000Z" }], { head: "abcdef1", now: () => "2026-12-24T00:00:00.000Z" });
  return stands(io);
}

export const newestOf = (io, before) => ownersOn(io).t.list().find((id) => !ownersOn(before).t.exists(id)) ?? null;

// Every record by what it is known by, with all that is said of it.
export const everyRecord = (s) => new Map([...["facts", "claims", "gaps", "building", "lessons"].flatMap((room) => s[room].map((r) => [r.id, JSON.stringify(r)])), ...s.drafts.map(([id, files]) => [id, JSON.stringify(files)]), ...s.words.map(([, text]) => [JSON.parse(text).relations[0].id, text])]);

// What an import could not take back of all it had brought, and why, as its own account has it.
export function reasonsLeft(io, id) {
  const { t, providers } = ownersOn(io);
  const brought = outcomesOf(t.fold(id));
  return accountOf({ t, providers, files: io }, id).came.flatMap((c) => [...c.left, ...c.passed, ...c.stayed].filter((r) => brought.get(c.category).get(r.id).after !== null).map((r) => r.why));
}

// A transfer's own files, and one of them gone (null) or no longer what it was.
export const fileOf = (io, id, name) => `${ownersOn(io).t.room}/${id}/${name}`;
export const damaged = (disk, file, text) => (text === null ? disk.removeFile(file) : disk.write(file, text));

// Or its journal without the lines of one kind.
export const unsaid = (disk, id, kind) => ((file) => disk.write(file, disk.read(file).split("\n").filter((line) => !line.includes(`"kind":"${kind}"`)).join("\n")))(fileOf(disk, id, "journal.jsonl"));
