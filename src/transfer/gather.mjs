// What leaves: the records a request means, each held to every rule a package is held to when it arrives
// (src/transfer/providers.mjs). One that would be refused there stays behind here -- counted, and said by its reason,
// never by its value.
//
//   gathered(providers, asked, names) -> { categories, excluded: [{ category, id, reason }] }
//   names(value)   does it name a folder of this machine (src/transfer/guard.mjs namesAFolderOf)
import { byId } from "../portable.mjs";
import { entryOf } from "./package.mjs";
import { brokenBy, chosenBy } from "./providers.mjs";
import { EXCLUSIONS } from "./vocab.mjs";

export function gathered(providers, asked, names) {
  const parts = chosenBy(providers, asked.only).map((p) => partOf(p, asked, names));
  return { categories: Object.fromEntries(parts.map((x) => [x.category, x.part])), excluded: parts.flatMap((x) => x.excluded) };
}

function partOf(provider, asked, names) {
  const seen = new Set();
  const judged = provider.select(provider.list(asked), asked).map((row) => judgedOne(provider, row, names, seen));
  const entries = judged.filter((j) => !j.reason).map((j) => j.entry).sort(byId);
  return { category: provider.category, part: { schemaVersion: provider.schemaVersion, meta: provider.meta?.() ?? {}, entries }, excluded: judged.filter((j) => j.reason).map((j) => ({ category: provider.category, id: j.id, reason: j.reason })) };
}

function judgedOne(provider, row, names, seen) {
  if (row.reason) return { id: row.id, reason: row.reason };
  const entry = (({ id, value, origin }) => entryOf(id, value, origin))(provider.serialize(row));
  const reason = seen.has(entry.id) ? "repeated" : brokenBy(provider, entry, names)?.reason ?? null;
  return seen.add(entry.id), { id: row.id, entry, reason };
}

// How many stayed behind for each reason, for the manifest: a count and a word, never which.
export function excludedCounts(excluded) {
  const counts = excluded.reduce((m, x) => m.set(`${x.category}\u0000${x.reason}`, (m.get(`${x.category}\u0000${x.reason}`) ?? 0) + 1), new Map());
  return [...counts].map(([key, count]) => ({ category: key.split("\u0000")[0], reason: key.split("\u0000")[1], count })).sort((a, b) => (`${a.category} ${a.reason}` < `${b.category} ${b.reason}` ? -1 : 1));
}

export const reasonSays = (provider, reason) => provider?.reasons?.[reason] ?? EXCLUSIONS[reason] ?? reason;
