# ADR 0066 — What a project learned travels, and what a machine or a person decided stays

## Status

Accepted (0.7.0), 2026-12-23. Adds `cli/transfer.mjs`, the `orbit-transfer` skill, `src/transfer/`, `src/portable.mjs`
and the room `<store>/transfers/`. Changes no layout and migrates nothing. It stands beside `cli/storage.mjs`, which moves
test data and is unchanged. What it does for a person: [docs/transfer.md](../transfer.md).

## Context

1. What Orbit learns about a project is kept in the machine store of the computer that learned it. A new computer, a
   reinstall or a colleague starts from nothing, and pays again for every scan, every claim and every playbook.
2. Copying the store is not an answer. Beside the knowledge it holds what must never move: approvals, policies, sign-in
   state, session journals, absolute paths. And a copied record would arrive claiming what only the other machine can
   say: *verified*, *confirmed by four sessions*, *active*.
3. Every kind of knowledge already has an owner with a door of its own -- a validator, a reconciler, a lifecycle -- and
   the owners may not import one another (AGENTS.md). A transfer that wrote their files itself would be a second,
   weaker door into each.
4. Freshness was measured against **one** baseline per store: what each path hashed to when this machine last scanned it.
   A fact read elsewhere has no part in that. The next local scan would have moved the baseline, and a fact nobody here
   had looked at would have started reading as *fresh*.
5. A file somebody hands you is input from outside. It may be damaged, made by a newer Orbit, about another project, or
   written to harm.

## Decision

### One rule decides what travels

**What is true because of the repository's content travels. What is true because of this machine or this person stays.**
Everything below is that rule applied. A record's words, its evidence and what that evidence hashed to are content. How
many sessions saw it, who approved it, whether it is switched on and where the checkout lies are not.

So an import is never a restore. It is a set of candidates handed to each owner's own door, under a source every owner's
table calls unverified: `imported` (`src/portable.mjs`). What the record was *there* -- its source, its confidence, its
commit -- is kept in `origin` as provenance, and nothing here reads it as authority.

| Category | Lands as | What it can never bring |
| --- | --- | --- |
| architecture | `imported`, at most `possible` | *verified by the engine* |
| knowledge | `imported`, at most `observed`, with **no** session behind it | confirmations, a person's word, an organisation's rule |
| gaps | a `candidate`, once this machine's resolver agrees it is a gap here | a decision, an offer, a history |
| playbooks | the inactive draft of its id | a registration, a status, a verified stamp |
| engineering facts | `imported`, at most `observed`, with **no** session behind it | *enforced by a gate*, a team's decision |
| lessons | a `candidate` with **no** session behind it | *validated*, a person's instruction, the machines it was seen on |

The first session here that sees the same thing for itself takes a claim or an engineering fact over **from the start**,
and the first two take over a lesson, as they would have found it with nothing there. Importing one file ten times, or
from ten colleagues who all imported it from one, confirms nothing (`test/transfer-knowledge.test.mjs`,
`test/transfer-engineering.test.mjs`, `test/transfer-lessons.test.mjs`).

**What was learned on a machine is not always about the project.** A lesson read from test runs names the machines it was
seen on, and that name is taken out before it leaves; one that is about a machine stays. A person's sentence is never
rewritten, so a record of any kind whose own words name a machine, a folder on it or its user stays as well.

**A name is compared, a secret is recognised, and the two are not equally sure.** What this machine, the ones it tested on,
its folders and its user are called is known here to the letter, so those are looked for by value, a path in each spelling
that systems and shells have for one -- Windows' short names too, which are made by a rule (`namesThisMachine`,
`src/transfer/guard.mjs`); a name the repository says itself is not one of them, since the repository is where the file is
going. Nobody hands Orbit a list of its secrets, so those are looked for by shape: every shape its logs are masked by, a
few more that only a file which is carried away is held to, and the look of something drawn at random, which names no
issuer. Measured over seven million words of documentation that last one takes about a hundred for a token, nearly all of
them opaque ids, and it finds 88 to 100 in 100 of the usual kinds of 22 characters or more. It cannot tell a token in
hexadecimal from a commit, nor a password that is a word from a word, and the guide says so where a person decides what to
send.

**Where a subject has room for one record, the local one stands.** Two claims may contradict each other side by side and
be settled when they are read. An architecture fact, an engineering fact and a lesson are one per subject, so the
package's wording goes over one that a session here established only when a person asks for that by name.

