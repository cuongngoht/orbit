// The generated PLAYBOOKS' side of a transfer (0.7.0, ADR 0066): which of them may leave this machine, and what one that
// arrives is worth here. src/transfer/ carries them and decides neither.
//
// A playbook is INSTRUCTIONS, so what travels is its text and what its manifest says it is -- and nothing a machine or a
// person gave it: no registration, no status, no task, no campaign, no approval, no run. The text is never masked and
// never mended on the way: it goes as it is, or it stays.
//
// One that arrives is held, before anything else, to the whole contract a draft written here is held to (validate.mjs),
// and by the same rules: there is no second list. What breaks the contract by what the playbook SAYS is invalid on every
// machine. What breaks it because of what THIS machine is -- an engine it was not drafted for, a need nothing here meets
// -- is said for what it is, and a need is no reason to leave it out.
//
// It lands as the DRAFT of its id, marked with the package it came in, and as nothing more: offered to nobody and run by
// nobody. A workflow that needs it registers it, through the contract again, and then it waits for a person
// (lifecycle.mjs importDraft, policy.mjs activationOf).
import { Refused } from "../errors.mjs";
import { MANY, breaks, imagesOf, listed, present, remembered, revisionOf } from "../portable.mjs";
import { arrivingDraft, draftOf, idFor, importDraft, keptOf, listOf, pinned, putBackDraft, puttable, registeredAt, settleDrafts } from "./lifecycle.mjs";
import { CAPABILITY, FIELDS, STAMPED, arrivedIn, manifestFindings } from "./manifest.mjs";
import { readinessOf, unmetOf } from "./readiness.mjs";
import { digestOf, filesIn } from "./store.mjs";
import { validateSkill } from "./validate.mjs";
import { LIMITS, MANIFEST, SKILL_FILE, SUCCESSION } from "./vocab.mjs";

// store   createGeneratedSkills(storeRoot, io)
// deps    () -> what validation holds a draft against here (skills/orbit-help/factory.mjs depsOf)
// values  () -> the automation settings in effect
export function playbookTransfer({ store, deps, values }) {
  const c = { store, values, ...contractsOf(deps) };
  return { category: "skills", title: "Generated playbooks", schemaVersion: 1, projectFree: true, next: () => NEXT, reasons: REASONS, idOf, list: (asked = {}) => kept(c, asked), ...leaving, ...arriving(c) };
}

const NEXT = { run: "node <engine>/cli/skill-factory.mjs drafts", says: "lists the drafts; none is offered or run until a workflow registers it and a person activates it" };

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

const parsed = (text) => {
  try { return JSON.parse(text); }
  catch { return null; }
};

// The contract asked two ways. As it stands HERE: the resolver, the shipped names, this engine's version -- each asked
// once, however many playbooks a package holds. And as it stands ANYWHERE: every need taken as met, which is what a
// playbook is held to by what it says alone.
const MET = { outcome: "provided", provider: { kind: "capability", ownership: "project" } };

function contractsOf(deps) {
  const here = remembered(() => ((d) => ({ ...d, toolsOf: remembered(d.toolsOf), resolve: remembered(d.resolve) }))(deps()));
  return { here, anywhere: remembered(() => ({ ...here(), resolve: () => MET })) };
}

// A playbook is known by the first thing it provides, the way the factory names a draft: a workflow looks for it there.
const idOf = (value) => idFor([value?.manifest?.provides ?? []].flat()[0]);

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  archived: "was archived by a person here",
  quarantined: "has files that changed after they were verified",
  "switched-off": "was switched off by a person here",
  broken: "cannot be read as a playbook",
  successor: "is a successor still being evaluated, and nobody has chosen it",
  "task-scoped": "was written for one task of this machine",
  draft: "is a draft nobody has verified — `--drafts` takes drafts too, and the package says that is what they are",
};

const OFF = ["disabled", "retired"];

