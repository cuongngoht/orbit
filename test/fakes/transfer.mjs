// A transfer driven through the real engine without a command line: gather, seal, open, plan, and bring it in the way
// `import --apply` does -- its journal, its batches and its lock on a disk in memory, apart from what the owners keep.
import { importedBy, takenBackBy } from "../../src/transfer/apply.mjs";
import { gathered, excludedCounts } from "../../src/transfer/gather.mjs";
import { opened, packageText, sealed } from "../../src/transfer/package.mjs";
import { planned } from "../../src/transfer/plan.mjs";
import { createTransfers } from "../../src/transfer/room.mjs";
import { DEFAULT_STRATEGY } from "../../src/transfer/vocab.mjs";
import { fakeIo } from "./io.mjs";

export const NOW = "2026-12-23T09:00:00.000Z";

const KEY = `repo-${"b".repeat(64)}`;

export function packed(providers, asked = {}, over = {}) {
  const { categories, requires, circles, excluded, heldBack } = gathered(providers, asked, over.names ?? (() => false));
  return { ...sealed({ project: { bound: KEY, remote: KEY }, selection: asked, categories, requires, excluded: excludedCounts(excluded), createdAt: over.at ?? "2026-12-22T08:00:00.000Z", engine: "0.7.0" }), left: excluded, heldBack, circles };
}

// What another machine reads: the file's own text, opened again -- never the object this one made.
export const sent = ({ left, heldBack, circles, ...doc }) => opened(packageText(doc));

export const planFor = (providers, doc, asked = {}) => planned(providers, doc, { strategy: DEFAULT_STRATEGY, ...asked }, KEY);

// What `import --apply` hands the engine once a plan stands.
export const bringing = (providers, doc, asked = {}, plan = planFor(providers, doc, asked)) => ({ doc, text: packageText(doc), plan, asked: { strategy: DEFAULT_STRATEGY, ...asked }, match: "SAME", door: "terminal", source: {} });

// { plan, run, undo(by) }: `run` is null for a plan that writes nothing, and `undo` says what became of each record -- taken
// back through the very same owners, or through `by`: those a command of its own would have, later on.
export function brought(providers, doc, asked = {}, now = NOW) {
  const x = bringing(providers, doc, asked);
  const t = createTransfers("/transfers", fakeIo({ now: () => now }));
  const run = x.plan.rows.some((r) => r.action) ? importedBy(t, providers, x) : null;
  return { plan: x.plan, run, undo: (by = providers) => (run ? resultsOf(takenBackBy(t, by, run.id, "terminal")) : []) };
}

const resultsOf = (run) => [...run.fold.batches.values()].flatMap((b) => b.reverted ?? []);

export const statesOf = (plan) => Object.fromEntries(plan.rows.map((r) => [r.id, r.state]));
