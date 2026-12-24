// A `.orbit` PACKAGE: one JSON document, written one way.
//
//   format · formatVersion       what this is, and which shape of it
//   packageId · createdAt · engine   its content's own id, when and by which engine it was made
//   project                      who it is about, in words another machine can check (src/project/identity.mjs)
//   selection                    what was asked for
//   categories.<name>            { schemaVersion, entries: [{ id, digest, value, origin }] }, in id order
//   manifest                     how many of each, what the destination has to provide itself, what stayed behind and why
//   integrity                    the digests -- and, said outright, that it is neither encrypted nor signed
//
// TWO digests, because "the same knowledge" and "the same file" are two questions. The CONTENT digest covers what the
// records say and nothing about when or where they were read, so exporting twice, or exporting what was imported, gives
// one id. The FILE digest covers every byte but itself, so nothing in the file -- provenance included -- can be edited
// after it was made and still open.
//
// Neither says who made it. Anybody can compute both, so a package that opens is WHOLE, never trusted: everything in it
// is a candidate, and its owner decides here, by its own rules, what each record is worth.
import { constraintFindings, missingFindings } from "../constraints.mjs";
import { canonicalJson, sha } from "../hash.mjs";
import { PACKAGE_ID, byId, present } from "../portable.mjs";
import { asWritten, documentOf, refused, speaksAsOrbit, textOf, unprintable, unsafePath, written } from "./guard.mjs";
import { FORMAT, FORMAT_VERSION, LIMITS } from "./vocab.mjs";

const HEX64 = "^[0-9a-f]{64}$";
const KEY = "^repo-[0-9a-f]{64}$";
const COMMIT = "^[0-9a-f]{7,64}$";
const MOMENT = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$";
const VERSION = "^\\d+\\.\\d+\\.\\d+$";
const CATEGORY = "^[a-z][a-z-]{1,31}$";
const CAPABILITY = "^[a-z0-9][a-z0-9._-]{0,127}$";
// A playbook by its id, or by its pin.
const PLAYBOOK = "^[a-z0-9][a-z0-9.:-]{0,127}$";
// How a record stood on the machine that sent it: how sure its own sessions were of it, or that it was still a draft
// there. Told to a reader, and counted by nobody.
const STOOD = ["certain", "possible", "contested", "draft"];

// ---- making one --------------------------------------------------------------------------------------------------

// What a record says about its own reading is kept where this format has the words for it, and left out where it has
// not: an odd date in one old record is no reason to lose the record, and a file is never written that would not open.
export const entryOf = (id, value, origin = {}) => ({ id, digest: digestOf(value), value, origin: { ...worded(origin), ...(origin.scopes ? { scopes: fingerprints(origin.scopes) } : {}) } });

const worded = (origin) => Object.fromEntries(Object.entries(origin).filter(([k, v]) => Object.hasOwn(TABLES.origin, k) && ![constraintFindings, listFindings].some((ask) => ask(TABLES.origin, { [k]: v }, k).length)));

const fingerprints = (scopes) => Object.fromEntries(Object.entries(scopes).filter(([path, hash]) => !unsafePath(path) && HASH.test(String(hash))));

export const digestOf = (value) => sha(canonicalJson(value));

// `parts` is { project, selection, categories: { name: { schemaVersion, entries } }, requires, excluded, createdAt, engine }.
export function sealed(parts) {
  const categories = Object.fromEntries(Object.entries(parts.categories).map(([name, c]) => [name, { schemaVersion: c.schemaVersion, entries: [...c.entries].sort(byId) }]));
  const contentDigest = contentDigestOf(categories);
  const doc = { format: FORMAT, formatVersion: FORMAT_VERSION, packageId: packageIdOf(contentDigest), createdAt: parts.createdAt, engine: parts.engine, project: present(parts.project), selection: parts.selection, categories, manifest: { counts: countsOf(categories), requires: parts.requires ?? [], excluded: parts.excluded ?? [] }, integrity: { algorithm: "sha256", contentDigest, encryption: "none", signature: "none" } };
  return { ...doc, integrity: { ...doc.integrity, fileDigest: fileDigestOf(doc) } };
}

export const packageText = written;

const packageIdOf = (contentDigest) => `pkg-${contentDigest.slice(0, 12)}`;

const countsOf = (categories) => Object.fromEntries(Object.entries(categories).map(([name, c]) => [name, c.entries.length]));

const contentDigestOf = (categories) => sha(canonicalJson(Object.entries(categories).map(([name, c]) => [name, c.schemaVersion, c.entries.map((e) => [e.id, e.digest])]).sort((a, b) => (a[0] < b[0] ? -1 : 1))));

const fileDigestOf = (doc) => sha(canonicalJson({ ...doc, integrity: { ...doc.integrity, fileDigest: undefined } }));

