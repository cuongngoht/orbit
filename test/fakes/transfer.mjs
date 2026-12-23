// A transfer driven through the real engine without a disk or a command line: gather, seal, open, plan, and hand each
// owner its steps. What the transaction adds -- a journal, a lock, a recovery -- is src/transfer/apply.mjs's to prove.
import { gathered, excludedCounts } from "../../src/transfer/gather.mjs";
import { opened, packageText, sealed } from "../../src/transfer/package.mjs";
import { planned, stepsOf } from "../../src/transfer/plan.mjs";
import { DEFAULT_STRATEGY } from "../../src/transfer/vocab.mjs";

export const NOW = "2026-12-23T09:00:00.000Z";

const KEY = `repo-${"b".repeat(64)}`;

export function packed(providers, asked = {}, over = {}) {
  const { categories, requires, circles, excluded, heldBack } = gathered(providers, asked, over.names ?? (() => false));
  return { ...sealed({ project: { bound: KEY, remote: KEY }, selection: asked, categories, requires, excluded: excludedCounts(excluded), createdAt: over.at ?? "2026-12-22T08:00:00.000Z", engine: "0.7.0" }), left: excluded, heldBack, circles };
}

// What another machine reads: the file's own text, opened again -- never the object this one made.
export const sent = ({ left, heldBack, circles, ...doc }) => opened(packageText(doc));

export const planFor = (providers, doc, asked = {}) => planned(providers, doc, { strategy: DEFAULT_STRATEGY, ...asked }, KEY);

export function brought(providers, doc, asked = {}, now = NOW) {
  const plan = planFor(providers, doc, asked);
  const done = providers.map((p) => ({ provider: p, ...handed(p, doc, stepsOf(plan.rows.filter((r) => r.category === p.category)), now) }));
  return { plan, done, undo: () => undone(done) };
}

function handed(provider, doc, steps, now) {
  const by = { package: doc.packageId, now, operation: "trf-000000000001", meta: doc.categories[provider.category]?.meta ?? {} };
  const images = Object.fromEntries(provider.images(steps.map((s) => s.id)).map((i) => [i.id, i.image]));
  const results = provider.apply(steps, by);
  const written = steps.map((s, i) => ({ ...s, ...results[i], image: images[s.id] })).filter((s) => !s.kept);
  provider.applied?.(written, by);
  return { by, results, written };
}

function undone(done) {
  return [...done].reverse().flatMap(({ provider, written, by }) => {
    const results = provider.revert(written, by);
    provider.reverted?.(written.filter((s, i) => results[i].reverted), by);
    return results;
  });
}

export const statesOf = (plan) => Object.fromEntries(plan.rows.map((r) => [r.id, r.state]));