// `x` is { archived, quarantined, status, value, successor, draft }, whichever of them its place gives it.
const STAYS = [
  { reason: "archived", when: (x) => x.archived === true },
  { reason: "quarantined", when: (x) => x.quarantined === true },
  { reason: "switched-off", when: (x) => OFF.includes(x.status) },
  { reason: "broken", when: (x) => x.value === null },
  { reason: "successor", when: (x) => x.successor === true },
  { reason: "task-scoped", when: (x) => x.value.manifest.scope === "task" },
  { reason: "draft", when: (x, asked) => x.draft === true && asked.drafts !== true },
];

// What a registration, a workflow and an improvement campaign wrote on a manifest. All of it is about the machine it was
// written on, and the digest of a playbook counts none of it (store.mjs STAMPED_KEYS).
const LOCAL = new Set([...STAMPED, ...SUCCESSION, "sourceTask", "importedFrom"]);

const manifestIn = (files) => parsed(files.find((f) => f.name === MANIFEST)?.text ?? "null");

const said = (manifest) => Object.fromEntries(Object.entries(manifest).filter(([k]) => !LOCAL.has(k)));

// The files of a playbook as a package carries them, or null when no package could: something among them that is no plain
// file, or a manifest nobody can read.
const valueOf = (files) => ((m) => (isObject(m) && files.every((f) => f.kind === "file") ? { manifest: said(m), files: files.filter((f) => f.name !== MANIFEST).map(({ name, text }) => ({ name, text })) } : null))(manifestIn(files));

// What a request can mean, in the order one of an id is chosen over another: what is registered, then a draft of it, then
// a version kept beside it that was asked for by its pin.
const kept = (c, asked) => ((rows) => [...rows.map((r) => registeredRow(c, r, asked)), ...c.store.drafts().map((id) => draftRow(c, id, asked)), ...pinsOf(asked, rows).map((pin) => pinRow(c, pin, asked)).filter(Boolean)])(listOf(c.store));

const row = (x, asked) => ({ id: x.id, value: x.value, origin: x.origin, reason: STAYS.find((s) => s.when(x, asked))?.reason ?? null });

const registeredRow = (c, r, asked) => row({ ...r, value: valueOf(filesIn(c.store.io, c.store.dirOf(r.id))), origin: present({ at: r.at, version: r.version, lineage: lineageOf(c, r.id, r), via: r.importedFrom }) }, asked);

const draftRow = (c, id, asked) => ((files) => ((m) => row({ id, draft: true, value: valueOf(files), successor: Boolean(m?.successorOf), origin: present({ stood: "draft", lineage: lineageOf(c, id, null), via: arrivedIn(m) }) }, asked))(manifestIn(files)))(filesIn(c.store.io, c.store.draftDir(id)));

const pinsOf = (asked, rows) => (asked.skills ?? []).filter((ref) => ref.includes(":") && !rows.some((r) => r.pin === ref));

// A version a task here once pinned can still be sent on by its pin, while a person still lets its playbook run.
function pinRow(c, pin, asked) {
  const at = pinned(c.store, pin);
  if (!at) return null;
  const [files, mine] = [filesIn(c.store.io, at.dir), listOf(c.store).find((r) => r.id === at.id)];
  const m = manifestIn(files);
  return row({ id: at.id, archived: mine?.archived, status: mine?.status, quarantined: digestOf(files) !== m.digest, successor: at.status === "candidate", value: valueOf(files), origin: present({ at: m.verifiedAt, version: m.version, lineage: lineageOf(c, at.id, m), via: arrivedIn(m) }) }, asked);
}

// The versions this one came after: what tells the machine it arrives at that it holds an earlier one, and not another.
// Never one that is only being evaluated, and never more than a reader has a use for.
const MOST_VERSIONS = 64;

const byVersion = (a, b) => a.version.localeCompare(b.version, undefined, { numeric: true });

function lineageOf(c, id, of) {
  const [registered] = c.store.registry().filter((r) => r.id === id);
  const all = [...keptOf(c.store, id).filter((v) => v.status !== "candidate"), ...(registered ? [registered] : [])].sort(byVersion);
  const before = all.filter((v) => v.digest !== of?.digest && (!of || byVersion(v, of) < 0));
  return before.length ? [...new Set(before.map((v) => v.digest))].slice(-MOST_VERSIONS) : undefined;
}

