// The KNOWLEDGE room inside a project's machine store, and the port over it.
//
// Where the store is at all is src/store/, shared with every other memory; what
// rooms it has is each subsystem's own business, and this is that business
// here. The layout keeps every rule the other rooms keep:
//
//   claims/<id>.json          one file per claim, so two writers never meet and
//                             a torn byte costs one claim, which is reported and
//                             left exactly as it is
//   state/model.json          what each watched scope hashed to (the freshness
//                             baseline) -- bookkeeping, never a claim
//   journal/<host>.jsonl      every reconciliation, appended BEFORE the claim is
//                             saved, append-only for deterministic replay
//   opportunities/<id>.json   capability opportunities, as schema'd documents
//                             (src/store/control.mjs readState/writeState: a
//                             unsupported or corrupt schema refused unchanged)
//   vocabulary/*.json         this project's own relation rows -- the one
//                             directory a PERSON writes into; a transfer keeps
//                             what another machine declared beside them, one
//                             `imported-<relation>.json` each
//
// The organisation's room sits beside the projects under the store base and is
// only ever READ here. Nothing in this file writes into a repository.
import { Refused } from "../errors.mjs";
import { basename, join } from "node:path";
import { inTurn } from "../memory/journal.mjs";
import { blank, madeSure, unreadable, writeAtomic } from "../store/atomic.mjs";
import { readState, writeState } from "../store/control.mjs";
import { appendLine, bytesIn } from "../store/lines.mjs";
import { turnsIn } from "../store/lock.mjs";
import { CLAIM_VERSION, emptyModel, isObject, usableModel } from "./model.mjs";

export const DIR = "knowledge";
export const OPPORTUNITY_SCHEMA = 1;

export const knowledgePaths = (root) => ({
  root: join(root, DIR),
  claims: join(root, DIR, "claims"),
  state: join(root, DIR, "state"),
  model: join(root, DIR, "state", "model.json"),
  journal: join(root, DIR, "journal"),
  findings: join(root, DIR, "findings"),
  opportunities: join(root, DIR, "opportunities"),
  vocabulary: join(root, DIR, "vocabulary"),
});

export const organizationPaths = (storeBase) => ({
  root: join(storeBase, "organization", "knowledge"),
  vocabulary: join(storeBase, "organization", "knowledge", "vocabulary"),
  claims: join(storeBase, "organization", "knowledge", "claims"),
});

const BUSY = "another session is writing what is known of this project — try again in a moment";

// Reconciliation reads a claim and writes it back, so two sessions recording at
// once take turns, and one that lost its own writes nothing after it
// (src/store/lock.mjs `turnsIn`). The lock lives in state/, beside the model it
// guards. `io` is what a turn is asked for through: a transfer keeps the words of
// another machine in vocabulary/ in the same turns.
export function createKnowledge(root, io) {
  const paths = knowledgePaths(root);
  const { io: turning, transact, quiet } = turnsIn(paths.state, io, BUSY);
  const c = { paths, io: turning };
  return { root, paths, io: turning, host: io.host, transact, quiet, madeSure: () => madeSure(turning, [...RECORDS.map((room) => paths[room]), journalOf(c)]), ...claimApi(c), ...stateApi(c), ...logApi(c), ...opportunityApi(c) };
}

// Each a folder of files that come and go. What one of them loses may close a gap in another, so all are made sure of.
const RECORDS = ["claims", "opportunities", "vocabulary"];

const claimFile = (c, id) => join(c.paths.claims, `${id}.json`);

const claimApi = (c) => ({
  all: () => allClaims(c),
  find: (id) => oneClaim(c, `${id}.json`, false),
  has: (id) => !blank(c.io.read(claimFile(c, id))),
  // Of one look, as src/store/fact-room.mjs says why.
  damaged: (id) => ((text) => !blank(text) && readable(text) === null)(c.io.read(claimFile(c, id))),
  count: () => claimNames(c).length,
  save: (claim) => writeAtomic(claimFile(c, claim.id), `${JSON.stringify(claim, null, 2)}\n`, c.io),
  // Only an import that is taken back removes a claim (src/knowledge/ingest.mjs `withdraw`): what a session here saw is
  // contradicted, never deleted.
  remove: (id) => c.io.removeFile(claimFile(c, id)),
});

const claimNames = (c) => c.io.list(c.paths.claims).filter((n) => n.endsWith(".json"));

// Reading never creates. A project nobody has taught anything leaves nothing.
const allClaims = (c) => claimNames(c).map((n) => oneClaim(c, n, true)).filter(Boolean);

// A claim this tool cannot read -- torn, or written in a format it does not
// know -- is REPORTED and left exactly as it is, never rewritten or deleted. One
// that went away since it was listed is neither, an import was taken back; nor is
// one with nothing in it (src/store/atomic.mjs).
function oneClaim(c, name, report) {
  const file = join(c.paths.claims, name);
  const text = c.io.read(file);
  const claim = readable(text);
  if (!claim && report && !blank(text)) unreadable(c.io, file, text, { kind: "claim", say: `${name} is not a claim this engine can read — it is left exactly as it is` });
  return claim;
}