**An import changes no answer this machine already had.** Rivals among claims are settled when they are read, so keeping
both records is not enough: ranked level with a claim made here that has gone stale or was only suggested, a package's
claim in a narrower context would have won. What a package brought therefore stands on a rung of its own under every
other (`carried`, `src/knowledge/vocab.mjs`), is asked beside this machine's claims and never through them, and wherever
a list is cut it is what goes first (`src/knowledge/query.mjs`, `derive.mjs`). A declaration can do the same harm without
contradicting anything -- that a subject holds one turns two claims that stood side by side into rivals -- so one that
speaks against what sessions here saw is a conflict and stays out (`src/knowledge/transfer/vocabulary.mjs`).
`test/knowledge-carried.test.mjs` holds it over two thousand drawn worlds: the answers from before come first, in their
order, saying what they said.

**Nor does it take the place of what is learned here next.** A room is bounded, and a bound that counts everybody lets
whoever comes first keep the others out: one package with 256 gaps in it, and this machine could not have written down
one of its own. So what a package brings is counted beside everything there is, and what a session here records beside
what sessions here recorded (`src/knowledge/ingest.mjs`, `opportunities.mjs`). At worst a room holds twice its number.

### Freshness is measured against what the record itself was read from

`origin.scopes` carries what each cited path hashed to when the record was read, and `src/freshness.mjs` holds an imported
record to that rather than to this store's baseline. An imported fact is therefore *fresh*, *stale* or *unknown* the
moment it lands, with no scan, and stays so through any number of local ones.

**An import writes no baseline, so it never passes for a reading.** That a project was scanned is true of a machine. The
first version of this carried it over: a package said whether its machine had scanned, and the import left that machine's
hashes where a scan leaves its own, so that the next `architecture ensure` would read nothing. An independent review took
that apart. One forged fact and that one word, and a checkout nobody here had ever read was CURRENT. A rollback could not
tell whose state it was taking away. And a folder the package knew nothing of was never looked for. What it saved was
half a second, once: a whole scan of 10,000 files takes 0.6, and reading one folder in forty again takes as long, since
the listing is read whole either way. So a checkout nothing here has scanned gets its first scan, and what that finds for
itself becomes this machine's own. After it, a path that only a package's facts cite is held to the hash it came with:
`ensure` looks there once when it has moved, and not at all while it has not (`src/architecture/facts.mjs`).

### The engine carries; the owners decide

`src/transfer/` knows no category. An owner's side is a **provider** built inside its own subject
(`transfer.mjs` in `src/architecture/`, `src/skill-factory/`, `src/engineering/` and `src/learn/`, and
`src/knowledge/transfer/`), handed in by one composition root (`skills/orbit-transfer/bind.mjs`), and answering the
contract in `src/transfer/providers.mjs`: list, select, serialize -- validate, compare, plan, apply, verify -- images,
revert. A category is one more provider and no change to the engine: the last two were added as exactly that.
`src/transfer/` imports only leaves and the store's primitives (`test/transfer-boundary.test.mjs`).

What both sides must say in the same words is a leaf, `src/portable.mjs`: the eleven states, the `imported` source, the
shape of `origin`, and one ordered table that weighs what arrives against what is here. **A date is never in that table**:
which side is newer is read off whose evidence still hashes to what it was read from, on this checkout, now.

### A package is whole, and is never trusted

One canonical JSON document (`src/transfer/package.mjs`). Two digests, because *the same knowledge* and *the same file*
are two questions: the content digest covers what the records say, and gives one package id to one content whoever
exported it; the file digest covers every other byte. Neither says who made it. A package says `unsigned` and `none` for
encryption, and every view repeats it.

`src/transfer/guard.mjs` holds the file to its rules before anything in it is believed: a regular file, its size before
it is read, its depth before it is parsed, no key an object answers to by itself, and byte for byte the one way Orbit
writes a document -- which is what refuses a repeated key, since a parser would keep one of the two and a checker might
have seen the other. A structural fault refuses the **whole** file. A record that breaks its *owner's* rules is `INVALID`
and is left out, because one bad record is no reason to lose the rest, and its id and rule are said without its words.

The same list holds a record on the way **out**: what would be refused there stays here, counted, with its reason. A
playbook's text is never masked. Text that somebody will follow is sent as it is, or not at all.