// ---- opening one -------------------------------------------------------------------------------------------------

export const openPackage = (io, file) => opened(textOf(io, file));

export function opened(text) {
  const doc = documentOf(text);
  held(doc, FORMAT_RULES);
  asWritten(doc, text);
  held(doc, RULES);
  return doc;
}

// The first rule that fails decides, and nothing after it is asked: each rule may rely on what the ones before it
// established. It says every place it failed, up to a handful -- past that the file is not one to repair by hand.
const SAID = 5;

function held(doc, rules) {
  for (const rule of rules) heldTo(rule, rule.findings(doc));
}

function heldTo(rule, says) {
  if (!says.length) return;
  throw refused(rule.code, `${rule.lead}: ${says.slice(0, SAID).join(" · ")}${says.length > SAID ? ` · and ${says.length - SAID} more` : ""}`);
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

const FORMAT_RULES = [
  { code: "PACKAGE_FORMAT", lead: "this is not an Orbit transfer package", findings: (d) => (isObject(d) && d.format === FORMAT ? [] : ["it does not say it is one"]) },
  { code: "PACKAGE_VERSION", lead: "this engine cannot read this package", findings: (d) => (d.formatVersion === FORMAT_VERSION ? [] : [`it reads format ${FORMAT_VERSION}, and the package says it is another`]) },
];

// Every table of the document, held whole: what it must have, what each field may be, and nothing it does not name.
const TABLES = {
  package: { format: { type: "string" }, formatVersion: { type: "integer" }, packageId: { type: "string", pattern: PACKAGE_ID }, createdAt: { type: "string", pattern: MOMENT }, engine: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]{1,32})?$" }, project: { type: "object" }, selection: { type: "object" }, categories: { type: "object" }, manifest: { type: "object" }, integrity: { type: "object" } },
  project: { bound: { type: "string", pattern: KEY }, remote: { type: "string", pattern: KEY }, lineage: { type: "array", each: COMMIT }, commit: { type: "string", pattern: COMMIT }, branch: { type: "string", pattern: "^[^\\u0000-\\u001f\\u007f]{1,255}$" } },
  selection: { only: { type: "array", each: CATEGORY }, skills: { type: "array", each: PLAYBOOK }, provides: { type: "array", each: CAPABILITY }, dependencies: { type: "boolean" }, drafts: { type: "boolean" } },
  category: { schemaVersion: { type: "integer", minimum: 1 }, entries: { type: "array" } },
  entry: { id: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,127}$" }, digest: { type: "string", pattern: HEX64 }, value: { type: "object" }, origin: { type: "object" } },
  origin: { stood: { enum: STOOD }, commit: { type: "string", pattern: COMMIT }, at: { type: "string", pattern: MOMENT }, scopes: { type: "object" }, version: { type: "string", pattern: VERSION }, lineage: { type: "array", each: HEX64 }, via: { type: "string", pattern: PACKAGE_ID } },
  manifest: { counts: { type: "object" }, requires: { type: "array" }, excluded: { type: "array" } },
  requires: { capability: { type: "string", pattern: CAPABILITY }, by: { type: "array", minItems: 1, each: CATEGORY }, count: { type: "integer", minimum: 1 } },
  excluded: { category: { type: "string", pattern: CATEGORY }, reason: { type: "string", pattern: "^[a-z][a-z-]{1,47}$" }, count: { type: "integer", minimum: 1 } },
  integrity: { algorithm: { enum: ["sha256"] }, contentDigest: { type: "string", pattern: HEX64 }, fileDigest: { type: "string", pattern: HEX64 }, encryption: { enum: ["none"] }, signature: { enum: ["none"] } },
};

const OPTIONAL = Object.fromEntries(["project", "selection", "origin"].map((name) => [name, Object.keys(TABLES[name])]));

function tableFindings(name, record, where) {
  if (!isObject(record)) return [`${where} is not an object`];
  const table = TABLES[name];
  const strangers = Object.keys(record).filter((k) => !Object.hasOwn(table, k)).length;
  const required = Object.keys(table).filter((k) => !(OPTIONAL[name] ?? []).includes(k));
  return [...missingFindings(required, record, where), ...constraintFindings(table, record, where), ...listFindings(table, record, where), ...(strangers ? [`${where}: ${strangers} field(s) this format does not have`] : [])];
}

// `each` is what every entry of a list looks like, which is this format's own to ask: the shared rules ask an entry's type.
const listFindings = (table, record, where) => Object.entries(record).filter(([k, v]) => table[k]?.each && Array.isArray(v) && !allLike(v, new RegExp(table[k].each))).map(([k]) => `${where}: an entry of ${k} is not in the shape this format has`);

const allLike = (list, re) => list.every((x) => typeof x === "string" && re.test(x));

const categoriesOf = (doc) => Object.entries(isObject(doc.categories) ? doc.categories : {});

