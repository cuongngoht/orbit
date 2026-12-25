// WHAT A COMMAND SAYS WHILE ANOTHER SESSION IS AT IT (0.7.0, ADR 0066). A look is many reads and takes no lock, so between
// any two of them another session's import may begin, go on, end or be taken back. What is said has to be what was so at
// one moment or another, or to say of an import that it is not over -- and never be something of each, unsaid. With its
// journal read before and its package looked for after, a sound import was one that had lost its package, to be taken back;
// with one room read before it ended and the next one after, the file somebody carried away held a part of it.
//
// The two are not run side by side and hoped for: the other session does all it has to do right before the first look of a
// command, then right before its second, and so on to its last. The same with the real command, over a real store, is in
// test/transfer-e2e.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importedBy } from "../src/transfer/apply.mjs";
import { packageText } from "../src/transfer/package.mjs";
import { LATER, carriedOut, cutShort, deaths, lifeOf, module, packageOf, stagesIn, stands, survived, takenBack, untouched } from "./fakes/transfer-rounds.mjs";
import { asked, commandWorld, copyOf, diskOf, ownersOn, processOn } from "./fakes/transfer-world.mjs";

const [FILE, OTHER] = ["/in/project.orbit", "/in/other.orbit"];

// One record of every room.
const ONE_OF_EACH = [...new Map(LATER.map((record) => [record[0], record])).values()];

function given(disk, file, records = ONE_OF_EACH) {
  const doc = packageOf(ownersOn(diskOf()), records);
  disk.write(file, packageText(doc));
  return doc;
}

// ---- what the other session does ----------------------------------------------------------------------------------------

const idIn = (io) => ownersOn(io).t.list()[0];

const goesOnWith = (doc) => (io) => ((o) => importedBy(o.t, o.providers, { doc, plan: { rows: [] } }))(ownersOn(io));

const takesBack = (io) => takenBack(io, idIn(io));

const brings = (doc) => (io) => carriedOut(io, doc, "preserve-local");

function after(disk, does) {
  const next = copyOf(disk);
  does(next);
  return next;
}

// How it stands once a process that did not get to its end has left it so: the same run, killed one write later each time.
function stoppedWhere(disk, does, is) {
  for (let dies = 1; dies <= lifeOf(disk, does).writes; dies += 1) {
    const cut = cutShort(disk, does, { dies }).disk;
    if (is(cut)) return cut;
  }
  throw new Error("nothing it writes leaves that");
}

const standsAt = (stage) => (disk) => JSON.stringify(stagesIn(disk)) === JSON.stringify([stage]);

// How many batches of the first transfer have a line that says so.
const batchesWith = (field, disk) => [...ownersOn(disk).t.fold(idIn(disk)).batches.values()].filter((b) => b[field]).length;

const cutAfter = (batches, { disk, doc }) => stoppedWhere(disk, brings(doc), (cut) => standsAt("IMPORTING")(cut) && batchesWith("results", cut) === batches);

const halfTakenBack = ({ disk, doc }) => stoppedWhere(after(disk, brings(doc)), takesBack, (cut) => batchesWith("reverted", cut) === 1);

// Each from how it stood when the command began to what the other session then does.
const HISTORIES = {
  "goes on with an import that was cut short, and ends it": (x) => ({ start: cutAfter(0, x), does: goesOnWith(x.doc) }),
  "takes back an import that was cut short": (x) => ({ start: cutAfter(2, x), does: takesBack }),
  "takes back an import that was over": ({ disk, doc }) => ({ start: after(disk, brings(doc)), does: takesBack }),
  "sees the taking back of one through": (x) => ({ start: halfTakenBack(x), does: takesBack }),
  "brings all of an import in": ({ disk, doc }) => ({ start: disk, does: brings(doc) }),
  "ends one import and is at the next": (x) => ({ start: cutAfter(1, x), does: (io) => (goesOnWith(x.doc)(io), survived(() => brings(x.other)(processOn(io, { dies: 45 }).io))) }),
};

// ---- and what a command says of it --------------------------------------------------------------------------------------

const LOOKS = ["exists", "read", "bytes", "readFrom", "size", "list", "mtime", "kind"];

function lookedAtWhile(disk, meanwhile) {
  const seen = { looks: 0 };
  const looks = (does) => (path, ...rest) => {
    meanwhile((seen.looks += 1));
    return does(path, ...rest);
  };
  return { io: { ...disk, ...Object.fromEntries(LOOKS.map((name) => [name, looks(disk[name])])) }, seen };
}

