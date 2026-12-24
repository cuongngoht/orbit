import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcile } from '../src/engineering/reconcile.mjs';
import { evidenceOf } from '../src/memory/evidence.mjs';
import { hostSession } from '../src/memory/session.mjs';
import { compared, replayed } from '../src/engineering/replay.mjs';
import { ingest } from '../src/engineering/ingest.mjs';
import { createEngineering } from '../src/engineering/store.mjs';
import { createKnowledge } from '../src/knowledge/store.mjs';
import { readOnce } from '../src/memory/journal.mjs';
import { STALE_MS, TurnLost } from '../src/store/lock.mjs';
import { fakeIo } from './fakes/io.mjs';
const candidate = { kind: 'pattern', key: 'port-boundary', statement: 'Use a port', strength: 'observed', scope: ['src/ports'], evidence: ['src/ports/index.mjs'], source: 'source' };
const seen = (domain, id) => ({ host: 'machine', at: '2026-09-27T00:00:00Z', session: hostSession(domain, id) });
function step(fact, domain, id, hash = 'same') {
  const c = { ...candidate, seenBy: seen(domain, id) };
  return reconcile(c, fact, { evidence: evidenceOf(c, { status: 'fresh', fingerprint: hash }, c.seenBy) }).fact;
}
const permutations = (xs) => xs.length ? xs.flatMap((x, i) => permutations(xs.filter((_, n) => n !== i)).map((rest) => [x, ...rest])) : [[]];
test('all writer orders: identical evidence across three domains credits one session', () => {
  for (const order of permutations(['claude', 'codex', 'antigravity'])) {
    const fact = order.reduce((f, d) => step(f, d, 'a'), null);
    assert.equal(fact.support.sessions, 1);
    assert.equal(fact.confidence, 'possible');
  }
});
test('same-domain sessions keep baseline semantics; one session cannot multiply groups', () => {
  let fact = step(null, 'claude', 'a');
  fact = step(fact, 'claude', 'a', 'changed');
  assert.equal(fact.support.sessions, 1);
  fact = step(fact, 'claude', 'b');
  assert.equal(fact.support.sessions, 2);
  fact = step(fact, 'codex', 'a');
  assert.equal(fact.support.sessions, 2);
});
test('unversioned support is refused rather than reconstructed', () => {
  const old = { ...candidate, confidence: 'certain', support: { sessions: 2, against: 0, seen: [] } };
  assert.throws(() => step(old, 'codex', 'a'), /unsupported.*support/i);
  assert.equal(old.support.sessions, 2);
});
test('journal replay matches live credit; interrupted operation repairs without adding support', () => {
  const io = fakeIo();
  const eng = createEngineering('/store', io);
  const ctx = { eng, now: io.now, source: { commit: () => 'commit', fingerprints: (scopes) => Object.fromEntries(scopes.map((s) => [s, { hash: 'same', dirty: 0 }])) } };
  const opts = { seenBy: seen('codex', 'a'), operation: 'operation-a' };
  const [first] = ingest(ctx, [candidate], opts);
  eng.remove(first.fact.id);
  const [retried] = ingest(ctx, [candidate], opts);
  assert.equal(retried.recovered, true);
  assert.equal(eng.observations().length, 1);
  ingest(ctx, [candidate], { seenBy: seen('antigravity', 'a'), operation: 'operation-b' });
  assert.equal(eng.all()[0].support.sessions, 1);
  assert.deepEqual(replayed(eng.observations()).get(first.fact.id).support, eng.all()[0].support);
});
test('a batch reads the journal once and still numbers every line it appends', () => {
  const io = fakeIo();
  const eng = createEngineering('/store', io);
  let reads = 0;
  const counted = { ...eng, observations: () => (reads += 1, eng.observations()) };
  const ctx = { eng: counted, now: io.now, source: { commit: () => 'commit', fingerprints: (scopes) => Object.fromEntries(scopes.map((s) => [s, { hash: 'same', dirty: 0 }])) } };
  const batch = ['a', 'b', 'c'].map((key) => ({ ...candidate, key }));
  ingest(ctx, batch, { seenBy: seen('codex', 'a'), operation: 'operation-once' });
  assert.equal(reads, 1);
  assert.deepEqual(eng.observations().map((l) => l.sequence), [1, 2, 3]);
});
// The index (0.7.0) must answer what a pass over every line answered: the newest line by SEQUENCE whatever file it came
// from, the FIRST line of an operation, and both for a line this batch appended a moment ago.
test('the journal read once answers for a record by sequence, for an operation by its first line, and for what it appends itself', () => {
  const line = (sequence, id, extra = {}) => ({ v: 3, claimId: id, outcome: 'new', sequence, ...extra });
  const lines = [line(4, 'a', { host: 'later' }), line(1, 'a'), line(2, 'b', { operation: 'op', outcome: 'first' }), line(3, 'b', { operation: 'op', outcome: 'second' })].map(({ host, ...l }) => l);
  const written = [];
  const port = readOnce({ journalLines: () => lines.slice(), journal: (l) => written.push(l), journalBytes: () => 0 }, 'journalLines', 'claimId');
  assert.deepEqual([port.latest('a').sequence, port.latest('b').sequence, port.latest('c')], [4, 3, null], 'a shard read later is not a newer line');
  assert.deepEqual([port.within('op', 'b').outcome, port.within('op', 'a'), port.within('other', 'b')], ['first', null, null]);
  assert.equal(port.next(), 5);
  port.journal(line(port.next(), 'c', { operation: 'op' }));
  assert.deepEqual([port.latest('c').sequence, port.within('op', 'c').sequence, port.next(), port.journalLines().length, written.length], [5, 5, 6, 5, 1]);
});
test('a line the engine does not know stops a batch before it writes', () => {
  assert.throws(() => readOnce({ journalLines: () => [{ v: 2 }], journalBytes: () => 0 }, 'journalLines', 'claimId'), /Unsupported memory journal version/);
  assert.throws(() => readOnce({ journalLines: () => [{ v: 3, told: 'by nobody' }], journalBytes: () => 0 }, 'journalLines', 'claimId'), /files unchanged/);
});
// BETWEEN TWO BATCHES of one process (0.7.0) the lock is anybody's: what was read stands for as long as nobody else wrote.
// Two sessions on one disk, each a machine of its own, and how often each read its journals whole.
function sessionOn(disk, host) {
  const eng = createEngineering('/store', { ...disk, host });
  const reads = { whole: 0 };
  const counted = { ...eng, observations: () => ((reads.whole += 1), eng.observations()) };
  const source = { commit: () => 'commit', fingerprints: (scopes) => Object.fromEntries(scopes.map((s) => [s, { hash: 'same', dirty: 0 }])) };
  const practise = (key) => ingest({ eng: counted, now: disk.now, source }, [{ ...candidate, key }], { seenBy: seen('codex', host), operation: `${host}-${key}-${reads.whole}` })[0];
  return { eng, reads, practise };
}
test('a process reads the journal once however many batches it writes, and again once another session has written to it', () => {
  const disk = fakeIo();
  const [here, there] = [sessionOn(disk, 'laptop-a'), sessionOn(disk, 'laptop-b')];
  for (const key of ['a', 'b', 'c']) here.practise(key);
  assert.equal(here.reads.whole, 1);
  there.practise('a');
  const again = here.practise('a');
  assert.equal(here.reads.whole, 2, 'what somebody else wrote is read before anything is decided');
  here.practise('d');
  assert.equal(here.reads.whole, 2);
  assert.deepEqual(here.eng.observations().map((l) => l.sequence).sort(), [1, 2, 3, 4, 5, 6], 'and no two lines share a place, whoever wrote them');
  assert.deepEqual(replayed(here.eng.observations()).get(again.fact.id).support, here.eng.find(again.fact.id).support);
});
test('a line a dead session left half written costs that line, and is no reason to read the rest again', () => {
  const disk = fakeIo();
  const here = sessionOn(disk, 'laptop-a');
  here.practise('a');
  disk.append(`${here.eng.paths.observations}/laptop-a.jsonl`, '{"v":3,"factId":"half');
  for (const key of ['b', 'c', 'd']) here.practise(key);
  assert.equal(here.reads.whole, 2, 'once at first, once because the room had grown');
  assert.deepEqual(here.eng.observations().map((l) => l.sequence), [1, 2, 3, 4]);
});
test('a journal that is no longer what this process left is read from the start, also when it became shorter', () => {
  const disk = fakeIo();
  const here = sessionOn(disk, 'laptop-a');
  for (const key of ['a', 'b']) here.practise(key);
  const file = `${here.eng.paths.observations}/laptop-a.jsonl`;
  disk.write(file, `${disk.read(file).split('\n')[0]}\n`);
  here.practise('c');
  assert.deepEqual([here.reads.whole, here.eng.observations().map((l) => l.sequence)], [2, [1, 2]]);
});
test('a line nobody here can read is refused each time it is met, and never only the first', () => {
  const disk = fakeIo();
  const here = sessionOn(disk, 'laptop-a');
  here.practise('a');
  disk.append(`${here.eng.paths.observations}/laptop-z.jsonl`, '{"v":99}\n');
  const before = [...disk.files];
  for (const _ of [1, 2, 3]) assert.throws(() => here.practise('b'), /Unsupported memory journal version/);
  assert.deepEqual([...disk.files], before, 'and nothing is written beside it');
});
// A LINE WRITTEN OUT OF TURN (0.7.0). Every line takes the next number while its session holds the lock, so down the file of
// one machine they only grow -- and one that does not was added by a session that had been held up until the lock was
// another's. What another MACHINE wrote is in a file of its own, and its numbers say nothing about this one's.
test('of the file of one machine only the lines written in turn count, and what another machine wrote is measured by its own', () => {
  for (const [room, field, make, read] of [['engineering/observations', 'factId', createEngineering, 'observations'], ['knowledge/journal', 'claimId', createKnowledge, 'journalLines']]) {
    const io = fakeIo();
    const kept = (name, lines) => io.write(`/store/${room}/${name}.jsonl`, lines.map(([sequence, outcome]) => `${JSON.stringify({ v: 3, [field]: 'a', outcome, sequence })}\n`).join(''));
    kept('laptop-a', [[1, 'new'], [4, 'confirm'], [3, 'late'], [4, 'late'], [5, 'confirm']]);
    kept('laptop-b', [[2, 'confirm'], [3, 'confirm']]);
    assert.deepEqual(make('/store', io)[read]().map((l) => [l.sequence, l.outcome]), [[1, 'new'], [4, 'confirm'], [5, 'confirm'], [2, 'confirm'], [3, 'confirm']], room);
  }
});
test('a session held up as it adds its line loses that line with its turn: the store and the journal end where the others left them, and it can say it again', () => {
  const disk = fakeIo({ nowMs: 1_000_000 });
  const asleep = { yet: false };
  const source = { commit: () => 'commit', fingerprints: (scopes) => Object.fromEntries(scopes.map((s) => [s, { hash: 'same', dirty: 0 }])) };
  const session = (id, io = disk) => ((eng) => ({ eng, practise: () => ingest({ eng, now: disk.now, source }, [candidate], { seenBy: seen('codex', id) }) }))(createEngineering('/store', { ...io, pid: id }));
  const heldUp = (path, text) => {
    if (!asleep.yet) (asleep.yet = true, disk.state.nowMs += STALE_MS + 1, session('c').practise());
    return disk.append(path, text);
  };
  const { eng } = session('a');
  const sessions = () => [eng.all()[0].support.sessions, compared(eng.all(), eng.observations()).map((r) => r.state)];
  session('a').practise();
  const late = session('b', { ...disk, append: heldUp });
  assert.throws(() => late.practise(), TurnLost);
  assert.deepEqual(sessions(), [2, ['same']], 'what the first and the third said');
  late.practise();
  assert.deepEqual(sessions(), [3, ['same']]);
});
