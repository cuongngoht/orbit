// The knowledge GAPS' side of a transfer (0.7.0, ADR 0066): a capability something here needed and nothing provided, and
// what would have been proved through it.
//
// A gap is a fact about ONE machine -- what is installed and enabled THERE -- so the first question about one that arrives
// is whether it is a gap here at all, and only this machine's own resolver answers it (src/knowledge/verify.mjs). Provided
// here, it no longer applies; blocked by a policy here, it is a person's decision and no gap; otherwise it lands as a
// `candidate`, which provisions nothing, enables nothing and asks nobody anything.
//
// What a person decided about one -- deferred, accepted, ignored -- never leaves: that is theirs, and made there. The gap
// itself does, as what is missing and why. How strongly it is implied stays behind as well, because that is how far the
// claims behind it are trusted, and they are trusted afresh where they arrive.
import { CAPABILITY_ID } from "../../capability/contract-v1.mjs";
import { constraintFindings, missingFindings } from "../../constraints.mjs";
import { ID, ROLES } from "../../extensions/knowledge-v1.mjs";
import { inPieces } from "../../grouped.mjs";
import { UNREADABLE_HERE, breaks, carriedOf, imagesOf, isImported, leastFirst, listed, originOf, standsAs } from "../../portable.mjs";
import { contextFindings, isObject, whenOf } from "../model.mjs";
import { MAX_SUBJECTS, isRead } from "../derive.mjs";
import { MAX_NEEDS, MAX_OPPORTUNITIES, UNSETTLED, bringIn, broughtOver, mayClose, needKey, opportunityId, revision, takeBack, unmetBy } from "../opportunities.mjs";
import { MAX_CAPABILITIES, resolved } from "../verify.mjs";
import { FOLLOWED } from "../vocab.mjs";
import { meaningNow } from "./vocabulary.mjs";

export function gapsTransfer(ctx) {
  return { category: "gaps", title: "Knowledge gaps", schemaVersion: 1, next: () => NEXT, reasons: REASONS, idOf: (value) => opportunityId(value.capability), ...leaving, ...arriving(ctx), list: () => ctx.know.opportunities().map(judged), bound: () => ({ most: MAX_OPPORTUNITIES, held: ctx.know.opportunities().length }) };
}

const NEXT = { run: "node <engine>/cli/knowledge.mjs opportunities", says: "lists the gaps, for a person to decide about" };

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  closed: "is no gap any more: something provides it, or nothing here implies it now",
  dismissed: "a person here said it is not worth closing, and that is theirs to say",
};

const STAYS = [
  { reason: "dismissed", when: (doc) => doc.state === "ignored" },
  { reason: "closed", when: (doc) => doc.state === "resolved" || doc.state === "stale" || !(doc.needs ?? []).length },
];

const judged = (doc) => ({ id: doc.id, record: doc, reason: STAYS.find((s) => s.when(doc))?.reason ?? null });

// A need without how strongly it is implied; the needs of one gap in one order, whichever run found them first.
const needOf = ({ tier: _tier, ...need }) => need;

const valueOf = (doc) => ({ capability: doc.capability, needs: doc.needs.map(needOf).sort(leastFirst(needKey)) });

const leaving = {
  select: (rows) => rows,
  serialize: ({ id, record }) => ({ id, value: valueOf(record), origin: carriedOf(record, { at: record.first }) }),
  label: (value) => `${value.capability} — would prove ${listed(value.needs.map(provesOf))}`,
  paths: () => [],
  needs: (value) => [{ kind: "capability", id: value.capability }, ...citedBy(value).map((id) => ({ kind: "record", category: "knowledge", id, name: id }))],
};

const provesOf = (n) => `${n.consequence ?? n.observation ?? n.subject}${n.conditional ? whenOf(n.context) : ""}`;

const citedBy = (value) => [...new Set(value.needs.flatMap((n) => n.because))].sort();

// ---- what a package may say about one --------------------------------------------------------------------------------

const GAP = {
  capability: { type: "string", pattern: CAPABILITY_ID.source.toLowerCase() },
  needs: { type: "array", minItems: 1 },
};

const NEED = {
  subject: { type: "string", pattern: ID },
  ...Object.fromEntries(ROLES.filter((r) => r.marks).map((r) => [r.marks, { type: "string", pattern: ID }])),
  context: { type: "object" },
  conditional: { type: "boolean" },
  because: { type: "array", items: { type: "string" } },
  by: { type: "string", pattern: ID },
};

const NEED_REQUIRED = ["subject", "context", "conditional", "because", "by"];

const CLAIM = /^k-[0-9a-f]{12}$/;

const MOST_CITED = 8;

const strangers = (record, table) => Object.keys(record).filter((k) => !Object.hasOwn(table, k));

function faults(value) {
  if (!isObject(value)) return ["it is not an object"];
  const shape = [...missingFindings(Object.keys(GAP), value, "it"), ...constraintFindings(GAP, value, "it"), ...strangers(value, GAP)];
  return shape.length ? breaks("a knowledge gap", shape, GAP) : needFaults(value.needs);
}

function needFaults(needs) {
  const each = needs.flatMap(needFindings);
  if (needs.length > MAX_NEEDS) return [`it holds more than the ${MAX_NEEDS} needs one gap keeps`];
  if (each.length) return breaks("a need of a gap", each, NEED);
  return new Set(needs.map(needKey)).size < needs.length ? ["it says one need twice"] : [];
}

