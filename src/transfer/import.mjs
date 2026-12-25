// WHAT ARRIVES: a package looked at, held to its owners' rules, and brought in (0.7.0, ADR 0066).
//
//   inspecting(world, request)   what a file is, who it is about, and what importing it here would come to
//   verifying(world, request)    whether it is whole, and which of its records break a rule of their owner
//   importing(world, request)    one import: what it would do, or -- applied -- what it did
//
// Whose project it is about is asked before anything else (src/transfer/identity.mjs), and a preview is the whole of an
// import but its writes: the same rows, decided by the same code, under an id an apply can be held to.
//
// Two things are a person's to decide, and are asked for at a terminal, where the plan is shown and its id typed back: that
// a project known by another identity is this one, and that the package's word goes over what is here
// (src/protected/authorize.mjs personAct). That asks for a person and proves none -- an agent can make itself a terminal --
// so nothing rests on it: what it lets in is as unverified as the rest, and one rollback takes it back. Everything else is
// anybody's, because nothing an import writes is believed, offered or run for having been imported.
import { personAct } from "../protected/authorize.mjs";
import { accountOf, namedOpen, shownRow, titled, transfersOf } from "./account.mjs";
import { goesOn, heldUpBy, importedBy, unfinished, unfinishedIn, unknown, unplanned, waysOut } from "./apply.mjs";
import { atHome } from "./export.mjs";
import { refused } from "./guard.mjs";
import { aboutOf, couldCross, crossingOf, crossingRefusal, projectOf, wayIn } from "./identity.mjs";
import { insideStore } from "./machine.mjs";
import { openPackage, packageText } from "./package.mjs";
import { overfull, planned, strangeTo, talliedBy, toldOf } from "./plan.mjs";
import { brokenBy, chosenBy } from "./providers.mjs";
import { typedAs } from "./request.mjs";
import { isTransferId } from "./room.mjs";
import { DEFAULT_STRATEGY, PLAINLY, TRANSFER, onlyLooks, strategyRow } from "./vocab.mjs";

// ---- the file ----------------------------------------------------------------------------------------------------------

const received = (world, word) => ((file) => described(world, openPackage(world.files, file), world.files.size(file)))(world.at(word));

function described(world, doc, bytes) {
  const about = aboutOf(world.here, doc);
  return { doc, about, said: { package: { id: doc.packageId, bytes, createdAt: doc.createdAt, engine: doc.engine, integrity: "VALID", ...PLAINLY, counts: doc.manifest.counts }, project: world.here && projectOf(world.here), about, needs: doc.manifest.requires.map((r) => ({ ...r, shipped: world.ships(r.capability) })) } };
}

// ---- looking at it -----------------------------------------------------------------------------------------------------

// With no project here to hold a file to, a look is about the file alone: it says why, and what else it would have said.
const alone = ({ away, stores }, also) => (away ? { away: insideStore(away, stores).message, next: [{ run: null, says: `once that is put right, this also ${also}` }] } : { away: "no Git checkout can be seen here", next: [{ run: null, says: `inside a checkout of its project, this also ${also}` }] });

export async function inspecting(world, request) {
  const x = received(world, request.word);
  return world.here ? beside(world, x, request) : { state: "AWAY", ...x.said, ...alone(world, "compares every record with what is there") };
}

// Compared under the strategy an import has when none is named, and with whatever could ever come in: what it needs first
// is said beside it.
async function beside(world, x, request) {
  const ports = await world.reads();
  const made = madeOver(ports, x.doc, { strategy: DEFAULT_STRATEGY, only: comparable(ports.providers, x, request.asked.only) }, world.here.key);
  const way = wayIn(x.about.match, x.about.project);
  return made.again ? beside(world, x, request) : { state: "LOOKED_AT", ...x.said, unlocks: way.says, ...lookOf(ports, x.doc, made), unfinished: namedOpen(made.open), next: [{ ...request.instead("import", ...way.flags), says: "shows exactly what an import would do, under a plan it can be held to" }] };
}

const named = (provider) => provider.under ?? provider.category;

// The categories asked for that this engine reads, and that could ever come in here.
function comparable(providers, { doc, about }, only = null) {
  const strange = new Set(strangeTo(providers, doc).map((s) => s.category));
  const unread = new Set(providers.filter((p) => strange.has(p.category)).map(named));
  return [...new Set(chosenBy(providers, only).filter((p) => couldCross(about.match, p)).map(named))].filter((name) => !unread.has(name));
}

// What this file brought here before is read first, and what stands here after that, which is the order an import has too: a
// record is in its room before its import is said to be over. Else one that ended in between is over, and what it brought
// still to come.
const madeOver = ({ providers, t, meanwhile }, doc, asked, key) => ({ before: transfersOf(t, doc.packageId), plan: planned(providers, doc, asked, key), ...meanwhile() });