// Where a command holds the lock the other session waits, and is not done by then.
function didNotWait(does) {
  try { return (does(), true); }
  catch (e) { return (assert.match(e.message, /^another session is moving/), false); }
}

// A command on a disk of its own for every look it takes, the other session through right before that one. How many looks
// it takes hangs on what it finds, so the last of them is where the other session is never come to.
async function atEveryLook({ start, does }, command) {
  const told = [];
  for (let at = 1, met = {}; met.through !== null; at += 1) {
    const disk = copyOf(start);
    met = { through: null };
    const { io } = lookedAtWhile(disk, (n) => n === at && (met.through = didNotWait(() => does(disk))));
    const came = await command(disk, io);
    told.push({ at, disk, came, through: met.through });
  }
  assert.ok(told.filter((t) => t.through).length > 1, "the other session was hardly ever through while it looked");
  return told.slice(0, -1);
}

// What it answers, or how it refuses.
const outcomeOf = (words, disk, io = disk) => asked(commandWorld(disk, { io }), ...words).catch((e) => ({ answer: { code: e.code, refused: e.message }, says: e.message }));

// A transfer that is begun is given a name nobody can foresee, so each is called by the order in which it is spoken of.
function named(answer) {
  const names = new Map();
  return JSON.stringify(answer).replace(/trf-[0-9a-f]{12}/g, (id) => names.get(id) ?? (names.set(id, `transfer ${names.size + 1}`), names.get(id)));
}

// How it stood at each thing the other session wrote, the first and the last of them first: an answer is nearly always one
// of those two.
function momentsOf({ start, does }) {
  const cuts = [...deaths(lifeOf(start, does))].map((death) => () => cutShort(start, does, death).disk);
  return [() => copyOf(start), () => after(start, does), ...cuts];
}

async function wasSo(words, answer, moments) {
  for (const moment of moments) if (named((await outcomeOf(words, moment())).answer) === answer) return true;
  return false;
}

async function neverMixed(words, history) {
  const first = new Map((await atEveryLook(history, (disk, io) => outcomeOf(words, disk, io))).reverse().map(({ at, came }) => [named(came.answer), at]));
  for (const [answer, at] of first) assert.ok(await wasSo(words, answer, momentsOf(history)), `${words.join(" ")}, with the other session through right before its look ${at}: ${answer}`);
}

const LOOKING = (id) => [["history"], ["status", id], ["inspect", FILE], ["inspect", OTHER], ["verify", FILE], ["list"], ["list", "--only=architecture"], ["export", "--all"], ["export", "--all", "--apply"], ["import", id], ["import", FILE], ["import", FILE, "--strategy=review"], ["import", OTHER]].filter((words) => !words.includes(undefined));

for (const [says, made] of Object.entries(HISTORIES)) {
  test(`34: another session ${says} while a command looks, and what is said was so at one moment of that`, async () => {
    const disk = diskOf();
    const doc = given(disk, FILE);
    const other = given(disk, OTHER, [["architecture", module("orders", "Orders are placed here")], ...ONE_OF_EACH]);
    const history = made({ disk, doc, other });
    for (const words of LOOKING(idIn(history.start))) await neverMixed(words, history);
  });
}

// ---- an import that is not over ------------------------------------------------------------------------------------------

test("34: whatever says what stands here says as well that an import is not over, and nothing says so of one that is", async () => {
  const disk = untouched();
  const doc = given(disk, FILE);
  const SAYING = [["list"], ["list", "--only=architecture"], ["export", "--all"], ["export", "--all", "--apply"], ["inspect", FILE]];
  for (const [open, stage] of [[cutAfter(2, { disk, doc }), "an import that is not finished"], [halfTakenBack({ disk, doc }), "being taken back, and not finished"]]) for (const words of SAYING) {
    const { answer, says } = await asked(commandWorld(copyOf(open)), ...words);
    assert.deepEqual(answer.unfinished, { id: idIn(open), says: stage }, words.join(" "));
    assert.ok(says.includes(`\nUNFINISHED    ${idIn(open)} is ${stage}, so some of its records may be among these and some not: node <engine>/cli/transfer.mjs status ${idIn(open)} says how far it is\n`), says);
  }
  for (const over of [disk, after(disk, brings(doc)), after(after(disk, brings(doc)), takesBack)]) for (const words of SAYING) {
    const { answer, says } = await asked(commandWorld(copyOf(over)), ...words);
    assert.deepEqual([answer.unfinished, says.includes("UNFINISHED")], [null, false], words.join(" "));
  }
});