**A record speaks in no voice but its own.** What it says is printed among Orbit's own lines, for a person and for a
model, on the preview and from then on wherever it is read. So no text of a record may end a line, push one to where a
terminal would wrap it, or hold the placeholder that Orbit's commands name the plugin's folder by, which is filled in on
the way out (`speaksAsOrbit`, `src/transfer/guard.mjs`). A playbook's documents are documents, and are held to the
playbook validator instead. The owners' own constructors keep a sentence on one line, so nothing recorded here is lost by
it, and every list that shows an imported record says so beside it (`markOf`, `src/portable.mjs`).

### Which project it is, asked before anything else

`src/project/identity.mjs` gives each side only what another machine would arrive at by itself: a digest of the declared
id or the remote, and the first commits. `src/transfer/identity.mjs` turns the two into one row: SAME imports; RELATED (a
shared history under another identity) and UNKNOWN import once a person says they are one project; DIFFERENT lets nothing
in but playbooks, and only when they were asked for as such. The branch and the commit are said and never decide it.

### Two decisions are a person's

That a project known by another identity is this one, and that the package's word goes over what is here
(`--strategy=replace`). Each is held to the existing rule for a person's own act (`personAct`,
`src/protected/authorize.mjs`): Orbit Control's door, or a terminal where somebody reads the plan and types its id back.
Everything else is autonomous, because a transfer writes only the machine store, and nothing it writes is believed,
offered or run for having been written. None of the five protected boundaries is crossed.

**A terminal asks for a person; it proves none.** An agent can make a pseudo-terminal and type the id it was shown, and an
independent review did. It also gave a fork the team's address in that checkout's own Git configuration, and the two
matched with nobody asked. Neither is closed here, because neither opens anything. Whatever runs as this user already has
stronger ways in: `architecture record` puts a reading of its own over the same fact, as `certain`, and asks nobody, where
this leaves another machine's word, as `possible`, that one `rollback` takes back byte for byte. So the two steps keep an
agent that does as it is told from deciding, and anybody from doing it by accident; nothing is trusted for having passed
them. What has to be *proved* a person's goes through Orbit Control's door alone: an approval, a protected boundary,
activating a playbook. `personAct` takes that door already, for the day Control has a page for this.

Registering a playbook that arrived never activates it, even where the machine activates its own by policy
(`src/skill-factory/policy.mjs`): what a policy trusts is what was drafted here.

### A plan is what was shown

