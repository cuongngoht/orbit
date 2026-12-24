// A list in groups, without its repeats, and in pieces: each is looked through ONCE, however long it is and however much of
// it shares one key. That is the point of having them here. Written where it is needed, a group tends to be copied for
// every member it gains and a repeat looked for from the start each time, which nobody notices until tens of thousands of
// records are about one thing -- and one file, or one question, can have as many.
//
// A LEAF: it imports nothing, so any side may ask it.
export function groupedBy(list, keyOf) {
  const groups = new Map();
  for (const x of list) groupIn(groups, keyOf(x)).push(x);
  return groups;
}

const groupIn = (groups, key) => groups.get(key) ?? groups.set(key, []).get(key);

// The first of each, in the order they came.
export const uniqueBy = (list, keyOf) => [...groupedBy(list, keyOf).values()].map(([first]) => first);

// So many at a time, in the order they came: for whoever may only hold others up, or ask, for that many at once.
export const inPieces = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