// `whole`: a strategy that writes nothing was asked for to be read, so a reader is shown every row of it.
const lookOf = ({ providers, notes = [] }, doc, { before, plan }) => ({ before, plan: plan.id, strategy: plan.strategy, whole: onlyLooks(plan.strategy), compared: titled(providers, talliedBy(plan.rows)), unread: strangeTo(providers, doc), full: overfull(providers, plan), circles: plan.circles, unreadable: [...new Set(notes)], rows: toldOf(plan.rows).map(shownRow) });

// ---- holding it to its owners' rules -------------------------------------------------------------------------------------

export async function verifying(world, request) {
  const x = received(world, request.word);
  if (!world.here) return { state: "WHOLE", ...x.said, broken: [], unread: [], ...alone(world, "holds every record to its owner's rules") };
  const { providers } = await world.reads();
  const [broken, unread] = [brokenIn(providers, x.doc), strangeTo(providers, x.doc)];
  return { state: broken.length + unread.length ? "BROKEN" : "HOLDS", ...x.said, broken, unread, next: [] };
}

const readIn = (doc) => (provider) => doc.categories[provider.category]?.schemaVersion === provider.schemaVersion;

const brokenIn = (providers, doc) => providers.filter(readIn(doc)).flatMap((p) => doc.categories[p.category].entries.map((e) => ({ category: p.category, id: e.id, ...brokenBy(p, e) })).filter((b) => b.reason));

// ---- bringing it in ----------------------------------------------------------------------------------------------------

// An import that stopped comes before anything else that was asked for: by its id, or by its very package again. Either way
// answers null where another session has been through here meanwhile: the import that was open is over by now, finished or
// taken back, or one came and went. What is asked for is then asked of what is here by now, all of it.
export async function importing(world, request) {
  atHome(world);
  const ports = { ...(await (request.apply ? world.writes() : world.reads())), files: world.files };
  const x = { ...(isTransferId(request.word) ? stopped(world, ports.t, request.word) : { ...received(world, request.word), open: unfinishedIn(ports.t) }), ports, request };
  return (goesOn(x.open, x.doc) ? goneOn(x) : await begun(world, x)) ?? importing(world, request);
}

const OVER = [
  { code: "TRANSFER_UNREADABLE", when: ({ stage }) => stage.on === null, says: ({ id, stage }) => `${id}: ${stage.says}, so nothing of it can be gone on with — import the file itself again` },
  { code: "TRANSFER_OVER", when: ({ stage }) => !stage.open, says: ({ id, stage }) => `${id} is ${stage.says}, so there is nothing of it left to import` },
  { code: "TRANSFER_TAKEN_BACK", when: ({ stage }) => !stage.forward, says: ({ id, stage }) => `${id} is ${stage.says}, and an import that is being taken back never goes forward again: ${TRANSFER} rollback ${id} sees it through` },
  { code: "TRANSFER_UNREADABLE", when: ({ rows }) => rows === null, says: ({ id }) => unplanned(id).message },
  { code: "PACKAGE_MISSING", when: ({ doc }) => doc === null, says: ({ id }) => `the package ${id} was bringing in is gone from here, or damaged: importing the very same file again, with --apply, finishes it, and ${TRANSFER} rollback ${id} takes back what can still be told for its own` },
];

function stopped(world, t, id) {
  const open = t.exists(id) ? t.whole(id) : unknown(id);
  const over = OVER.find((o) => o.when(open));
  if (over) throw refused(over.code, over.says(open));
  return { ...described(world, open.doc, open.bytes), open };
}

// It is finished as it was planned when it began, whatever is asked for now: nobody is asked twice for one decision, and
// whoever wants more asks again once it is over.
function goneOn({ doc, ports, open, said, request }) {
  const run = request.apply ? importedBy(ports.t, ports.providers, { doc, plan: { rows: [] } }) : open;
  const transfer = run && accountOf(ports, run.id);
  if (!transfer || !(request.apply || transfer.open)) return null;
  return { state: request.apply ? transfer.stage : "UNFINISHED", resumed: true, ...said, transfer, next: [...transfer.next, ...moreOf(request, transfer)] };
}

// Whoever named the file may have asked for more of it than that import was begun with. By its id there is nothing to ask for.
const moreOf = (request, { stage }) => (stage === "IMPORTED" && !isTransferId(request.word) ? [{ ...request.again(), says: "shows what else of the file would come in, where you asked for more now than that import was begun with" }] : []);