const readable = (text) => ((claim) => (claim && claim.v === CLAIM_VERSION ? claim : null))(parsed(text));

// Written only inside `transact` (src/knowledge/ingest.mjs), which already holds
// the lock this would otherwise need.
const stateApi = (c) => ({
  model: () => readModel(c),
  setModel: (m) => checkedWrite(c, m),
  emptyModel: (now) => emptyModel(now),
});

function readModel(c) {
  const text = c.io.read(c.paths.model);
  if (blank(text)) return { model: null, why: "nothing has recorded knowledge about this project yet" };
  return checkedModel(usableModel(parsed(text)));
}

// The journal and the findings: appended, sharded per host so a shared store
// never has two machines writing one file, and read back as one list -- a torn
// line dropped, the file kept, and of a journal only the lines written in turn.
const logApi = (c) => ({
  journal: (line) => journaled(c, line),
  journalLines: () => readLines(c, c.paths.journal, inTurn),
  journalBytes: () => bytesIn(c.io, c.paths.journal),
  addFinding: (f) => appendLine(c.io, join(c.paths.findings, `${hostFile(c)}.jsonl`), { at: c.io.now(), host: c.io.host, ...f }),
  findings: () => readLines(c, c.paths.findings, (lines) => lines),
});

const hostFile = (c) => String(c.io.host ?? "host").replace(/[^A-Za-z0-9._-]/g, "_");

const journalOf = (c) => join(c.paths.journal, `${hostFile(c)}.jsonl`);

const journaled = (c, line) => appendLine(c.io, journalOf(c), line);

function readLines(c, dir, counted) {
  const files = c.io.list(dir).filter((n) => n.endsWith(".jsonl")).sort();
  return files.flatMap((n) => counted(String(c.io.read(join(dir, n)) ?? "").split("\n").filter(Boolean).map(parsed).filter(Boolean)));
}

const opportunityFile = (c, id) => join(c.paths.opportunities, `${id}.json`);

const opportunityNames = (c) => c.io.list(c.paths.opportunities).filter((n) => n.endsWith(".json")).sort();

const opportunityApi = (c) => ({
  opportunities: () => opportunityNames(c).map((n) => opportunityIn(c, join(c.paths.opportunities, n))).filter(Boolean),
  opportunity: (id) => opportunityIn(c, opportunityFile(c, id)),
  // Of one look, as src/store/fact-room.mjs says why.
  damagedOpportunity: (id) => ((text) => !blank(text) && gapIn(text, id) === null)(c.io.read(opportunityFile(c, id))),
  legible: { opportunities: () => opportunityNames(c).map((n) => legibleIn(c, n)).filter(Boolean), opportunity: (id) => legibleIn(c, `${id}.json`) },
  saveOpportunity: (doc) => savedOpportunity(c, opportunityFile(c, doc.id), doc),
  removeOpportunity: (id) => c.io.removeFile(opportunityFile(c, id)),
  vocabularyDir: () => c.paths.vocabulary,
});

// One this engine cannot read is refused, and never written over; one with nothing in it (src/store/atomic.mjs) is no gap,
// and nothing that could be written over.
function opportunityIn(c, file) {
  if (blank(c.io.read(file))) return null;
  const doc = readState(c.io, file, {}, OPPORTUNITY_SCHEMA);
  return doc.id && !doc.unreadable ? doc : null;
}

// The same room (`legible`) for whoever is about much else than its gaps, and whom one damaged file may not stop: a
// transfer. There one is what every other record of this store is that nobody can read -- said, and left as it is.
function legibleIn(c, name) {
  const file = join(c.paths.opportunities, name);
  const text = c.io.read(file);
  const gap = gapIn(text, basename(name, ".json"));
  if (!gap && !blank(text)) unreadable(c.io, file, text, { kind: "gap", say: `${name} is not a gap this engine can read — it is left exactly as it is` });
  return gap;
}

const gapIn = (text, id) => ((doc) => (doc?.schema === OPPORTUNITY_SCHEMA && doc.id === id && Array.isArray(doc.needs) && doc.needs.every(isObject) ? doc : null))(parsed(text));

function savedOpportunity(c, file, doc) {
  if (c.io.exists(file) && blank(c.io.read(file))) c.io.removeFile(file);
  return writeState(c.io, file, doc, OPPORTUNITY_SCHEMA);
}

function parsed(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function checkedModel(verdict) {
  if (verdict.why) throw new Refused(verdict.why);
  return verdict;
}

function checkedWrite(c, model) {
  readModel(c);
  return writeAtomic(c.paths.model, `${JSON.stringify(model, null, 2)}\n`, c.io);
}