function needFindings(need) {
  if (!isObject(need)) return ["a need is not an object"];
  const cited = Array.isArray(need.because) && need.because.length <= MOST_CITED && need.because.every((id) => CLAIM.test(id));
  return [...missingFindings(NEED_REQUIRED, need, "it"), ...constraintFindings(NEED, need, "it"), ...strangers(need, NEED), ...contextFindings(need.context, "it"), ...(cited ? [] : ["because names something that is no claim"])];
}

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (ctx) => ({
  validate: (entry) => faults(entry.value),
  has: (id) => ctx.know.opportunity(id) !== null,
  compare: (entries) => ((answers) => entries.map((e) => rowOf(e, ctx.know, answers.get(e.value.capability))))(answeredHere(ctx, entries)),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => bringIn(ctx, steps.map((s) => landing(s, by)), runOf(by)),
  recover: () => ctx.know.quiet(),
  images: (ids) => imagesOf(ids, ctx.know.opportunity, revision),
  verify: (steps, by) => steps.map((s) => stood(s, ctx.know, by)),
  revert: (steps, by) => takeBack(ctx, steps, by.still),
  madeSure: () => ctx.know.madeSure(),
  foundSince: (gone) => foundSince(ctx, gone),
});

// What this machine's own resolver says about each capability, asked once whatever their number. It answers so many at a
// time, so they are asked in pieces: one it did not reach would read as a gap nobody looked at.
function answeredHere(ctx, entries) {
  const needs = entries.map((e) => ({ capability: e.value.capability, proves: { subject: e.value.needs[0].subject } }));
  const effective = needs.length ? ctx.effective() : null;
  return new Map(inPieces(needs, MAX_CAPABILITIES).flatMap((piece) => resolved(piece, effective).results).map((r) => [r.capability, r]));
}

// In order: whether what is kept here can be read at all, whether it is a gap HERE, then whether it is already settled here
// -- by a person, or by this engine's own look at this project -- and only then what the two machines say differently.
const WEIGHED = [
  { state: "INCOMPATIBLE", when: (x) => x.damaged, says: () => UNREADABLE_HERE },
  { state: "POLICY_BLOCKED", when: (x) => x.answer.outcome === "decision", says: () => "a policy on this machine blocks what could provide it, and that is a person's to change" },
  { state: "LOCAL_NEWER", when: (x) => x.answer.met, says: (x) => `it no longer applies: ${x.answer.provider.id} provides it here` },
  { state: "LOCAL_NEWER", when: (x) => x.here && !UNSETTLED.includes(x.here.state), says: (x) => `it is already settled here (${x.here.state}), and that stands` },
  { state: "NEW", when: (x) => !x.here, says: (x) => (x.answer.gap ? "nothing usable here provides it either" : "whether something here provides it could not be settled") },
  { state: "IDENTICAL", when: (x) => !x.extra, says: () => "already known here, and it would prove the same" },
  { state: "INCOMING_NEWER", when: () => true, says: (x) => `already known here, and the package says ${x.extra} thing(s) more that it would prove` },
];

function rowOf(e, know, answer) {
  const here = know.opportunity(e.id);
  const x = { here, answer, damaged: here === null && know.damagedOpportunity(e.id), extra: here ? unmetBy(here, e.value.needs).length : 0 };
  const row = WEIGHED.find((r) => r.when(x));
  return { id: e.id, state: row.state, says: row.says(x), before: revision(here), imported: isImported(here), remedy: answer.remedy ?? "prepare", here: here ? here.state : null };
}

// A gap found here is this machine's own record of what it needed; only an import nobody here has derived again is the
// package's to bring up to date.
const DECLINES = {
  refresh: (row) => (row.imported ? null : "it was found here too, so its reasons are this machine's — `--strategy=merge` adds the package's beside them"),
  replace: () => "a gap is never replaced: what a person here decided about one stays, and `--strategy=merge` adds the package's reasons",
};

// ---- writing, and what stands ----------------------------------------------------------------------------------------

const landing = (step, by) => ({ ...step, origin: originOf(step.origin, by.package) });

const runOf = (by) => ({ at: by.now, reason: by.package, still: by.still });

const stood = (step, know, by) => ((now) => ({ id: step.id, revision: now, stands: now === revision(broughtOver(step.image, landing(step, by), runOf(by))) }))(standsAs(revision(know.opportunity(step.id)), () => know.damagedOpportunity(step.id)));

// ---- found here, by what is gone since ---------------------------------------------------------------------------------

// A gap a run HERE has found is this machine's own record, whatever it was found by, and only a run settles one: it looks at
// all there is (src/knowledge/opportunities.mjs `discovered`), and whoever takes something away sees no more than that. So a
// rollback touches none of them, and names those that were found by what it took out, until a run has looked again.
// `isGone(category, id)` answers what that was.
function foundSince(ctx, isGone) {
  const open = ctx.know.opportunities().filter((d) => mayClose(d) && !isImported(d));
  const lost = open.map((d) => ({ ...d, needs: d.needs.filter((n) => n.because.some((id, i) => isLost(ctx, isGone, n, i))) })).filter((d) => d.needs.length);
  return { records: lost.map((d) => ({ id: d.id, label: d.capability })), next: lost.length ? lookingAgain(lost) : null };
}

// The claim at one place of a need's way: it went, or whoever follows them reads its relation otherwise than it was read then.
function isLost(ctx, isGone, need, i) {
  const claim = ctx.know.find(need.because[i]);
  if (!claim) return isGone("knowledge", need.because[i]);
  return need.by === FOLLOWED && isGone("vocabulary", claim.relation) && !isRead(meaningNow(ctx, claim.relation)?.role, i === need.because.length - 1);
}

// As many subjects as one run starts from. Where there are more, this is asked again once it has looked at these.
const lookingAgain = (lost) => ({ run: `node <engine>/cli/knowledge.mjs verify --subject=${[...new Set(lost.flatMap((d) => d.needs.map((n) => n.subject)))].slice(0, MAX_SUBJECTS).join(",")}`, says: "looks at them again, and closes what nothing here implies any more" });