const capability = (id) => ({ kind: "capability", id });

const leaving = {
  select: (rows, asked = {}) => chosen(rows, asked),
  serialize: ({ id, value, origin }) => ({ id, value, origin }),
  label: ({ manifest: m }) => `${m.id} — provides ${listed(m.provides)}`,
  paths: () => [],
  // Its documents are documents; everything else about it is shown a line at a time.
  lines: ({ manifest, files }) => [manifest, files.map((f) => f.name)],
  needs: ({ manifest: m }) => [...m.needs.map(capability), ...(m.optional ?? []).map((id) => ({ ...capability(id), optional: true }))],
  offers: ({ manifest: m }) => m.provides.map(capability),
};

// ---- which ones were asked for -------------------------------------------------------------------------------------
//
// Asked of what is kept here and, on arrival, of what a package holds -- before anybody has looked at whether its records
// are playbooks at all. So nothing here takes a record's shape for granted.
const provided = (x) => [x.value?.manifest?.provides ?? []].flat();

const pinOf = (x) => ((files) => `${x.id}:${x.origin?.version}:${digestOf(files).slice(0, 8)}`)(arrived(x.value).files);

const quietly = (fn) => {
  try { return fn(); }
  catch { return null; }
};

const called = (x, ref) => x.id === ref || (ref.includes(":") && quietly(() => pinOf(x)) === ref);

const REF = /^[a-z0-9][a-z0-9-]{1,47}(:\d+\.\d+\.\d+:[0-9a-f]{8})?$/;

const ASKED_BY = [
  { field: "skills", says: "called", shape: REF, meets: called, has: (x) => [x.id], there: "the ones there are" },
  { field: "provides", says: "that provides", shape: CAPABILITY, meets: (x, cap) => provided(x).includes(cap), has: provided, there: "what the ones there are provide" },
];

function chosen(rows, asked) {
  const ways = ASKED_BY.filter((way) => asked[way.field]);
  if (!ways.length) return rows;
  ways.forEach((way) => allKnown(rows, way, asked[way.field]));
  return rows.filter((x) => ways.some((way) => asked[way.field].some((word) => way.meets(x, word))));
}

// A name nobody here goes by is refused rather than answered with nothing: somebody asked for a playbook, and would
// carry away a file without it. What there is, is said with it: a package's playbooks are in no list of this project's.
function allKnown(rows, way, words) {
  const unknown = words.filter((word) => !rows.some((x) => way.meets(x, word)));
  if (unknown.length) throw Object.assign(new Refused(`there is no playbook ${way.says} ${listed(unknown.map((word) => (way.shape.test(word) ? word : "that")))} — ${thereIs(rows, way)}`), { code: "SKILL_UNKNOWN" });
}

const thereIs = (rows, way) => ((known) => (known.length ? `${way.there}: ${listed(known, MANY)}` : "there is none at all"))([...new Set(rows.flatMap(way.has))].filter((word) => way.shape.test(word)));

// ---- what a package may say about one --------------------------------------------------------------------------------

const arrived = (value, from) => arrivingDraft({ manifest: value.manifest, files: value.files, from });

const bytes = (text) => Buffer.byteLength(text);

const candidateOf = (id, value) => ({ id, files: arrived(value).files.map((f) => ({ ...f, bytes: bytes(f.text) })) });

const only = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const isFile = (f) => only(f, ["name", "text"]) && typeof f.name === "string" && typeof f.text === "string";

// Names another system gives to its devices, whatever follows the dot: a file called one cannot be written there.
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

const ordered = (names) => names.every((n, i) => i === 0 || names[i - 1] < n);