A preview is the whole of an import but its writes, decided by the same code, under an id over the file, the project, the
request and the revision of every local record it stands on. `--apply --plan=<id>` refuses when any of it moved
(`STALE_PLAN`). An apply without one makes its own. Either way each record is written only while what stands there is
still what the plan saw: one that moved in between is left as it is, and named. A session that was held up between that
look and its write is told before it writes ([below](#one-order-lets-it-be-finished-or-taken-back)).

### One order lets it be finished, or taken back

An import is a journal in `<store>/transfers/<trf-id>/`. Each batch is: *intent*, naming every record of it with what
stood there before; the writes, each through its owner's door and only while its record is still what the plan saw;
*done*, with what each was left as. A process that dies anywhere leaves a journal that says which batch was open, and the
records say which of it was written: running it again reads those back and writes the rest. Two sessions may share one
import: whichever has its turn reads the lines the other has added since, and goes on from there
(`test/transfer-transaction.test.mjs`, which kills an import after every single write it makes, and half-way through each
line it appends).

Knowledge and engineering keep a journal of their own, written before the record is. So an owner may be asked to finish
what its journal already says (`recover`) before anything is read back or withdrawn: otherwise a process that died
between the two, and was then rolled back, would leave a decision the next session carried out.

A rollback is the same order backwards, and writes over a record only while it is still exactly as the import left it.
It withdraws records from use; it does not erase the owners' append-only history.

Several things about it were wrong at first, and independent readings found most of them:

- **Going back needs no file but the journal.** It used to need the plan too, so one damaged file kept an unfinished import
  from being finished *and* from being taken back, and with it every later import from beginning. Going on still needs the
  plan and the package, because both say what is to be written; going back needs only what was, and the journal is what
  says it.
- **A rollback takes out one import's part, and what several had brought goes with the last** (`src/transfer/beneath.mjs`).
  Two packages from one project hold much the same records, so a later import writes over what an earlier one left, or
  finds the very same there and writes nothing; and somebody here may write between the two. Think of a record as a pile.
  An import that writes lays a layer on it, and one that finds its own word on top has a part in that layer from then on;
  what is written here takes the place of what was written here right below it; a rollback takes out its own import's
  part, wherever in the pile that lies, and a layer goes when nobody has a part in it; and what stands is the top of it.
  All that is asked of a rollback follows. Imported and taken back at once is as before. Several imports may be taken
  back in any order, and end the same, in what stands and in what is said of it: an earlier one, taken back first, leaves
  what a later one has a part in, and goes along when that one goes. What was written here and stands is never touched,
  and what an import had taken the place of comes back, though never the record of an import that is gone.
  It was a chain of cases at first, one for each order somebody had met, and every reading of it found another that none
  was written for: an older draft came back in the place of a newer one, a word of this machine's was lost for good, and
  whoever carried a project over on Monday and again on Friday, and took Monday's back, lost what Friday's file held as
  well, because that one had found it here and so had written nothing. Now it is read off the journals, which say who
  wrote over what and who found what (`found`), and it is held to that very pile, over histories drawn by lot in which
  people import, write, delete, register, forget and take back, the last of these cut short as well
  (`test/transfer-order.test.mjs`).
  It is not quite what would stand had that import never come. A later one might have written then what it left out,
  because something else stood here; and where it found its own word here, put there over one of this machine's by the
  earlier one, it might have left this machine's standing. To work that out would need its whole package again, and would
  decide once more what somebody has seen decided. So what the others did stands. Nothing of this machine's is lost by
  that, because it comes back with the last of them, and a file can be imported again.
- **An order is counted, never timed and never guessed.** Which of two imports came first is a number each is given
  under the lock when it begins. A clock is set back between two of them, and then a playbook somebody had edited here,
  and let a package replace, was not put back. When a rollback begins it writes down how many had begun by then, so
  whether one import was still there when another came is something to read.
- **Nothing there is not the same as changed, and what was decided here is looked up where it is kept.** The record of
  an import can be gone by the time that one is taken back: a file deleted by hand, or empty. It was called changed here
  and left alone, and what it had replaced stayed in the import's journal, where nobody looks. Putting that back writes
  over nothing, so it is put back (`leftAlone`, `src/portable.mjs`). But a draft that has been registered since, and a
  lesson that has been forgotten since, leave an empty place too, and there nothing comes back. Which of the two it is
  was inferred at first, from a time and from whose package a version had come out of, and both were wrong in some
  order. So an import notes beside each record how far such decisions had come, the number of versions a playbook has
  been given and how often a lesson was forgotten, and nothing is put back where that has moved. A rollback that is over
  and is run once more still makes what it says so, because a session that had lost its turn may have written one record
  after it was: so one it had put back, and somebody has deleted by hand since, is put back again.
- **One at a time.** While an import or a rollback is not over, no other begins: with two of them half done nothing can
  say which had left a record the way it is, as a database recovers what was cut short before it takes the next. Seeing
  that and beginning are one turn under the lock, because somebody else began between them when they were two.
- **What nobody can read is something.** A damaged file is left as it is by every strategy and every rollback, and
  named, and it stops nothing that is not about it. The commands about gaps refuse a room one damaged file is in, and so
  every transfer did, a rollback that had never touched a gap among them; now a transfer reads what can be read
  (`legible`, `src/knowledge/store.mjs`). Knowledge and engineering are the exception to the first half: their rooms put
  such a file right from their own journal before anything else is done with that record, whoever is about to do it. So a
  file is named by a command that still finds it damaged as it ends: a rollback had put one right, taken it out, and said
  that it was left exactly as it is (`damageHeard`, `src/store/guard.mjs`).
  Of a transfer's own journal the same holds, with one thing more. What an import found here already stands there and
  nowhere else, because no transfer writes into another's journal. Where that is damaged, taking another import back takes
  out what both had brought, and nobody could know. So the account of that one names the import that can no longer say what
  it had a part in, and what to do about it: its file, imported again, brings what is missing.
- **An account is of its day.** What an import had left out was told by `status` as it had been weighed, in words that say
  how things are: "here: orders are only placed here", of a fact that had been gone for a month. The words are of that
  day now. How a file compares with what is here is what `inspect` says.
- **What a run here found, a run here settles.** Asking a question here writes down the gaps it finds, and one may be found
  off a package's claims, or by following a claim of this machine's own through a relation only a package explained. With
  those taken back it is implied by nothing, or by something else. At first the rollback decided which, and closed it. Each
  way of deciding was wrong somewhere: a need keeps one of the ways that lead to it, so a gap that another way still
  implied was closed as implied by nothing; one that a person had opened again was closed over their word; one that was
  found by what a REPLACED word had meant stayed open, and nobody said so. What implies a gap is worked out in one place
  (`derive`, `src/knowledge/derive.mjs`), and what moves one is a run that has examined its subject (`discovered`,
  `src/knowledge/opportunities.mjs`). Whoever takes something away has examined nothing. So a rollback leaves such a gap as
  it is, and its account names it with the run that settles it, until one has looked again (`foundSince`,
  `src/knowledge/transfer/gaps.mjs`). That run has to know where it did not look: past the bounds of its walk, of its needs
  or of what it asks about, it closed gaps it had never come to, and leaves them now. Whoever runs what the accounts name
  is left with the gaps something here implies, and with no other: `test/transfer-gaps.test.mjs`, histories drawn by lot.
  A gap a package told of is still the package's when a run here only finds it again (`origin` on a gap means that its
  reasons are, word for word, what a package said), and goes with it. Reasons two packages gave for one gap are kept until
  the later one is taken back too, though the claims of the earlier are gone by then.
- **Whoever was held up is told before it writes.** A lock here is a lease: nobody can ask a session whether it is alive,
  so a lock older than a minute is taken for a dead one's and goes to the next. But a laptop that was closed goes on where
  it was, and so does a program that was stopped. An import that woke up had compared its records before it slept, and
  wrote over what a person had recorded in the meantime; a rollback took away all that a later import had brought. So a
  turn can be lost, and whoever has one asks for it right before each thing it writes, and once more as it ends
  (`turnsIn`, `src/store/lock.mjs`). A transfer that lost one lets the owner's journal be put right, and does that batch
  again on what is true by then. The same turn is what every other writer of these rooms takes, the lessons' among them,
  which had none: `learn forget` and an import could write one file at the same moment, and a lesson somebody forgot
  between the two halves of an import came back with the second.
  What is left is the instant between that look and the one call it is for. No file system writes *if* something else is
  still so, and a process held up for a minute exactly there writes, or takes away, one record. Knowledge and engineering
  lose not even that: a line of theirs that was written out of turn is known by its number, says nothing, and the next
  writer puts the record back (`inTurn`, `src/memory/journal.mjs`). Held by putting a session to sleep before every look
  at the lock, and in the instant after each, while others record, forget, finish, take back and import again
  (`test/transfer-turns.test.mjs`).
- **What the machine refuses is said, never thrown.** A full disk ended an import in a stack trace, left half a package on
  the very disk that had no room for it, and a lock nobody had signed: the next session waited ten seconds and was told of
  another one that did not exist. It is BLOCKED now, in one line that names no folder, with the way on under it; what could
  not be begun leaves nothing; and a lock that cannot be signed is given back (`src/transfer/machine.mjs`,
  `src/store/lock.mjs`). A test fills the disk at every write of an import and of a rollback, for that one write and for
  good (`test/transfer-disk.test.mjs`). A disk that can only be read was said to have lost a folder, because Node says no
  more than that of several folders it could not make in one go; the first of them is asked for alone then
  (`madeWhole`, `src/store/io.mjs`).
- **What may not be looked at is no empty room.** A folder this user may not enter, after a run under `sudo` or a backup
  that came back as somebody else's, answered every look as if nothing were in it. So an export left that room's records
  behind and ended well, on the computer somebody was about to give away, and `history` said nothing had ever been
  exported. A transfer asks for looks that say so (`strict`, `src/store/io.mjs`) and ends as BLOCKED. Every other command
  reads a store as it did. In the same way a store that is damaged, or was put where none may be, was a checkout that is
  not there: whoever stood in one was told to go and find it. What was found wrong is said now, and a package can still be
  looked at beside it. And no transfer opens the screen map any more, since nothing of it travels: a damaged one stopped
  them all.
- **A look takes no lock, so it finds out whether it was overtaken.** Two reads with another session's writes between
  them made a sound import one that had lost its package, and offered to take it back; and a record written that very
  moment one that nobody can read. So what one session writes in an order is read in the opposite one: the package, which
  goes last, before the journal that says its import is over, and that journal before the records it speaks of. Whether a
  record can be read is one look at it.
  An answer about every room takes many looks, and a whole import can come in, or go, between two of them. Nothing of one
  is written before a line in its journal says so, and a journal only grows. So how long each of them is, before the first
  look, and what they say after the last, tell whether one has come or gone meanwhile: then everything is looked at again
  (`watched`, `src/transfer/apply.mjs`). One that is still at it is not waited for. It is named beside the counts, as not
  finished: nobody here can see the other session, so never as cut short. What a session records by itself meanwhile is
  counted or it is not, one record at a time; nothing rests on it, because an import asks again under the lock.
  Held by letting another session bring one in, finish it or take it back between any two reads of every command, and
  comparing what is said with what was true at some moment of that (`test/transfer-looks.test.mjs`).

One of them is what the others had taken for granted: **a journal was believed for what it did not say.** One that had
lost its last lines said of records that stood that they were not written, and a rollback then left them for good. A
process that dies leaves every line it wrote; a power cut takes the end of a file, whole records of the last seconds and
the text of new files, in no order. So:

- what is written ahead is flushed ahead: the plan and the package before there is a transfer, each batch's *intent* before
  its first record, the line that says an import is over before its copy of the package goes. A file is found by its name,
  and the name is in its folder, so that is flushed with it;
- what takes the place of something is on the disk before it has that name, and what it replaces goes after: a record
  written over another, a playbook draft put where one was. The old text is then nowhere but in a journal, and nobody
  looks at an import again that is over (`src/store/atomic.mjs`). A record that is *new* is not waited for, nor is any
  other line: a wait for each of sixty thousand took half a minute where it was measured, what its loss leaves is what
  stood before, and the next point is for it;
- whoever goes on with an import, or takes one back, looks at what stands under every record it had planned: a record is
  known for the import's by what it says, where no line says so. What stood before one is known by its line alone, and
  never guessed at: an import's own record is not taken for what it wrote over;
- before writing anything, whoever goes on makes sure of what the other session wrote. That one can have been killed
  before it did: its line, or the very name of the transfer, is there to be read, and would be gone with the power, while
  what was written on the strength of it stands, and is no transfer's (`madeSure`, `src/transfer/room.mjs`; `emptied`,
  `src/skill-factory/lifecycle.mjs`);