// The end of the very import this one was asked for: whoever is told that it came in would delete the file.
test("33, 35: an import another session takes back while this one is at it is told for what it came to, and never as brought in", async () => {
  const disk = diskOf();
  const doc = given(disk, FILE);
  const cut = cutAfter(2, { disk, doc });
  const [none, all] = [disk, after(disk, brings(doc))].map((d) => JSON.stringify(stands(d)));
  const STANDS = { IMPORTED: all, ROLLED_BACK: none };
  const whatCame = ({ at, disk: d, came: { answer, says } }) => {
    const stage = answer.transfer?.stage ?? "ROLLED_BACK";
    assert.equal(answer.state ?? stage, stage, `at look ${at}`);
    assert.equal(JSON.stringify(stands(d)), STANDS[stage], `at look ${at}: ${says}`);
    assert.equal(/\nRESUMED /.test(says), answer.state === "IMPORTED" && answer.resumed, says);
    return answer.code ?? `${answer.state}${answer.resumed ? ", gone on with" : ", begun anew"}`;
  };
  const came = async (word, start) => [...new Set((await atEveryLook({ start, does: (io) => idIn(io) && takesBack(io) }, (d, io) => outcomeOf(["import", word, "--apply"], d, io))).map(whatCame))].sort();
  assert.deepEqual(await came(FILE, cut), ["IMPORTED, begun anew", "IMPORTED, gone on with", "ROLLED_BACK, gone on with"]);
  assert.deepEqual(await came(idIn(cut), cut), ["IMPORTED, gone on with", "ROLLED_BACK, gone on with", "TRANSFER_OVER"]);
  assert.deepEqual(await came(FILE, disk), ["IMPORTED, begun anew", "ROLLED_BACK, begun anew"]);
});

// What an import finds here already it does not write, and says it is here. So it has to be here when the import begins, and
// not only when somebody looked.
test("34, 35: what an import finds here already stands once it is over, though another session takes back what had brought it", async () => {
  const disk = diskOf();
  const doc = given(disk, FILE);
  const other = given(disk, OTHER, [["architecture", module("orders", "Orders are placed here")], ...ONE_OF_EACH]);
  const start = after(disk, brings(doc));
  const earlier = idIn(start);
  const goes = (io) => ((error) => assert.ok(!error || error.code === "TRANSFER_UNFINISHED", error?.message))(survived(() => takenBack(io, earlier)).error);
  const lacking = (d) => ownersOn(d).providers.flatMap((p) => (other.categories[p.category]?.entries ?? []).filter((e) => !p.has(e.id)).map((e) => e.id));
  const told = await atEveryLook({ start, does: (io) => goes(io) }, (d, io) => outcomeOf(["import", OTHER, "--apply"], d, io));
  for (const { at, disk: d, came } of told) assert.deepEqual([came.answer.state, lacking(d)], ["IMPORTED", []], `the earlier one was taken back right before look ${at}`);
});

// ---- and what is no reason to look again ---------------------------------------------------------------------------------

// Whoever looks beside a script that keeps on exporting, or beside an import of sixty thousand records, would else not be
// done before the other is. What is exported changes nothing that can be seen here, and what is still coming in is said to be.
test("34: nobody waits for another session: neither its exports nor an import it is still at are a reason to look at anything again", async () => {
  const disk = diskOf();
  const doc = given(disk, FILE);
  const [over, open] = [after(disk, brings(doc)), cutAfter(2, { disk, doc })];
  const exported = async (d) => d.read(`/store/transfers/${(await asked(commandWorld(d), "export", "--all", "--apply")).answer.transfer}/journal.jsonl`);
  const line = await exported(copyOf(over));
  const journal = `/store/transfers/${idIn(open)}/journal.jsonl`;
  const again = `${open.read(journal).trimEnd().split("\n").at(-1)}\n`;
  const BESIDE = [
    { start: over, writes: (d, n) => d.write(`/store/transfers/trf-${String(n).padStart(12, "0")}/journal.jsonl`, line) },
    { start: open, writes: (d) => d.append(journal, again) },
  ];
  for (const { start, writes } of BESIDE) for (const words of [["history"], ["status", idIn(start)], ["list"], ["export", "--all"], ["inspect", FILE], ["import", FILE]]) {
    const [here, bound] = [copyOf(start), { times: 0 }];
    const { io, seen } = lookedAtWhile(here, (n) => writes(here, n));
    const world = commandWorld(here, { io });
    await asked({ ...world, reads: () => (assert.equal(bound.times += 1, 1, `${words.join(" ")} looks again`), world.reads()) }, ...words);
    assert.ok(seen.looks > 1);
  }
});