const SHAPE = [
  { says: "it is not a playbook: a manifest and its files, and nothing beside them", broken: (v) => !only(v, ["manifest", "files"]) || !isObject(v.manifest) || !Array.isArray(v.files) || !v.files.every(isFile) },
  { says: "it is larger than a playbook may be", broken: (v) => v.files.length > LIMITS.references + 2 || v.files.reduce((n, f) => n + bytes(f.text), 0) > LIMITS.totalBytes },
  { says: "it brings a file no playbook has: a .md name or workflow.json, and no directory", broken: (v) => v.files.some((f) => !puttable(f.name) || DEVICE.test(f.name)) },
  { says: "it lists its files wrongly: SKILL.md is missing, or a name is repeated or out of order", broken: (v) => !v.files.some((f) => f.name === SKILL_FILE) || !ordered(v.files.map((f) => f.name)) || new Set(v.files.map((f) => f.name.toLowerCase())).size !== v.files.length },
  { says: "it says what only the machine that registers a playbook may say", broken: (v) => Object.keys(v.manifest).some((k) => LOCAL.has(k)) },
  { says: "it was written for one task of another machine", broken: (v) => v.manifest.scope === "task" },
];

// What a rule of the contract is about, for a reader who has only its id: never the finding's own sentence, which quotes
// what it found. Of several that broke, the one said is the first in this order; a rule with no words here is still named.
const MEANS = {
  SF_INJECTION: "it holds text that tries to override a host's instructions or a gate",
  SF_SECRET: "it holds a value shaped like a credential",
  SF_HIDDEN_CHARS: "it holds characters a reader would not see",
  SF_SCRIPT_BLOCK: "it holds a block of something other than the Orbit commands a playbook may run",
  SF_COMMAND_NOT_ALLOWED: "it tells a host to run what no playbook may",
  SF_COMMAND_PERSON_ONLY: "it takes a decision that is a person's",
  SF_TOOLS_WIDER: "it asks for more tools than a playbook may have",
  SF_TOOLS_WILDCARD: "it asks for tools by a wildcard",
  SF_TOOLS_UNDECLARED: "its text asks for tools its manifest does not declare",
  SF_BOUND_TO_RECORD: "it names one task's own records",
  SF_ENGINE_RANGE: "it was drafted for another version of Orbit than this one",
  SF_ID_SHIPPED: "it has the name of a skill Orbit ships",
  SF_PROVIDES_SHIPPED: "it would provide what Orbit itself provides",
};

// Every rule about a step of a workflow, and what it says of a playbook that held to all the others before it came.
const OF_A_STEP = /^WF_/;
const amiss = (ids) => `a step of its workflow asks a capability that something here provides, and in a way no workflow may use (${listed([...new Set(ids)])})`;

// What keeps a draft from holding here, in words, or null. That nothing here meets a need of its is no such thing: where
// each need stands is said of each, and what a person does about it (./readiness.mjs).
const brokenBy = (found, ids = found.filter((id) => id !== "SF_NEED_UNPROVIDED")) => (ids.length ? (ids.every((id) => OF_A_STEP.test(id)) ? amiss : meant)(ids) : null);

const meant = (ids) => ((all) => `${MEANS[Object.keys(MEANS).find((id) => all.includes(id))] ?? "it does not hold to the contract every playbook is held to"} (${listed(all, 5)})`)([...new Set(ids)]);

// Broken by what THIS engine is, whatever machine it runs on.
const ENGINE = ["SF_ENGINE_RANGE", "SF_ID_SHIPPED", "SF_PROVIDES_SHIPPED"];

// In order, and the first that fails is all that is said: each group is what makes the next one worth asking, and what
// they cost is bounded by the sizes asked for before anything is read closely.
function faults(c, { id, value }) {
  const broken = SHAPE.find((s) => s.broken(value));
  if (broken) return [broken.says];
  const manifest = breaks("a playbook's manifest", manifestFindings(value.manifest).map((f) => f.says), FIELDS);
  return manifest.length ? manifest : contractFaults(validateSkill(candidateOf(id, value), c.anywhere()).findings.map((f) => f.id).filter((x) => !ENGINE.includes(x)));
}

