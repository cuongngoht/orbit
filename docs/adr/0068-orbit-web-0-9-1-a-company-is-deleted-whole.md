# ADR 0068 — Orbit Web 0.9.1: a company is deleted whole, so that another can be made in its place

## Status

Accepted (Orbit Web 0.9.1), 2027-01-01, on branch `0.9.1` from `main` at `ad7f34953ebfcb9411aee88bb4461ab403059664`
(PR #27). Extends [ADR 0061](0061-orbit-web-0-8-0.md) (the Office) and [ADR 0064](0064-orbit-web-0-8-2-operational-hardening.md)
(an employee's storage). It changes one sentence of [ADR 0067](0067-orbit-web-0-9-0-orbit-today-and-exact-deliveries.md):
a database 0.9.0 made is upgraded at start, not refused. The Orbit plugin is not touched.

## Context

An account has one company. Nothing in Orbit Web could take a company away: the storage of an employee who left could be
removed, one at a time, and a CEO or a manager in office could not leave at all. Whoever had tried the Office out and
wanted to begin again had to empty the whole installation (*A fresh start*), which takes the accounts, the chats and
everybody else's company with it.

A company is in five places, and it is deleted once it is in none of them:

| Where | What of it |
|---|---|
| what runs | attempts, conversations with the CEO, reviews being prepared, and their sandboxes |
| the storage | each employee's desk, toolbox, cache, managed repositories and workspaces, and the team rooms |
| Orbit Web's own disk | hand-ins, the copies of repositories, what reviews read, the sign-ins of declared databases |
| the database | 130 tables that hold something of it |
| outside | its API keys and webhooks, and grants to push, to send and to read |

Four facts decide the design.

| Fact | What follows from it |
|---|---|
| These five do not commit together. | It is a state the company is in, and a job that goes on until each says that nothing is left. |
| Something is always half done: a run at its end, a mail being sent, a desk being made. | What began is ended or waited for; what would begin is refused, in the database, at every place work begins by itself. |
| A table added later is a table forgotten. | Every table with an account is declared as the company's or as kept, and a test reads the catalog of the database. |
| It cannot be undone. | Only a person asks it, by typing the company's name back, against the version they read. |

## Decision

**Settings → Company** (`GET /api/office/deletion`, `DELETE /api/office` with `{ confirmName }` and `If-Match`) says what the
company holds, what goes with it and what stays, and asks for its name. From the transaction that takes the request on, the
company is being deleted. It is never taken back: half of a company is no company.

### It is a state of the company, in the database

Migration 32 gives `workforce.offices` the deletion's id, its time, who asked, its step and what it waits for. Two SQL
functions read it, so that no process has to be told:

- `workforce.company_deleting(account)` is what everything that works by the clock asks where it chooses its next piece of
  work (`infra/db/company-fence.ts`): admission, the job queue, schedules, sweeps, readings and watches pass such a company by.
- `workforce.company_entered(account)` is what every command of the office takes first (`company-gate.ts`): a lock shared by
  commands, which the deletion asks for alone. A command that began before is waited for; one that comes later is refused
  (409 `company_deleting`).

Its API keys answer as unknown keys do, its webhooks as unknown sources do, and its runs' tokens end at once, so nothing of
it acts outside from the first moment.

History stays history. 17 triggers refuse to change or to delete what was decided, handed in or recorded. They still refuse
every change, and they still refuse a deletion, except of a company that is being deleted.

### Four steps, each of which can be done again from its start

| Step | It is over when |
|---|---|
| `stopping` | its runs have ended, its approvals are withdrawn, no job and no command of it is under way |
| `volumes` | the storage itself says that nothing with the account's label is left (a new operation of the allocator) |
| `files` | each keeper of files on Orbit Web's disk has removed the company's |
| `records` | its rows are gone, in the order of their references, at most 5,000 in one statement |

One job of the account's own does it (`office.delete`). A step that fails stays where it is, writes why in words where the
owner reads it, and is tried again: a storage that does not answer never ends in "deleted". A server that stops goes on with
it at its next start. The last transaction looks for the company in every table, and the volumes and files are removed once
more before it: what was still being written while it went is found there, and it goes round again.

The record of it is two lines in the account's audit log: who asked for it, and that it is gone with how many employees.

### What goes, and what stays

What the company made, decided or was given goes: its people with their desks, missions, hand-ins, records, questions,
schedules, objectives, conversations with the CEO, registered repositories, access, declared databases, automation, service
accounts, destinations, the Software Factory, drafts of reviews. So does what Orbit Today says of its work.

What is the account's own stays: its users and sign-ins, AI connections, chats, research, MCP servers, skills, plugins,
mailboxes, the provider connections and what they watch, the account's policy, and **the audit log**, which nobody can
delete. Eleven tables hold both, and are parted by what each row is about (`company-tables.ts`).

What was sent stays sent: a pull request, a mail, a Teams message. A webhook that somebody registered at GitHub is removed
there, by hand; until then its calls are answered as an unknown source's.

### A 0.9.0 database is upgraded

0.9.0 is installed already. Orbit Web 0.9.1 applies migration 32 to its database at start, in one transaction. A database of
0.8.x is refused as before. Afterwards 0.9.0 refuses the database, as it refuses any that a newer build migrated: back up
before upgrading.

## Alternatives

- **`ON DELETE CASCADE` from the office.** One statement, and the database would do it in an order of its own. It would
  have to be added to 397 references, and every one of them would stay a way to lose history by mistake on any other day.
- **A statement for each table in one transaction.** It is all or nothing, which is right, and it holds its locks for as
  long as a big company takes, in front of everybody else on the installation. Measured below.
- **Hide it and remove it later.** The owner would be told that it is deleted while its desks are on the disk. A page that
  says what is left is more honest, and not harder.
- **Ask for the password.** An account that signs in with Microsoft may have none.
- **Let only some of it go** (keep the repositories, keep the people). The request was to begin again. What one wants to
  keep of a company is a wish about that thing, and belongs to where it is managed.

## Consequences

- Whoever adds a table with an account declares it in `COMPANY_TABLES` or `KEPT_TABLES`, or `company-tables.spec` fails.
  Whoever adds something that works by the clock asks the fence where it selects.
- Deleting depends on the storage. An allocator from before 0.9.1 does not know the operation, and the page says that it has to
  be updated. Orbit Web and its allocator are one image, so this is a deployment that was updated by half.
- The tables are emptied in pieces, so a company that is being deleted is not whole any more, and none of its pages is shown:
  the office has one page, which says how far it is.
- On a company of 1.27 million rows (16,008 missions, 30,015 runs) the records took 21.8 seconds, the longest single
  statement 3.8. It was 86.8 and 49.9 before nine indexes that migration 32 adds for columns that only a deletion looks up. A
  company of 2,408 missions took 3.5 seconds without them.

## How it is tested

- `company-tables.spec`: every table with an account is declared, once; the order of removal is one the references allow; the
  triggers still refuse at every other time.
- `company-deletion.spec`, over HTTP on the company 0.9.0 was accepted with: refused without the name, the version or the
  right; nothing of it moves while it waits, under every clock that runs; through a storage that does not answer and a server
  that stops; no row, no file and no desk left; the other account's company as it was, row for row; another company made in its
  place, which works and is deleted in its turn.
- Every company that the integration tests leave behind was deleted as well, in a run of its own, each time to the last row.
- `sandbox.spec`, with real volumes; `tests/ui/flows/starting-over.mjs`, in Chromium, by keyboard.
