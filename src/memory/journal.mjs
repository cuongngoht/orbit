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

// The journal read ONCE by a process that writes to it, however many batches it writes. Every caller holds the store's
// lock, and every line it appends is added to what was read, so a later candidate sees it and a sequence is still the
// next one. Between two batches the lock is anybody's: a journal only ever grows, so one that is as long as this process
// left it is the one it knows, and one that has grown was written by another session and is read again from the start.
//
// And INDEXED as it is read (0.7.0): the last line of each record, the first line of each (operation, record) and the
// highest sequence. Asked of the list instead, each was a pass over every line there is for every candidate -- and read
// again for every batch, bringing fifty thousand claims in parsed six million lines to add one each.
//
//   latest(id)            the record's line with the highest sequence, or null
//   within(operation, id) the line this operation already wrote for the record, or null
//   next()                the sequence the next line takes
//   room                  a place for what its caller works out about the records, kept as long as the reading is
//
// `port` is the store itself, the same one for as long as the process keeps it: { [read](), journal(line) -> the bytes it
// added, journalBytes() }.
const READ = new WeakMap();

export function readOnce(port, read, field) {
  const x = asLeft(port) ?? readAgain(port, read, field);
  return { ...port, [read]: () => x.lines, journal: (line) => appended(port, x, line), latest: (id) => x.latest.get(id) ?? null, within: (operation, id) => x.within.get(keyOf(operation, id)) ?? null, next: () => x.top + 1, room: x.room };
}

const asLeft = (port) => ((x) => (x && x.bytes === port.journalBytes() ? x : null))(READ.get(port));

function readAgain(port, read, field) {
  const x = { field, bytes: port.journalBytes(), lines: [], latest: new Map(), within: new Map(), top: 0, room: {} };
  for (const line of currentJournal(port[read]())) indexed(x, line);
  READ.set(port, x);
  return x;
}

const keyOf = (operation, id) => `${operation}\u0000${id}`;

function indexed(x, line) {
  const id = line[x.field];
  if ((line.sequence ?? 0) >= (x.latest.get(id)?.sequence ?? 0)) x.latest.set(id, line);
  if (line.operation && !x.within.has(keyOf(line.operation, id))) x.within.set(keyOf(line.operation, id), line);
  x.top = Math.max(x.top, line.sequence ?? 0);
  x.lines.push(line);
}

function appended(port, x, line) {
  x.bytes += port.journal(line);
  indexed(x, line);
}

// One machine's file as it counts. Every line takes the next number while its session holds the lock, so down a file they only
// grow -- and one that does not was added by a session that had been held up until its turn was another's (src/store/lock.mjs).
// It was decided without what stands above it, so it says nothing: to whoever writes next, or to a replay.
export const inTurn = (lines) => lines.filter(grows({ top: 0 }));

const grows = (seen) => (line) => {
  const late = line.sequence <= seen.top;
  if (!late) seen.top = line.sequence ?? seen.top;
  return !late;
};

const JOURNAL_FIELDS = ["v", "at", "factId", "claimId", "candidate", "seenBy", "human", "commit", "outcome", "evidence", "sequence", "result", "operation", "stamp"];

export function currentJournal(lines) {
  if (lines.some((line) => line?.v !== JOURNAL_VERSION || Object.keys(line).some((k) => !JOURNAL_FIELDS.includes(k)))) throw new Refused(`Unsupported memory journal version; expected ${JOURNAL_VERSION}; files unchanged`);
  return lines;
}