const entriesOf = (doc) => categoriesOf(doc).flatMap(([name, c]) => (Array.isArray(c?.entries) ? c.entries : []).map((e, i) => ({ e, where: `${name} entry ${i + 1}` })));

const envelopeFindings = (doc) => [...tableFindings("package", doc, "the package"), ...["project", "selection", "manifest", "integrity"].flatMap((part) => tableFindings(part, doc[part], part)), ...(unsaid(doc.project?.branch) ? ["project: its branch holds what a reader would not see, or see as something else"] : [])];

// A branch is called whatever somebody called it, and is shown as anything a record says is, so it is held to the same.
export const unsaid = (branch) => unprintable(branch) || speaksAsOrbit(branch);

const rowFindings = (doc) => ["requires", "excluded"].flatMap((part) => doc.manifest[part].flatMap((row, i) => tableFindings(part, row, `manifest.${part} ${i + 1}`)));

const categoryFindings = (doc) => categoriesOf(doc).flatMap(([name, c], i) => (new RegExp(CATEGORY).test(name) ? tableFindings("category", c, name) : [`category ${i + 1} has no name this format allows`]));

export const entryFindings = (e, where = "record") => [...tableFindings("entry", e, where), ...(isObject(e?.origin) ? tableFindings("origin", e.origin, `${where}, its origin`) : [])];

// Strictly ascending, so an id is there once and one content has one order.
const orderFindings = (doc) => categoriesOf(doc).flatMap(([name, c]) => c.entries.flatMap((e, i) => (i > 0 && c.entries[i - 1].id >= e.id ? [`${name} entry ${i + 1} is repeated or out of order`] : [])));

// In bytes, as a file is: a letter of most of the world's languages takes two or three of them.
export const oversized = (entry) => Buffer.byteLength(canonicalJson(entry)) > LIMITS.entryBytes;

const manyFindings = (doc) => (categoriesOf(doc).length > LIMITS.categories ? [`it holds more than ${LIMITS.categories} categories`] : []);

const sizeFindings = (doc) => ((all) => (all.length > LIMITS.entries ? [`it holds more than ${LIMITS.entries} records`] : all.filter(({ e }) => oversized(e)).map(({ where }) => `${where} is larger than one record may be`)))(entriesOf(doc));

const HASH = new RegExp(HEX64);

const scopeFindings = (doc) => entriesOf(doc).flatMap(({ e, where }) => Object.entries(e.origin.scopes ?? {}).filter(([p, h]) => unsafePath(p) || !HASH.test(String(h))).map(() => `${where} names a scope that is not a repository path and its digest`));

const digestFindings = (doc) => [
  ...entriesOf(doc).filter(({ e }) => digestOf(e.value) !== e.digest).map(({ where }) => `${where} is not what its digest was taken over`),
  ...(contentDigestOf(doc.categories) === doc.integrity.contentDigest ? [] : ["its records are not the ones its content digest was taken over"]),
  ...(packageIdOf(doc.integrity.contentDigest) === doc.packageId ? [] : ["its id is not its content's"]),
  ...(fileDigestOf(doc) === doc.integrity.fileDigest ? [] : ["it was changed after it was made"]),
];

const manifestFindings = (doc) => [
  ...(canonicalJson(doc.manifest.counts) === canonicalJson(countsOf(doc.categories)) ? [] : ["its manifest counts other records than it holds"]),
  ...(doc.manifest.requires.every((r) => r.by.every((name) => Object.hasOwn(doc.categories, name))) ? [] : ["its manifest says a category it does not hold needs something"]),
];

const RULES = [
  { code: "PACKAGE_SHAPE", lead: "the package is not in the shape this format has", findings: envelopeFindings },
  { code: "PACKAGE_TOO_LARGE", lead: "the package is larger than this engine reads", findings: manyFindings },
  { code: "PACKAGE_SHAPE", lead: "the package is not in the shape this format has", findings: rowFindings },
  { code: "PACKAGE_SHAPE", lead: "the package is not in the shape this format has", findings: categoryFindings },
  { code: "PACKAGE_TOO_LARGE", lead: "the package is larger than this engine reads", findings: sizeFindings },
  { code: "PACKAGE_SHAPE", lead: "the package is not in the shape this format has", findings: (doc) => entriesOf(doc).flatMap(({ e, where }) => entryFindings(e, where)) },
  { code: "PACKAGE_ORDER", lead: "the package lists its records wrongly", findings: orderFindings },
  { code: "PACKAGE_DIGEST", lead: "the package is not whole", findings: digestFindings },
  { code: "PACKAGE_MANIFEST", lead: "the package's manifest is wrong", findings: manifestFindings },
  { code: "PACKAGE_PATH", lead: "the package names a path outside the repository", findings: scopeFindings },
];