async function begun(world, x) {
  const now = lookedOver(world, x);
  if (now.again) return null;
  const outcome = OUTCOMES.find((o) => o.when(now));
  const done = await outcome.does(world, now);
  return done && { state: outcome.state, ...now.look, ...done };
}

// Everything an import of it would do, and what holds it up once that is known.
function lookedOver(world, x) {
  const cross = crossed(x.ports.providers, x);
  const made = madeOver(x.ports, x.doc, cross.asked, world.here.key);
  const open = made.open && heldUpBy(x.ports.t);
  const again = made.again || (made.open !== null && open === null);
  return { ...x, ...cross, plan: again ? made.plan : unmoved(made.plan, x.request.plan), look: { ...x.said, ...lookOf(x.ports, x.doc, made) }, open, again };
}

// Which records may cross into this project at all, and what the plan is then asked for.
function crossed(providers, x) {
  const said = claimed(x);
  const crossing = crossingOf(x.about.match, said);
  const only = x.request.asked.only ?? (crossing?.reuse ? providers.filter(crossing.allows).map(named) : null);
  if (!crossing || !chosenBy(providers, only).every(crossing.allows)) throw crossingRefusal(x.about.match, { project: x.about.project, line: (flags) => typedAs(x.request.again(...flags)) });
  return { crossing, asked: { ...x.request.asked, ...(only ? { only } : {}), strategy: x.request.strategy, ...(crossing.reuse ? { reuse: true } : {}), ...(crossing.person ? { mapped: x.about.project } : {}) } };
}

function claimed({ about, request: { mapped, reuse } }) {
  if (mapped !== null && mapped !== about.project) throw refused("PROJECT_NOT_NAMED", `--map names another project than the one this package came from, which is ${about.project}`);
  return { project: about.project, mapped, reuse };
}

function unmoved(plan, read) {
  if (read && read !== plan.id) throw refused("STALE_PLAN", "what an import would do here is not what that preview said: the package, what was asked for, or something this project keeps has changed since. Look at it again, and apply what it says then");
  return plan;
}

// In order: what becomes of it.
const OUTCOMES = [
  { state: "HELD_UP", when: (x) => x.open !== null, does: (world, x) => heldUp(x) },
  { state: "LOOKED_AT", when: (x) => onlyLooks(x.plan.strategy) && x.plan.rows.length > 0, does: () => ({ next: [] }) },
  { state: "UNCHANGED", when: (x) => !x.plan.rows.some((r) => r.action), does: () => ({ next: [] }) },
  { state: "PREVIEW", when: (x) => !x.request.apply, does: (world, x) => ({ next: applying(x) }) },
  { state: "IMPORTED", when: () => true, does: (world, x) => applied(world, x) },
];

function heldUp({ open, request }) {
  if (request.apply) throw unfinished(open);
  return { held: { id: open.id, says: open.stage.says }, next: waysOut(open) };
}

// ---- and whose decision it is ------------------------------------------------------------------------------------------

const PERSONS = [
  { when: (x) => x.crossing.person, says: ({ about }) => `the package came from ${about.project}, which nothing here can tell to be this project, and only a person can say that it is.` },
  { when: (x) => strategyRow(x.plan.strategy).person, says: ({ plan }) => `\`--strategy=${plan.strategy}\` puts the package's word over what is here, and only a person decides that.` },
];

const flagsOf = (x) => [...(PERSONS.some((p) => p.when(x)) ? ["--human"] : []), "--apply", `--plan=${x.plan.id}`];

const applying = (x) => (x.look.full.length ? [] : [{ ...x.request.again(...flagsOf(x)), says: `writes what is ready and nothing else${PERSONS.some((p) => p.when(x)) ? " — a person runs it, in a terminal of their own" : ""}` }]);

async function applied(world, x) {
  await authorised(world, x);
  const { doc, plan, asked, about, ports } = x;
  const run = importedBy(ports.t, ports.providers, { doc, text: packageText(doc), plan, asked, match: about.match.name, door: world.door, source: { commit: doc.project.commit, branch: doc.project.branch, at: doc.createdAt, engine: doc.engine }, meanwhile: ports.meanwhile });
  return run && broughtIn(run, accountOf(ports, run.id));
}

const broughtIn = ({ resumed }, transfer) => ({ state: transfer.stage, resumed, transfer, next: transfer.next });

async function authorised(world, x) {
  const theirs = PERSONS.filter((p) => p.when(x));
  if (!theirs.length) return;
  const act = personAct(await world.actor(x.plan.id, { state: "PREVIEW", ...x.look, next: [] }), x.plan.id, { lead: theirs.map((p) => p.says(x)).join(" "), what: "the import", command: typedAs(x.request.again(...flagsOf(x))) });
  if (!act.allowed) throw refused(`PERSON_${act.by}`, act.says);
}