- that an import was *taken back* is said once that is so on the disk: the folders its records went out of, what an owner
  keeps a journal of, and each record that was put back, whichever session did it (`madeSure`, `src/transfer/providers.mjs`).
  Those are a dozen or two flushes however many records went. For a while that line was flushed and what it says was not:
  a power cut brought a record back, nobody looks again at what is over, and whoever then imported the same file and took
  that back was told of the record that somebody here had changed it. Found by drawing histories by lot, once in a hundred
  of them; cut on purpose right after a rollback, in more than half;
- a record's file with nothing in it is no record, in every room where a record is one file, and nothing to refuse over
  (`blank`, `src/store/atomic.mjs`). Nor is what a room keeps of its last scan;
- what a whole store is found by is there with all it holds or not at all: the small file that says which project a
  checkout is, and the one that says what its store is. Whatever writes to a checkout first makes them, so they are flushed
  for every command and not for a transfer alone (`writeSurely`). A cut soon after the first import on a new computer had
  left both with nothing in them, and every command refused that store from then on, for ever.

That test also cuts the power, at every write and every flush of an import and of a rollback, and once more after that.
And it kills one session at each thing it was about to make sure of, lets another go on, and cuts the power then. Its
disk keeps what it was asked to keep and draws the rest by lot: how much of a file, and which of the names that were given
since their folder was last flushed (`test/fakes/power.mjs`). The disk it had at first kept every name, and so hid all of
the second point. That the commands do ask a real disk for as much is a test of its own (`test/transfer-e2e.test.mjs`).

