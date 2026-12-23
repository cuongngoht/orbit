import { Refused } from "../errors.mjs";

export const JOURNAL_VERSION = 3;

// The newest materialized write-ahead result: `last` is the record's line with the highest transaction sequence
// (`readOnce` keeps it). This is a recovery hint in the journal; replay still derives from candidates.
//
// The WHOLE record is held to its last line, but for the one word that is written without a line: how fresh it measures
// (`restamp`). Held to a list of fields instead, a write lost between the two stayed lost wherever only a field the list
// did not name had moved -- a sentence, an origin -- and an import taken back there left a journal its store denied.
export function pendingResult(last, current) {
  if (!last?.result || decided(current) === decided(last.result)) return null;
  return last.result;
}

const decided = (record) => record && JSON.stringify({ ...record, status: null });

// The journal read ONCE for a batch that already holds the store's lock: every
// line this batch appends is added to the same list, so a later candidate sees
// it and a sequence is still the next one. Without the lock nobody else can
// append, which is the only reason a cached read is still the whole journal.
//
// And INDEXED once (0.7.0): the last line of each record, the first line of each (operation, record) and the highest
// sequence are kept as lines arrive. Asked of the list instead, each was a pass over every line there is for every
// candidate of the batch, so recording a thousand claims beside fifty thousand read fifty million lines.
//
//   latest(id)            the record's line with the highest sequence, or null
//   within(operation, id) the line this operation already wrote for the record, or null
//   next()                the sequence the next line takes
export function readOnce(port, read, field) {
  const lines = currentJournal(port[read]());
  const index = lines.reduce((x, line) => indexed(x, line, field), { latest: new Map(), within: new Map(), top: 0 });
  return { ...port, [read]: () => lines, journal: (line) => appended(port, { lines, index, field }, line), latest: (id) => index.latest.get(id) ?? null, within: (operation, id) => index.within.get(keyOf(operation, id)) ?? null, next: () => index.top + 1 };
}

const keyOf = (operation, id) => `${operation}\u0000${id}`;

function indexed(index, line, field) {
  const id = line[field];
  if ((line.sequence ?? 0) >= (index.latest.get(id)?.sequence ?? 0)) index.latest.set(id, line);
  if (line.operation && !index.within.has(keyOf(line.operation, id))) index.within.set(keyOf(line.operation, id), line);
  index.top = Math.max(index.top, line.sequence ?? 0);
  return index;
}

function appended(port, { lines, index, field }, line) {
  port.journal(line);
  lines.push(line);
  indexed(index, line, field);
}

const JOURNAL_FIELDS = ["v", "at", "factId", "claimId", "candidate", "seenBy", "human", "commit", "outcome", "evidence", "sequence", "result", "operation", "stamp"];

export function currentJournal(lines) {
  if (lines.some((line) => line?.v !== JOURNAL_VERSION || Object.keys(line).some((k) => !JOURNAL_FIELDS.includes(k)))) throw new Refused(`Unsupported memory journal version; expected ${JOURNAL_VERSION}; files unchanged`);
  return lines;
}