const contractFaults = (ids) => (ids.length ? [meant(ids)] : []);

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (c) => ({
  validate: (entry) => faults(c, entry),
  has: (id) => c.store.drafts().includes(id) || listOf(c.store).some((r) => r.id === id && !r.archived),
  compare: (entries, doc) => ((w) => entries.map((e) => rowOf(c, e, w)))(worldOf(c, entries, doc)),
  plan: (r, action, asked = {}) => (asked.reuse && !r.holds ? "another project's playbook comes in only when it holds to the whole contract here, and everything it needs is provided" : DECLINES[action]?.(r) ?? null),
  apply: (steps, by) => steps.map((s) => importDraft(c.store, s.id, { manifest: s.value.manifest, files: s.value.files, from: by.package, before: s.before, registered: s.registered }, by.still)),
  recover: () => settleDrafts(c.store),
  images: (ids) => (settleDrafts(c.store), imagesOf(ids, (id) => draftOf(c.store, id))),
  verify: (steps, by) => steps.map((s) => ((now) => ({ id: s.id, revision: now, stands: now === revisionOf(arrived(s.value, by.package)) }))(revisionOf(draftOf(c.store, s.id)))),
  revert: (steps, by) => steps.map((s) => reverted(c, s, by)),
  report: (ids) => ids.map((id) => reported(c, id)).filter(Boolean),
});

// Whether anything here keeps a draft from ever becoming more than one.
const POLICY = [
  { when: (v) => v.skillFactory.maxSkillsPerTask < 1, says: "a person here lets no workflow draft a playbook (skillFactory.maxSkillsPerTask), so nothing could ever register it" },
  { when: (v) => v.skillFactory.scope === "task", says: "a person here keeps every playbook to the task that drafted it (skillFactory.scope)" },
];

// One look at the room and one at the settings, whatever the number of playbooks.
const worldOf = (c, entries, doc) => ({ rows: new Map(listOf(c.store).map((r) => [r.id, r])), policy: POLICY.find((p) => p.when(c.values())) ?? null, offered: offeredIn(entries, doc) });

// Who else provides a capability: a playbook this import brings, or else one the package holds and nobody asked for.
function offeredIn(entries, doc) {
  const offers = (list, comes) => list.flatMap((e) => provided(e).map((cap) => [cap, { id: e.id, comes }]));
  const offered = new Map([...offers(doc?.categories?.skills?.entries ?? [], false), ...offers(entries, true)]);
  return (id) => (cap) => ((other) => (other && other.id !== id ? other : null))(offered.get(cap));
}

// Everything about one of them that decides what it is here.
function factsOf(c, e, w) {
  const [registered, draft, files] = [w.rows.get(e.id) ?? null, draftOf(c.store, e.id), candidateOf(e.id, e.value)];
  const found = validateSkill(files, c.here()).findings.map((f) => f.id);
  const standing = registered && !registered.archived ? registered : null;
  return { e, w, draft, standing, digest: digestOf(files.files), here: hereOf(draft, standing), kept: keptOf(c.store, e.id), found, readiness: readinessOf(e.value.manifest, { answer: c.here().resolve, offered: w.offered(e.id), registered: standing !== null }) };
}

// What a newcomer is compared with: the draft, which is what an import writes, or what is registered. Files that changed
// after they were verified are nobody's version of anything.
const hereOf = (draft, standing) => (draft ? { digest: digestOf(draft.files), imported: arrivedIn(manifestIn(draft.files)) !== null } : standing && { digest: standing.quarantined ? null : standing.digest, imported: false });

const same = (x) => x.here?.digest === x.digest || (x.standing?.digest === x.digest && !x.standing.quarantined);