### Asking for it takes more than one word, and the router would rather miss it

"Add the export endpoint" and "what are our knowledge gaps?" are both ordinary requests. Only *what is moved* and *that it
moves*, together, ask for a transfer, so a refinement of the prompt router may name a word it has to stand beside
(`with`) and a verb that has to act on it (`verbs`, `src/routing/intents.mjs`); each is a condition of its own.

The two mistakes do not cost the same. A request the router misses still meets the skill's description, which the host's
model reads, or `/orbit-transfer`. A prompt it takes for a transfer that is none loses the specialist it needed: the first
table counted `.orbit` both as the thing and as its movement, so "why did this UI test fail? `~/.orbit/projects/…`" went
to this skill and not to the failure analyst. A review found that, not the 120 prompts the table had been measured on:
none of their ordinary ones named the folder. Three rules came of it:

- *what* and *that it moves* are each said by a word of their own. Two things say both: the name of the file it travels
  as, `*.orbit`, and a phrase like "export orbit". The folder `.orbit` is no file of that kind;
- the more people use a word for something else, the more has to stand beside it: a word of Orbit's own needs a movement;
  "kiến thức", "architecture" or "lessons learned" needs the other computer as well;
- a prompt at work on something else -- a change, a test, a review -- is about that, unless it says all three.

