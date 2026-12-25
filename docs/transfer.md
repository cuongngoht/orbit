# Moving what Orbit knows to another machine

Orbit keeps what it learns about a project on the machine that learned it. `orbit-transfer` moves that knowledge -- the
architecture, the knowledge and its gaps, the playbooks generated for the project, how its code is built, and what its
test sessions taught -- to another computer as **one file**, and brings it in there without disturbing what that computer
already knows.

It needs nothing but the plugin: no Orbit Control, no server, no network. Why it is built this way:
[ADR 0066](adr/0066-what-a-project-learned-travels-and-what-a-machine-or-a-person-decided-stays.md).

## Contents

[The idea in one table](#the-idea-in-one-table) · [Walkthrough: two computers](#walkthrough-two-computers) ·
[Asking for it](#asking-for-it) · [Commands](#commands) · [What can leave](#what-can-leave) ·
[What never leaves](#what-never-leaves) · [Reading a comparison](#reading-a-comparison) ·
[Strategies](#strategies-when-the-two-sides-disagree) · [Whose project is it](#whose-project-is-it) ·
[Playbooks after an import](#playbooks-after-an-import) ·
[When it stops half-way, and taking it back](#when-it-stops-half-way-and-taking-it-back) ·
[Trust and security](#trust-and-security) · [The package](#the-package) ·
[How much, and how long](#how-much-and-how-long) · [Which command moves what](#which-command-moves-what) ·
[Troubleshooting](#troubleshooting) · [Compatibility](#compatibility)

## The idea in one table

What is true because of the repository's **content** is true on every machine that has the repository, so it travels. What
is true because of **this machine or this person** is not, so it stays.

| Travels | Stays |
| --- | --- |
| facts, claims, gaps, lessons, the text of a playbook | how many sessions confirmed something, and on which machines |
| the repository paths each was read from, and what those files hashed to | what a person approved, dismissed, switched on or off |
| the commit it was read at, how sure that machine was, and that a person there had said it (never who) | registrations, activations, policies, limits |
| | credentials, sign-ins, sessions, journals, and what the machine, its folders and its user are called |

So an import is a set of **candidates**. Each goes through the same door a new record on this machine goes through, and
the part of Orbit that owns it decides what it is worth here.

## Walkthrough: two computers

On the machine that knows the project, inside its checkout:

```bash
node <plugin-root>/cli/transfer.mjs export --all            # what would leave, what stays, and why. Writes nothing
node <plugin-root>/cli/transfer.mjs export --all --apply    # writes the file, and says where
```

```text
WRITTEN       the package is written, and was read back whole
PROJECT       product · main at 61b81ec9a659
IDENTITY      confirmed (prj-1c8cf64a5ca4) — another checkout of it is recognised by itself
LEAVES                                         records  stay
              Relations this project declared        0     0
              Architecture facts                     4     0
              Knowledge claims                       2     0
              Knowledge gaps                         1     0
              Generated playbooks                    1     0
              Engineering facts                      1     0
              Learned lessons                        2     0
NEEDS         the machine it goes to has to bring, by itself:
                ledger.inspect — 2 record(s) of gaps and knowledge need it
PACKAGE       pkg-3f01091d6da5 · 11 record(s) · 8.0 KiB · neither encrypted nor signed: whoever holds the file can read it
```

Carry the file over the way you would carry any private file. On the other machine, inside its own checkout of the same
project -- any folder, any operating system, any branch:

```bash
node <plugin-root>/cli/transfer.mjs inspect <file>          # what it is, whose, and how it compares with what is here
node <plugin-root>/cli/transfer.mjs import <file>           # exactly what an import would do, under a plan's id
node <plugin-root>/cli/transfer.mjs import <file> --apply --plan=<pln-…>
```

Write a Windows path in double quotes, `"C:\Users\An\project.orbit"`: Git Bash drops a backslash that stands bare. A line that
Orbit prints is quoted already.

```text
PREVIEW       nothing is written yet — this is pln-2752752b61b7
INTEGRITY     VALID — it is whole, just as it was made
PUBLISHER     UNSIGNED — nothing says who made it, so nothing in it is verified here
ENCRYPTION    NONE — whoever holds the file can read it
PROJECT       MATCH — both checkouts are bound to one project (prj-1c8cf64a5ca4)
REVISION      main at 61b81ec9a659 — this checkout has moved on since
COMPARED                           incoming  new  same  older  newer  conflict  stale  waits  blocked
              Architecture facts          4    3     0      0      0         0      1      0        0
              Knowledge claims            2    2     0      0      0         0      0      0        0
              Knowledge gaps              1    1     0      0      0         0      0      0        0
              Generated playbooks         1    1     0      0      0         0      0      0        0
              Engineering facts           1    1     0      0      0         0      0      0        0
              Learned lessons             2    2     0      0      0         0      0      0        0
READY         Architecture facts: 4 will be added — 1 of them as stale: what it was read from has changed here
```

Afterwards the answer says what came in and what to look at next. Nothing in that list is run for you. If it was a
mistake:

```bash
node <plugin-root>/cli/transfer.mjs history
node <plugin-root>/cli/transfer.mjs rollback <trf-…>
```

## Asking for it

In a host, ask in English or Vietnamese; the skill picks the command, runs it, and says what it answered. Say what is to be
moved and that it moves, or to which computer. A request in other words reaches the skill when the host's model picks it
by its description; starting with `/orbit-transfer` always does.

| English | Tiếng Việt |
| --- | --- |
| `/orbit-transfer export all` | `/orbit-transfer export all` |
| Export everything I learned about this project | Xuất toàn bộ kiến thức dự án để chuyển sang máy khác |
| Export the architecture and the knowledge gaps | Export architecture và knowledge gaps |
| Only export the skills Orbit generated | Chỉ export những skill Orbit đã tự tạo |
| Check this backup file before importing it | Kiểm tra file backup này trước khi import |
| Import the knowledge from my old machine | Import kiến thức từ máy cũ |
| Sync the knowledge that is missing here from this file | Đồng bộ những kiến thức còn thiếu từ file này |
| Import this skill but do not activate it | Import skill này nhưng chưa kích hoạt |
| Undo that import | Hoàn tác lần import vừa rồi |

## Commands

Every command is run inside the project's checkout, and takes `--json`. `inspect` and `verify` also work anywhere, and
then say what the file is without comparing it. What `status` says of records that an import had left out (STANDS and
REVIEW, `compared`, `stands` and `review` in the JSON) is as they stood on the day it was done; how a file compares with
what is here now, `inspect` says.

| Command | What it does | Writes |
| --- | --- | --- |
| `list` | what is kept here that could leave, what stays and why. With `--only=…`, every record by name | nothing |
| `export` | a preview of one package. `--apply` writes it | with `--apply`: one file, and one line about it |
| `inspect <file>` | what a package is, whose project, and how every record compares with what is here | nothing |
| `verify <file>` | whether it is whole, and whether every record holds to its owner's rules. Exit 1 when one does not | nothing |
| `import <file>` | a preview, under a plan's id. `--apply` does it | with `--apply` |
| `import <trf-…> --apply` | finishes an import that stopped, as it was planned | yes |
| `history` · `status <trf-…>` | every transfer of this project; what one of them came to | nothing |
| `rollback <trf-…>` | takes back what an import wrote and nobody has changed since | yes |

### Choosing records

| Flag | Asks for |
| --- | --- |
| `--all` | everything that may leave (`export`) |
| `--only=<category>,<category>` | those categories, any number of them: `architecture`, `knowledge`, `gaps`, `skills`, `engineering`, `lessons` |
| `--skill=<id>` or `--skill=<id>:<version>:<digest>` | one playbook, or one version of it; several with commas |
| `--provides=<capability>` | the playbooks that provide that capability |
| `--with-dependencies` | what the chosen records need as well: the playbooks a playbook needs, what describes a claim's subject |
| `--except=<id>,<id>` | all of that but these records, by the id `list --only=…` gives them (`export`). The file says how many were left out, and never which |
| `--drafts` | playbook drafts too, which the package marks as unverified (`list`, `export`) |

### Everything else

| Flag | On | Means |
| --- | --- | --- |
| `--apply` · `--dry-run` | `export`, `import` | do it · say what it would do (the default, spelled out) |
| `--output=<folder or file.orbit>` | `export` | where to put it. Never inside a repository, never over a file |
| `--plan=<pln-…>` | `import` | do exactly what that preview said, or refuse because something moved |
| `--strategy=<name>` | `import` | what to do where the two sides disagree ([below](#strategies-when-the-two-sides-disagree)) |
| `--map=<prj-…> --human` | `import` | a person says that two identities are one project ([below](#whose-project-is-it)) |
| `--reuse-skills` | `import` | bring playbooks in from another project |

Exit codes are Orbit's own: 0 done (a preview included), 1 `verify` found a record that breaks a rule, 2 REFUSED,
3 BLOCKED.

## What can leave

| Category | What it holds | How it lands |
| --- | --- | --- |
| `architecture` | modules, boundaries, dependencies, capabilities, technologies, the system graph's nodes and relations, and what each leaves unknown | source `imported`, confidence `possible`: shown as context, never acted on by itself |
| `knowledge` | claims about this project, each with its context, its evidence and what it leaves unsettled; the relations this project declared | source `imported`, at most *observed*, confirmed by **no** session here |
| `gaps` | capabilities something needs and nothing provides, with why and what would prove it | a candidate nobody has decided about |
| `skills` | the playbooks generated for this project: `SKILL.md`, its references, its `workflow.json`, its manifest | an inactive **draft** ([below](#playbooks-after-an-import)) |
| `engineering` | how this project builds code: its conventions, rules, places and the gates that hold them, each with the files it was read from | source `imported`, at most *observed*: shown after everything a session here knows, and never a rule |
| `lessons` | what its test sessions taught -- which case stops where, on which build -- and what a person asked to have remembered | a candidate with **no** session behind it: `learn recall` offers it, marked; no session opens with it and no recommendation rests on it |

Where the other kinds of gap live, since Orbit has one word for each and a transfer invents none: a question nobody could
answer about the architecture or a claim is that record's own `unknowns`, and travels with it; a workflow gap is worked
out by the skill factory whenever a workflow asks, and is stored nowhere.

**Not exported, because it is cheaper to read again than to carry:** which technologies and integrations a project uses
(`cli/intelligence.mjs`), which a scan re-derives from the checkout.

**Not this command's:** test data -- screens, controls, plans, cases -- moves with `cli/storage.mjs`
([below](#which-command-moves-what)).

### What stays, and why

`list` and `export` count every record that stays, with its reason. It is named by its id and never by its words, because
its words may be what is wrong with it.

| Reason | Where |
| --- | --- |
| holds a value shaped like a credential · names a machine it was learned on, a folder there or its user · cites a path outside the repository · is larger than one record may be · holds characters a reader would not see · holds a text that could pass for Orbit's own words · breaks its owner's own rules · was left out by name (`--except`) | everywhere |
| came from a host's own memory of a session | architecture, knowledge, engineering |
| was read from this machine's stored configuration, and cites nothing in the repository | architecture |
| is declared by an organisation or an extension, which the other machine needs for itself | knowledge |
| is no gap any more · a person here dismissed it | gaps |
| archived, switched off or quarantined here · still being evaluated · written for one task · a draft (`--drafts` takes it) | skills |
| was contradicted since · gave way to a newer one · is about a machine · is about records only this store keeps | lessons |

**Which names those are is known, not guessed**: this computer's, and every machine's that a test run or a lesson here says
it happened on; your account's, and your home folder's; and your home, the store and the checkout as paths, in the
spellings systems and shells have for one (`~/work/product`, `C:\Users\you`, `C:\Users\YOURNA~1`, `/mnt/c/Users/you`,
`%2Fhome%2Fyou`). A record that says one of them stays, and a branch called after one is not named in the file. The
exception is a name the repository says itself: whoever has the repository has read it there. Any other name -- a
customer's, a colleague's, a server's, or your own spelled another way than your account is -- is a word like any other to
Orbit, so look at what leaves before you send it to somebody (`list --only=…`).

A lesson learned from runs says on which machines it was seen. Those names are taken out before it leaves (*stops at step 3,
on another machine*). A sentence a **person** typed is never rewritten, so one that names a machine does not leave.

## What never leaves

Whatever is asked for: credentials, tokens and sign-ins · approvals, decisions and policies · sessions, confirmations and
journals · test runs, their evidence and the notes beside them · registrations and activations · installed tools, running
processes and sandboxes. No part of Orbit that keeps one of these is ever asked for it. What somebody wrote into a
record's own sentence is another matter, and is looked for ([below](#trust-and-security)).

## Reading a comparison

Each record of a package is in exactly one state. It is decided by what the two sides say and by what the files they were
read from hash to **now, here** -- never by which has the later date. The table a preview prints counts them in eight
columns, each a word about the package's record. Below it, what is left for you to look at is listed under REVIEW, each
under its state's own name; STANDS says how many gave way to what is here, and why: what this computer read later, what
somebody here decided, a gap that something here already closes. `--strategy=review` lists every one of both, and writes
nothing.

| State | Counted under | Means | By default |
| --- | --- | --- | --- |
| `NEW` | new | nothing here says it yet | added |
| `STALE` | stale | nothing here says it, and what it was read from has changed here | added, and reads as stale: *read it again*, never *false* |
| `MISSING_DEPENDENCY` | waits | it needs something nothing here provides yet | added, and says what it waits for |
| `IDENTICAL` | same | it is already here | left |
| `LOCAL_NEWER` | older | what is here was read from this tree as it is now and the package's was not, or a person here already decided | left, and counted under STANDS |
| `INCOMING_NEWER` | newer | the other way round | refreshed only when what is here came from an earlier import |
| `CONFLICT` | conflict | both speak about one thing, they disagree, and nothing here settles which is right | left; both sides are shown |
| `MISSING_EVIDENCE` | blocked | it cites a file this repository does not track | left |
| `POLICY_BLOCKED` | blocked | a policy on this machine does not allow what it needs | left |
| `INCOMPATIBLE` | blocked | it was made for another engine, or what is kept here under its name cannot be read | left |
| `INVALID` | blocked | it breaks its owner's own rules | left |

Two contradicting **claims** are not one overwriting the other. Orbit keeps both when you ask it to (`--strategy=merge`),
and settles which one to believe every time somebody asks, from what each stands on. A claim that came in a package stands
under every claim made here, the weakest and the outdated included, so an import never changes an answer you already had:
it answers where you had none, and is named beside yours (`outranks … (carried)`) where the two differ. A session here that
sees the same thing takes it over, and from then on it counts like any other.

What a **relation** means is held to the same rule. A package may say that a subject has only one of something; where this
computer holds two side by side, that would make rivals of them and take both answers away, so the row is a `CONFLICT` that
names the two, and the claims come in without it. A vocabulary file of your own settles it.

## Strategies: when the two sides disagree

| `--strategy=` | Adds | Refreshes an earlier import | Where they disagree |
| --- | --- | --- | --- |
| `preserve-local` (default) | what is missing, stale or waiting | yes | keeps the local record |
| `skip` | only what is missing and unchanged here | no | keeps the local record |
| `merge` | as the default | yes | keeps the package's word **beside** the local one, where its owner can hold both |
| `review` | nothing | no | lists every record that is not simply here already, and why |
| `replace` | as the default | yes | the package's record replaces the local one |

`replace` is a person's decision: it is asked for at a terminal of their own, where they read the plan and type its id
back. It works on architecture facts, engineering facts, lessons and drafts. It never replaces a claim, a gap somebody
decided about, or a registered playbook, and it never brings back a lesson somebody here forgot.

Claims and gaps are the two that can stand side by side, so they are what `merge` is for. An architecture fact, an
engineering fact and a lesson are each **one per subject**: of two wordings one stands, and it is the one learned here.

## Whose project is it

An import asks first whether the package is about this project. The folder, the user name and the machine say nothing
about that, so they are never asked.

| Match | When | What may come in |
| --- | --- | --- |
| `MATCH` | the same remote, or the same declared project id. Another branch or another commit is still a match, and is said | everything |
| `RELATED` | a shared first commit under another identity: a fork, a template's copy, a repository whose address changed on one side | everything, once a **person** says the two are one project |
| `UNKNOWN` | one side has no remote and no declared id, or is a shallow clone | the same |
| `DIFFERENT` | another project | playbooks alone, and only with `--reuse-skills` |

To say that two identities are one project takes two lines. The refusal prints the first, which only shows what would come
in and may be run by anybody. That preview ends with the second, which a person runs in a terminal of their own:

```bash
node <plugin-root>/cli/transfer.mjs import <file> --map=<prj-…>
node <plugin-root>/cli/transfer.mjs import <file> --map=<prj-…> --human --apply --plan=<pln-…>
```

The second shows the plan again and asks for its id. An agent's shell has no terminal, so the line is refused there, and
the skill has the agent stop and hand it to you.

**That step is meant for you. It is no proof that it was you.** A program that runs under your account, and sets out to,
can make itself a terminal and type the id it was shown. It can also change the remote your checkout names, and `MATCH` is
decided by that. So the step keeps this from happening by accident or without a word to you, and what comes in is no more
trusted for having passed it: it is marked as another machine's word, it starts nothing, and one `rollback` takes it back.

A repository that has no remote on purpose can be recognised by itself all the same. Give it the same id on each machine,
**before Orbit is first used there** -- a checkout keeps the identity it was first bound to:

```bash
node <plugin-root>/cli/init.mjs . --project-id=<the same id on every machine>
```

## Playbooks after an import

An imported playbook is instructions somebody else's machine wrote. It lands as a **draft**: nothing offers it, nothing
runs it, and no import ever changes that.

```text
IMPORTED_DRAFT ──► a workflow here needs it ──► held to the contract, again ──► registered: verified ──► a person ──► active
```

1. **The import checks it as a draft written here is checked** (`node cli/skill-factory.mjs verify <id>` runs the same
   rules): its frontmatter, its manifest, its workflow, the tools it asks for, instructions that try to take a reader
   over, anything shaped like a secret, and whether a playbook that ships already has its name.
2. **The import says what it waits for here**, capability by capability:

   | Word | Means |
   | --- | --- |
   | `AVAILABLE` | something here provides it |
   | `MISSING_PROVIDER` | nothing here does |
   | `MISSING_CONFIGURATION` | what could provide it is here and not ready |
   | `DISABLED` | what could provide it is here and switched off |
   | `POLICY_RESTRICTED` | a policy keeps what could provide it off |
   | `UNKNOWN` | nobody has looked yet |

3. **A coordinated workflow that needs its capability** finds the draft, holds it to the contract once more and registers
   it. That leaves it `verified`, and still not used -- even where this machine activates its own playbooks by itself.
4. **A person activates it** in Orbit Control (Automation).

Read a draft with `node cli/skill-factory.mjs draft <id>`; list them with `drafts`.

One playbook of a name stands at a time. While a version of it is registered here, an imported one waits as a draft
beside it: archive the registered one in Orbit Control, and the next workflow that needs the capability takes the draft.

Playbooks are the one category that may cross to **another** project, with `--reuse-skills`. They land the same way: as
drafts, held to that project's own rules.

## When it stops half-way, and taking it back

An import writes in batches, and says in its own journal what it is about to write before it writes it. A machine that
goes to sleep, a full disk or a closed terminal leaves an import that **knows how far it got**:

```bash
node <plugin-root>/cli/transfer.mjs history                       # IMPORTING, and how many records are in so far
node <plugin-root>/cli/transfer.mjs import <trf-…> --apply        # finish it, as it was planned
node <plugin-root>/cli/transfer.mjs rollback <trf-…>              # or take back what it wrote
```

What the machine itself refuses, such as a full disk or a folder a sandbox keeps closed, ends as BLOCKED (3) in one line,
and under it are the same two ways on: make room, then run one of them. An export that cannot be finished leaves no file,
and one that was killed at most a half-written one, whose name ends in `.new` and which nothing reads as a package: in
Orbit's own folder the next import clears it away, beside an `--output` of yours you may delete it.

**Other sessions may go on working here** while an import or a rollback runs. What one of them records in the meantime
stands: it is left alone, and named. That holds for a computer that was closed in the middle and opened an hour later as
well. The import finds out that others have had their turn before it writes anything more, and goes on from what is there
by then. (Stopped for a minute or longer in the very instant between asking and writing, it can still write that one
record; [the decision](adr/0066-what-a-project-learned-travels-and-what-a-machine-or-a-person-decided-stays.md#one-order-lets-it-be-finished-or-taken-back)
says why no more can be promised.)

Until one of the two is done, no other import starts and no other one is taken back: with two of them half done, nothing
could say which had left a record the way it is. And `list`, `export` and `inspect` say UNFINISHED beside what they
count: some of its records may be among these and some not, so a file made then may hold half of what it brought.
Importing the very same file again finishes it too, and is the way where the import's own copy of the package is gone.
**Taking it back takes its journal and nothing else**: so where its plan or its copy is damaged, `rollback` is still a
way out, and the file can then be imported again.

**A power cut** takes more than a closed terminal does: the last things written, in no order. So what an import announces
is on the disk for certain before a record of it is written, what takes the place of a record you have is there before the
old one goes, and finishing an import or taking it back looks at what is really in the store, whatever the journal has kept.
A rollback says that it is over once all it did is on the disk, and nothing it took out comes back.
An import does not wait for each record it writes: with sixty thousand of them that alone took half a minute where it was
measured, and a disk that is slower to confirm takes many times that. So where the power goes within half a minute or so of
an import that said it was done, a record written in that time may be missing, or be as it was before, and of a small import
that is all of them: import the same file again, and it writes what is not there.

**Importing the same file twice** changes nothing: what it brought is already here, what somebody here has changed or
forgotten since stays as they left it, no session is counted, no playbook gets another version, and no second transfer is
begun. So it is with any file that brings nothing new. Nothing is remembered of it, and taking back the import that did
bring its records takes them away: import the file again, and they are here again.

**A rollback** takes out what that import brought. What is still as the import left it goes, and what a `replace` or a
refresh had taken the place of comes back, also where nothing stands there any more. What somebody here has written or
decided since is **kept, and named**: a record that was changed, a claim that a session here has since confirmed. A
playbook that was registered since stays registered and a lesson that was forgotten since stays forgotten: nothing is put
back beside them.

A gap that a session here has since found by what the import brought, by one of its claims or by what it said a relation
means, is this machine's own record, and stays. Whether something else here implies it, only a run that looks at its
subject can say. So the rollback names each such gap under FOUND SINCE, and gives the `knowledge verify` that looks again
under NEXT: it closes a gap that nothing here implies any more (`stale`). Until somebody has run it, `status` goes on
naming them.

What the import had left out, because something else stood here, does not come in by itself when that goes: import the file
again.

A file that is damaged is left as it is, and named. Of a claim or an engineering fact, though, its room keeps a journal,
and puts such a file right from that before the rollback comes to it, as it does whenever something is recorded about
it. What the file held is then in the `.bak` beside it. One that you may not open at all, because it belongs to somebody
else, stops the rollback instead (BLOCKED, 3) and is named by that: see to it, and run the rollback again.

Imports can be taken back in **any order**, and end the same. Two files of one project hold much the same records, so two
imports often have a part in one: the later one wrote over it, or found it here already, word for word. Such a record
goes **with the last of them**. The earlier one, taken back first, says which one it was left to (PASSED ON); the later
one says how many went along with it (ALONG); and what stands then is what stood before either. A gap two files gave
reasons for keeps the reasons of both as long.

What an import found here already is written in its own journal alone. Where that is damaged, taking back another one takes
out what both had brought. It then names the damaged one (DAMAGED): import that one's file again, and what is missing of it
comes back.

You have only the file, and not the `trf-…`? `inspect <file>` says under BEFORE which imports brought it in here, when,
and whether they still stand.

A rollback takes records out of **use**; it is not an eraser. The knowledge journal is append-only, so the withdrawn claim
stays in it as history, and a `.bak` beside a file may hold its previous version.

## Trust and security

- **A package is untrusted input, every time.** It is opened by strict rules before a word of it is believed: its size,
  its depth, its exact spelling, every field, every path, both digests. Anything wrong refuses the whole file, with
  nothing written. A record that is only wrong *for its owner* is marked `INVALID` and left out.
- **A digest proves the file is whole. It proves nothing about who made it.** Anyone can compute one, so packages say
  `UNSIGNED`, and nothing in one is ever verified for having been in it.
- **It is plain text.** Whoever holds the file can read what your project learned. It is written readable by you alone
  (mode 0600, where the system has modes) and outside every repository. To protect it on the way, use what you already
  trust for private files. This release encrypts nothing, and says so.
- **Nothing in a package runs.** Importing never starts a scan, an install, a workflow or a playbook, and never opens a
  network connection: not through git either, in a clone that fetches the files it lacks when they are asked for
  (`git clone --filter`). A playbook's text is refused when it looks like it is trying to take a reader over.
- **Text in a record is still somebody else's text.** An imported statement is shown to a model as unverified context, and
  every list of what is known here marks it as imported. It cannot speak as Orbit: a record whose text runs over several
  lines, or holds the placeholder Orbit's own commands name its folder by, is `INVALID`, so nothing in a package starts a
  line of its own in what Orbit prints. Read a package from somebody you would not take a patch from the way you would
  read that patch.
- **Secrets are looked for on both sides, by their shape.** Leaving, a record that holds something shaped like a credential
  stays, and is never masked and sent. Arriving, such a record is `INVALID`. The value is printed in neither case.
  - *Found:* whatever Orbit masks in its own logs ([`src/scrub.mjs`](../src/scrub.mjs)) -- `password: …`,
    `client_secret=…`, a bearer token, a connection string --, a private key, a password in an address, one told in a
    sentence in English or Vietnamese (*the password is …*), a field called after a secret, and a token that looks drawn
    at random, whoever issued it: measured, 88 to 100 in 100 of 22 characters or more, and 73 in 100 of 20.
  - *Not found:* a token written in hexadecimal, which looks like every commit and digest here, and a password that is an
    ordinary word.
  - So it is no reason to skip looking at `list --only=…` before sending a file to somebody. `export --except=<id>` keeps
    back what you find there, and says (STILL NAMED) when something that leaves still speaks of it, as a gap does of the
    claims it came from.
- **Two things ask for a person**, at a terminal, reading the plan and typing its id: another identity for the same project,
  and `--strategy=replace`. A terminal cannot prove who types ([what that means](#whose-project-is-it)), so nothing here
  rests on it. Everything else an agent may do. The reason is the same for both: nothing an import writes is believed,
  offered or run for having been imported. What has to be proved a person's, such as activating a playbook, is done in
  Orbit Control.

## The package

One JSON document, written one way: keys sorted, no spaces, records in id order. The same records give the same file on
every machine, but for when it was made.

```text
format · formatVersion        "orbit-transfer", 1
packageId                     pkg- and the first 12 characters of the content digest
createdAt · engine            when, and by which version of Orbit
project                       who it is about: a digest of the remote or the declared id, the first commits, the branch (unless it
                              is called after its author, or in characters that do not show), the commit
selection                     what was asked for, of what is there
categories.<name>             { schemaVersion, entries: [{ id, digest, value, origin }] }
manifest                      counts · what the destination has to bring itself · what stayed behind, by reason
integrity                     sha256 · contentDigest · fileDigest · encryption: none · signature: none
```

- **`contentDigest`** covers what the records say, and nothing about when or where they were read. Exporting twice, or
  exporting what was imported, gives the same one.
- **`fileDigest`** covers every other byte, so nothing in the file can be edited and still open.
- **`origin`**, beside a record and never in its digest, says where it was read: the commit, the time, how sure that
  machine was, and what each cited path hashed to. This is what lets the other machine tell *still true* from *has
  changed* without scanning the repository.
- `project` holds digests, a branch and commits: no address, no path, no name.

Limits, all checked before the work they bound: 128 MiB a package, 256 KiB a record, 200,000 records, 64 categories,
16 levels deep, 1,024 characters a path.

What a transfer remembers is in one room of the machine store, `<store>/transfers/`: the packages exported here, and one
folder per import or export with its journal. The package an import brought is kept only until the import is over.

## How much, and how long

Measured on Linux with four cores, 15 GB of memory and Node 22, each command a process of its own over a real git
repository. Run it on your own machine with
`ORBIT_BENCH=1 node --test --test-reporter=spec test/perf/transfer.bench.mjs`.

| | small | medium | large |
| --- | --- | --- | --- |
| files in the repository | 200 | 2,000 | 10,000 |
| architecture facts · claims | 100 · 500 | 1,000 · 5,000 | 10,000 · 50,000 |
| gaps · playbooks | 10 · 5 | 50 · 50 | 200 · 300 |
| engineering facts · lessons | 20 · 10 | 200 · 100 | 1,000 · 500 |
| the file | 0.4 MiB | 3.8 MiB | 37 MiB |
| `export --all --apply` | 0.4 s | 1.6 s | 12 s |
| `inspect`, or a preview of the import | 0.4 s | 1.2 s | 8.2 s |
| `import --apply` | 0.8 s | 4.6 s | 39 s |
| the same import again | 0.4 s | 1.3 s | 9.0 s |
| `rollback` | 0.4 s | 1.8 s | 18 s |
| an import over an earlier one, with every fact and claim changed since | 1.5 s | 10 s | 101 s |
| `rollback` of both, the earlier one first | 0.8 s | 3.5 s | 32 s |
| the longest another session was kept waiting | 0.3 s | 0.4 s | 2.1 s |

- **The machine decides.** Another one of the same size took 70 seconds for the large import and 38 to take it back. What
  only reads took about a third longer there.
- **Memory.** Each command of the large project was also run with its heap held to 384 MiB, and finished; an import that
  writes over all of an earlier one, and taking either of the two back, needed 768. The file is read whole, which is why
  its size is limited before a byte of it is read.
- **Another session goes on working meanwhile.** An import holds the project's store for one batch of 200 records at a
  time, never for all of them.
- **What a room holds is bounded as well**: 65,536 claims and 256 gaps a project. An import that would not fit is refused
  (`NO_ROOM`) and leaves nothing behind, not even a folder. What a session here records is held to the same numbers but
  counted beside what sessions here recorded alone: a package that filled the room does not stop this machine learning.
- **After it.** No hook reads the claims, so a prompt takes as long as it did. A question reads them all: over fifty
  thousand, `knowledge claims` and `knowledge verify` answer in under a second and `context` in about three.

## Which command moves what

| | `cli/storage.mjs` | `cli/transfer.mjs` | Neither |
| --- | --- | --- | --- |
| Moves | **test data**: screens, controls, plans, cases | **what Orbit learned**: architecture, knowledge, gaps, playbooks, engineering facts, lessons | registrations, activations, policies, approvals, credentials, test runs and their notes |
| From, to | this checkout and this machine's store | one machine and another | each machine's own |
| Decided by | a person, for writing into the checkout | anyone; a person where [identity or replacement](#trust-and-security) is at stake | a person, in Orbit Control |
| What arrives is | the same files | candidates, held to the rules here | — |

A generated playbook therefore has two lives. Its **text** is portable, and `transfer` moves it. Its **standing** --
registered, active, trusted -- is each machine's own, and is earned again on each.

## Troubleshooting

A refusal says what is wrong, writes nothing, and where there is a way on it ends with the line that takes it.

| It says | Because | Do |
| --- | --- | --- |
| *no Git checkout of one can be seen here* | the command was run outside the project, or `git` is not to be found: a desktop client may bring one of its own and keep it to itself | run it inside the project's checkout, with git installed |
| *invalid store configuration at …* · *invalid checkout binding at …* | one of the two small files by which Orbit knows this project's room is damaged. Nothing it learned is in them | move that file out of Orbit's store (`~/.orbit/projects`): the next command that writes makes it again. Where somebody declared an id for the project, say it again before anything else: `node <plugin-root>/cli/init.mjs . --project-id=<id>` |
| *this package is not about this project, as far as anything here can tell* | it is a fork's, a repository with another address, or another project's: the sentence goes on to say which | run the line it prints, and read [whose project is it](#whose-project-is-it) |
| *only a person can say that it is* · *only a person decides that* | an identity, or `--strategy=replace` | a person runs the printed line in a terminal of their own |
| *--human needs a terminal a person is typing in* | an agent's shell has none, and neither has a pipe | the same |
| *what an import would do here is not what that preview said* | something moved between the preview and the apply | preview again, and read what changed |
| *not finished, and nothing else is brought in or taken back until it is over* | an earlier import, or taking one back, was cut short, or another session is at it now | look at it twice with `status <trf-…>`: where its counts grow, wait. Otherwise run a line it prints: it finishes that one, or takes it back |
| *the package is not whole* · *not written the way Orbit writes one* | the file changed after it was made: a hand, an editor, a bad copy | copy it again, or export again. A package cannot be repaired by hand |
| *not valid JSON* · *not valid UTF-8 text* · *not an Orbit transfer package* | it is something else, or half of one | check that the copy finished |
| *this engine cannot read this package* · *does not read what the package holds* | a newer Orbit made it | update Orbit here, or ask for the categories it can read with `--only` |
| *larger than … MiB* · *more than the … MiB one package may be* | it is past [the limits](#the-package) | export part of it with `--only` |
| *a key no document of Orbit's may have* · *names a path outside the repository* · *not in the shape this format has* | it holds what no export of Orbit's writes | do not use it, and ask where it came from |
| *is a symbolic link* · *is not a regular file* · *there is no such package* | the name is not the file's, or a shell took the `\` out of its path | name the file itself, and put a path with a space or a `\` in double quotes |
| *that place is inside a repository* · *something else is already there* · *no place to write a package* | `--output` | name a folder outside every repository |
| *there is no room left on the disk* · *a sandbox or the file's permissions refuse it* · *cannot be written here* | the machine refused it, not Orbit (exit 3). Of a file in Orbit's store: it belongs to somebody else, most often because something once ran under `sudo` | see to that, and run the line it prints if it prints one: without one, nothing was begun |
| *there is not room for all of it* | the project would hold more claims or gaps than one project may | import part of it with `--only` |
| *is not a gap this engine can read* · *is not in the shape this tool writes* (DAMAGED) | one file of Orbit's store was cut short, or changed by hand | for a transfer, nothing: that record stays out of it, whatever the strategy, and everything else goes on. Another command may refuse until the file is right; where there is a `.bak` beside it, that holds what was there before |
| *state file is not a JSON object* · *state was written by schema …* · *Unsupported generated-playbook registry schema* | the file a room keeps its own account in is damaged, or a newer Orbit wrote it | leave that room out with `--only=`, or put the `.bak` beside the file in its place |
| *is missing or damaged, so it cannot be finished* | the plan of an unfinished import was changed or lost | `rollback <trf-…>` takes back what came of it, and then the file can be imported again |
| *the package it was bringing in is gone from here* | its copy of the package was removed, or its journal was restored from a copy that was cut short | import the very same file again: that finishes it, and a rollback then takes back all of it. Without the file, a rollback takes back what can still be told for the import's |
| *nothing left of this import showed whether it wrote what stood there* | a rollback without its plan or its copy of the package, for records its journal does not account for | they are left as they are, marked as the other machine's word |
| *its journal is not one this engine reads* · *may have brought some of what was taken back as well* | the journal of that transfer was changed or lost, or a newer Orbit wrote it | it is left as it is, and holds up no other import. What it alone wrote stays, marked as the other machine's word; what another import had brought too goes with that one. Import its file again, and what is missing comes back |

**"The import says STALE for everything."** The checkout is on another commit than the machine that exported. The facts
are in, and marked. `node cli/architecture.mjs ensure` reads this checkout for itself: all of it, once, where nothing here
has scanned it yet, and from then on only what moved. What it finds becomes this machine's own; what only the other
machine knew stays marked.

**"A claim is MISSING_EVIDENCE."** It cites a file this branch does not track. Check out the branch it was made on (the
preview names it) and import again, or leave it.

**"The playbook came in and nothing uses it."** That is the design ([above](#playbooks-after-an-import)). `status <trf-…>`
says what it still waits for.

**"My remote changed address."** The other machine still has the old one: `git remote set-url origin <new>` there makes
the two match again.

## Compatibility

The feature ships with the plugin, from 0.7.0, on every host Orbit supports: Claude Code, Codex, Antigravity CLI and Grok
Build all find the same skill and run the same command. A package made in one host opens in any other. Node.js 20 or
newer, and `git`; Windows, macOS and Linux. Paths in a package are repository paths with forward slashes, whichever system
wrote it.

A package is read by the engine that has its format and its owners' schemas. A newer one is refused by its version, and
never half-read. There is no conversion of older packages: Orbit reads the current format alone.