// In order: whether it could ever run here, whether a person here has already said no, whether it is here already -- and
// only then what two versions of one playbook are to each other.
const WEIGHED = [
  { state: "INCOMPATIBLE", when: (x) => x.found.some((id) => ENGINE.includes(id)), says: (x) => meant(x.found.filter((id) => ENGINE.includes(id))) },
  { state: "POLICY_BLOCKED", when: (x) => x.w.policy !== null, says: (x) => x.w.policy.says },
  { state: "LOCAL_NEWER", when: (x) => OFF.includes(x.standing?.status), says: () => "a person here switched it off, and that stands — archived in Orbit Control, it would make room for this one" },
  { state: "IDENTICAL", when: same, says: (x) => (x.standing?.digest === x.digest ? `already registered here (${x.standing.status})` : "already here, as a draft") },
  { state: "LOCAL_NEWER", when: (x) => x.kept.some((v) => v.digest === x.digest), says: () => "this project has had this very version, and moved on from it" },
  { state: "INCOMING_NEWER", when: (x) => (x.e.origin.lineage ?? []).includes(x.here?.digest), says: () => "by its own account it came after the version that is here" },
  { state: "CONFLICT", when: (x) => x.standing?.quarantined === true && !x.draft, says: () => "its files here changed after they were verified, so nothing here can be compared with it" },
  { state: "CONFLICT", when: (x) => x.here, says: (x) => (x.draft ? "another draft of it stands here" : "another version of it is registered here, and neither came from the other") },
  { state: "MISSING_DEPENDENCY", when: (x) => unmetOf(x.readiness.dependencies).length > 0, says: (x) => `it needs ${listed(unmetOf(x.readiness.dependencies).map((d) => `${d.capability} (${d.stands})`))}` },
  { state: "MISSING_DEPENDENCY", when: (x) => x.found.length > 0, says: (x) => amiss(x.found) },
  { state: "NEW", when: () => true, says: () => "nothing like it is here, and it holds to the contract here" },
];

function rowOf(c, e, w) {
  const x = factsOf(c, e, w);
  const weighed = WEIGHED.find((r) => r.when(x));
  return { id: e.id, state: weighed.state, says: weighed.says(x), before: revisionOf(x.draft), registered: registeredAt(c.store, e.id), draft: x.draft !== null, imported: x.here?.imported === true, holds: x.found.length === 0, stood: e.origin.stood ?? null, readiness: x.readiness };
}

// What this room will not do about one, and why. Nothing any strategy asks for touches a playbook that is registered.
const BESIDE = "`--strategy=merge` puts the package's beside it as a draft, which changes nothing that runs";

const DECLINES = {
  refresh: (r) => (r.draft ? (r.imported ? null : "the draft here was written here, and an import does not take its place") : `what is here is registered, and an import never changes that — ${BESIDE}`),
  unite: (r) => (r.draft ? "a draft of it already stands here, and one playbook has one draft" : null),
  replace: (r) => (r.draft ? null : `a registered playbook is never replaced by an import — ${BESIDE}`),
};

// ---- taking one back, and what stands ----------------------------------------------------------------------------------

// A draft of this package's that has been registered since is this project's now, wherever that version is kept: what is
// done with it is a person's, in Orbit Control.
const tookIt = (c, id, pkg) => [...c.store.registry().filter((r) => r.id === id), ...keptOf(c.store, id)].some((v) => v.importedFrom === pkg);

function reverted(c, step, by) {
  if (tookIt(c, step.id, by.package)) return { id: step.id, kept: "it was registered here since, so what becomes of it is a person's to say in Orbit Control" };
  return putBackDraft(c.store, step.id, { image: step.image, after: step.after, reverted: step.reverted }, by.still);
}

// The draft as it LANDED, held to the whole contract here once more, and what it waits for. It is one look at it: between
// two, another session may have taken it back.
function reported(c, id) {
  const files = filesIn(c.store.io, c.store.draftDir(id));
  const m = manifestIn(files);
  if (!m || manifestFindings(m).length) return null;
  const found = validateSkill({ id, files }, c.here()).findings.map((f) => f.id);
  return { id, broken: brokenBy(found), ...readinessOf(m, { answer: c.here().resolve, offered: () => null, registered: listOf(c.store).some((r) => r.id === id && !r.archived) }) };
}