Measured on 320 prompts written without sight of the table, a part of them set aside until it was finished: 72 of 120
requests are heard (14 of the 26 set aside), and one of 200 ordinary prompts is taken for one (none of the 64 set aside):
a ground station whose own files end in `.orbit`.

Another review read the table and wrote 118 prompts to be taken wrongly; 47 were. The table had let "this file" stand in
for the other computer, so "roll back the knowledge changes in this file" came here -- and those two words had not earned
one of the requests. "This file", "this skill" and "this backup" are whatever somebody has in front of them. They count in
three sentences now, each for what it says besides: what is missing is synced *from* the file, the skill is *not* to be
active, the backup is looked at *before* it is imported -- which is as often said of a database's, and taken for ours all
the same. 22 of the 118 are still taken: about an orbit, a file that ends so, or something named the way Orbit names what
it keeps. The numbers are held by what each prompt is labelled as, and
never by what the router made of it, and so is the rest of its answer: as if the table had no such rows
(`test/routing-corpus.test.mjs`).

## Consequences

- Adding a category means writing one provider inside its owner and one line in the binding. The owners' own rules reach
  the transfer by themselves: a stricter playbook validator is a stricter import.
- An imported record is weaker than the one it was made from, always. A team that wants its own word back on a new
  machine confirms it there, which is one session's work and not a scan of the repository.
- Whoever holds a package can read what the project learned. Encryption was left out rather than done by halves: a key
  that has to be passed around needs its own design. The format has the field.
- An imported playbook waits for a coordinated workflow to need it, and then for a person. There is no command that
  registers one, because there is none for a playbook written here either.
- Orbit Control has no page for this yet. It can call the same commands (`src/transfer/index.mjs`) when it does.
- Bringing a record in costs one journal line and one file, and nothing that grows with the project. Four things did: every
  scope was hashed by listing the tree for it, every batch read the whole journal and listed the claims' folder, and every
  write took the lock all projects of the machine share. For 62,000 records that was 168 seconds in and 129 back out;
  asked once each, it is 39 and 18. All four are in shared code, so `architecture ensure` and a question of the knowledge
  room are quicker on a large project whether or not anything was ever imported.
- Taking an import back asks of every record whether another import lies beneath it or above, so it reads the journals of
  the others: once each, whatever the number of its batches, and its own not at all for that. Read again for every batch,
  an import of 62,000 records could not be taken back: it ran out of memory. What is asked once a batch may cost what a
  batch is, and never what the whole is.
- A project's room holds 65,536 claims, where it held 4,096: a project's knowledge could not be carried whole otherwise. A
  question still reads the whole room, which at fifty thousand claims takes under a second, and no hook asks one. A
  project that needs more than this needs an index, not a larger number.

## Alternatives

- **Copy the project's room.** Fast, and it carries every approval, policy and absolute path with it (Context 2).
- **Re-derive everything on the new machine.** Free for what a scan derives, which is why
  `src/intelligence/`'s facts are not exported. Impossible for what sessions learned and a scan cannot see.
- **Keep the confirmations.** Four sessions there are four sessions nobody here can check, and a file that can be
  imported twice would count them twice.
- **Settle conflicts on the way in.** The knowledge room already keeps rivals and ranks them on every read. A transfer
  that chose would hide the disagreement it found.
