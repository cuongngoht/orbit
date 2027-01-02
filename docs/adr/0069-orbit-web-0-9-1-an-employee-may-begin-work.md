# ADR 0069 — Orbit Web 0.9.1: an employee may begin work, within what a person gave them

## Status

Accepted (Orbit Web 0.9.1), 2027-01-01, on branch `0.9.1` from `main` at `ad7f34953ebfcb9411aee88bb4461ab403059664`
(PR #27), after [ADR 0068](0068-orbit-web-0-9-1-a-company-is-deleted-whole.md). Extends
[ADR 0061](0061-orbit-web-0-8-0.md) (the Office), [ADR 0064](0064-orbit-web-0-8-2-operational-hardening.md) (schedules,
trigger rules, grants) and [ADR 0067](0067-orbit-web-0-9-0-orbit-today-and-exact-deliveries.md) (Orbit Today, reviews). The
Orbit plugin is not touched.

The parts, the tables and where each lives are in
[0.9.1-architecture.md](../../integrations/orbit-web/docs/0.9.1-architecture.md). This record says why.

## Context

An employee of the Office works when somebody gives them work. What exists that begins by itself belongs to the company: a
schedule makes one mission from fixed words, a trigger rule makes one mission from a template for one event, a review rule
reviews. None of it is an employee's. Nobody can say "you look after the bugs of this repository", and have it looked after.

What people ask for with "autonomy" is usually taken to be many things: an agent that plans, a loop that never stops, a
company that runs itself. Taken apart, almost all of it is here already:

| Part | Is it here? |
|---|---|
| doing the work, in a sandbox, with tools | yes |
| what an employee may reach, and what an act needs | yes: access, policy, approvals |
| handing in, reviewing, accepting, keeping | yes |
| splitting work, and a lead for it | yes |
| **beginning, without somebody giving it at that moment** | **no** |

So the release is about one new power, and about everything that could go wrong with it. It can begin too much (again and
again, for the same thing, for everybody), begin what it may not, take the place of what people asked for, or go on when it
was told to stop. And it can look safe and not be: a grant that outlives what it was given for, an owner who is away.

## Decision

### To begin is the only thing that is added

Employee Autonomy decides *whether work begins*. It does not do, review, approve, accept or send. What it begins is an
ordinary mission, made through the one door missions are made through, with its origin said (`responsibility`). It has no
state machine of its own for work, no policy engine, no scheduler of attempts, no second list of what waits for a person.

### It belongs to an employee, and it is off

There is no switch that makes a company autonomous. Each employee has a profile of their own, a CEO and a manager like
everybody else, and **no profile means OFF**. So does anything that cannot be read: an unknown mode, a limit out of range,
a broken date. One function says so and everything asks it. Hiring, a department's template, an import and an upgrade write
no profile.

### Three acts of a person, each about something they saw

1. **The policy** has two actions. `autonomy.configure` is a person's alone. `autonomy.execute` is asked at every start,
   and can answer "ask first". An installation that had a policy gets both as an upgrade draft its owner publishes: until
   then nothing begins.
2. **The profile** is switched on, in a mode. The mode is a ceiling, never a permission. Beginning without being asked is a
   consent of its own.
3. **The responsibility** is switched on. That act makes a *grant* for exactly the revision the person was shown, by its
   digest: which actions, which sources, which repositories and recipients, how much, until when.

A change of what a responsibility may reach or do ends its grant: what was waiting under the old one is taken back, and it
stays still until a person switches the new revision on. A change of its words does not. An employee can do none of this,
for themselves or for another: these commands take a person.

**One piece of it, now.** A person can have a responsibility run once, whether or not anything is switched on. That is their
word for one piece of work, to exactly what the responsibility says then: where no grant covers it, one is kept for that piece
alone, and it opens nothing else. It is still the employee's own work, so the policy decides its start and every act of it, and
where the policy asks for an approval it waits for one. What a person asks for is not held to how often anything may begin by
itself. It is counted, so that what begins by itself afterwards is.

**What belongs to somebody else is asked again.** A responsibility that is handed over, or copied for another employee, goes
there switched off and without its grant. What the new employee cannot reach is said, and stops it from being switched on;
nothing is quietly left out of what it says. An employee who leaves looks after nothing any more, and what they looked after
waits for a person to give it to somebody.

### A grant is asked at the act, not only at the start

The attempt's own binding, which Orbit Web writes and no agent can, says which grant it runs under. Every act that
reaches outside already passes one function, `PolicyService.evaluated`. There, and nowhere else, the grant is asked too: an
act it does not hold is denied, and the record says why. So a grant taken back stops the next act of work that is already
running, and no tool has to know about autonomy. It can only make less possible: a "deny" of the company, the department or the
employee's access stands, and so does "ask first".

**The grant is read, not copied.** A copy in the attempt would have been simpler, and would have said for an hour what a person
took back a minute ago. So the binding holds its id alone, and what it lets is asked of the rows at each act.

**What was narrowed is gone at once, and what was widened is not there yet.** A person who changes a responsibility says yes to
what it says now. They were not shown the work that began before, with other words for its goal and other limits. So that work is
held to both grants. The other two answers were worse: to stop it loses what is half done for every small change, and to let it go
on as before makes "take this repository out" mean "from tomorrow".

**Work whose grant ended hands in what it has.** To stop it at once would hide what it did from the person who has to know.
Nothing it can still do is decided about by anybody: it has its own files, and it hands in. Whether it is stopped as well is a
second question, and a person's (the controls of a later phase).

**Everybody who works at it is held to it**, or a manager could give away in parts what the grant does not let them do themselves.
Handed over by a person, it is that person's to answer for, and ordinary work.

**An answer that never came is no "no".** An owner who is away for a week has refused nothing. What was asked and not answered is
looked at again and, while it is so, asked again. It costs one look an hour and one question a day, and at no time are more
questions open than before. The other way round nobody is asked about what is over.

### One occurrence, one claim, whoever looks

A responsibility finds the same thing many times: a webhook twice, a webhook and a reading, two servers, a restart. So
what it finds has a name (the subject, and the revision, round or period of it), unique for that responsibility in the
database. Two employees who find the same thing are settled by a second name, the subject and the *purpose*: one of them
has the work, the other is told who has it. Another purpose (one investigates, one verifies) is another work. What a
person already gave away counts as being done.

The occurrence, its claim and its mission are made in one transaction. A server that stops in the middle leaves none of
the three, or all.

**What makes two pieces of work one** has three parts: the thing, its round, and the purpose. Without the round, what was done
once would never be done again, though the issue was reopened or the code is another. Without the purpose, whoever checks a
correction would be told that somebody is at the bug already. The purpose is the *kind* of a responsibility, not its words: two
owners' texts for "look into the bugs" are never alike. Where an owner wants two opinions, they say so (`independent`).

How that work stands is asked of its mission each time, so there is nothing that could say "somebody is at it" when nobody is.
And a match is only a reason not to begin: it gives nobody a part in the other's work, and not a look at it.

**Where nobody can know, a person is asked.** A mission somebody gave by hand may name the issue in its text, because it is about
it or in passing. To begin beside it would be a duplicate; to leave it would be silence about something nobody does. So its owner
is asked, with both in front of them.

### What it does comes back to it, and is known

An employee that writes outside is heard of again through the same webhook as everybody else. GitHub says who opened a pull
request, and that is the company's own sign-in, for every employee alike. So Orbit Web writes down what it is about to write, and
where that cannot be written down nothing is written outside. What is heard of it afterwards is one step further from the person
or the event it all began with. An employee does not take up what came of their own work, and nothing goes further than three
steps. That ends every circle, also one of several employees that no one of them could see.

### Nothing is counted that can be read

A day's starts, the results that wait and the minutes used are read from the occurrences and the runs, while the
employee's profile row is held. A counter would be a second truth: after a crash it is wrong, and somebody has to give back
what was never used.

### One sweep for everybody

What is due is a time on a row. One sweep takes a bounded piece of it, fairly between accounts and then employees, each row
under a lease. An event does not carry work: it moves a time to now, and what happened is read from the journal that has
it, after a cursor. A burst is one look. A source that fails is never read as "nothing to do".

What was found is judged on its own, and begins in its employee's turn: **one turn at a time, whichever server takes it**. Two
servers that each took a piece of work for one employee would count the same room twice, and one of the two would have to be
put back. What waits for that turn, for a limit or for an answer is not decided about: it stays ready and says what it waits
for. Whoever writes that it waits and whoever would wake it hold the same row, the employee's profile, so a hand-in in that very
moment is either seen or wakes it. Without that it would wait for the next quarter of an hour, and nobody could say why.

A time nobody was there for is the responsibility's to answer: skip it, make up for all with one, or for the last few. A server
that was down for a week begins one piece of work for it, not two thousand.

An employee who is OFF is in no index.

### What a source says is asked, never believed

A webhook is a message that somebody sent, late, twice, or in the wrong order. So an event is not work. It says which thing it
is about, and everything else is asked of the whole that is known of that thing: whether what it says is still so, how the thing
stands now, whether this is another life of it or the same. Two sources that see one thing call it by one name, so a webhook and
a reading of Orbit Today are one piece of work. And before work begins, in its employee's turn, the question is asked once more.

Whether its employee may read it is not written down with a finding: it is asked where access lives, at the look, at the
judgement, at the start, and by each tool during the work. So access that is taken away counts at once, and given back it does
too. What a person sees for themselves (their Orbit Today) is not the company's to work on until that person says so, in each
employee's own settings. What somebody wrote to a person or in a conversation never travels with a finding: who, when and where
does, and the employee reads the rest with the tools it was let have.

A source that cannot be read says so, and one that does not show everything says what it does not show. Neither is ever "nothing
to do": the difference between a quiet day and a broken connection is the one thing an owner who is away cannot see for
themselves.

### Rules decide, an AI reads

Most of what is found is decided by rules: what happened, when, where, under which label. An AI is asked only where somebody has
to *understand* something, only where a responsibility says so, and only last: when the thing is still so and there is room to
begin it. Each of the steps before is cheaper than an answer, and most of what is found ends at one of them.

It is its employee's own AI, in one bounded run with no tool. So there is no service beside Orbit Web to pay for and to trust, and
it can do nothing but answer. What it answers is read by rules, and is **advice**: it can end a matter or make it a question for
a person, and there is no path from its words to a right, a limit, an approval or a place. That is not left to its instructions.
What it reads was written by strangers, so its answer is treated as written by one of them: a closed list of fields, labels
instead of names, and whatever it names that it was never given is taken out.

Its words live in one row, and nowhere else. A decision, an approval and the audit are written once and never changed, and what is
written there cannot be forgotten when a person takes their Orbit Today back. They say *that* it was not sure, never what it said.

No AI is a state, not an accident. Rules, times and everything that needs no reading go on; what needs it waits, and says what for.
Nothing is guessed in its place.

### A place of its own for self-started work

An employee holds one assignment until a person accepts it. This is a promise the database keeps, and much rests on it.
Self-started work under the same promise would wait behind everything its owner has not looked at yet, and worse, would make
what its owner gives wait behind *it*. So such an assignment is **apart**: it takes no reservation. How many of them an
employee has at work is a limit of their profile (one, unless said otherwise), counted while the profile is held, before
another begins. Admission's rule, one attempt of an employee at a time, covers both, and what somebody gave goes first.

Its work tree is a copy of the desk that is never published back. What it made is in the hand-in, which a person decides
on; a desk that changed under somebody's own work by something nobody asked for would be a surprise. Parts a manager gives
their team are ordinary work of that team.

And results do not pile up: a responsibility with too many results that nobody has looked at (3, unless said otherwise)
waits, and says so.

### What it has in hand comes first

A place of its own keeps self-started work out of the way of everything else. It does not say what an employee should do next,
and somebody who begins new things while their team waits for an answer is no help. So an employee looks at what it has in hand
before it begins anything: reviews, then what was sent back, then what can go on again, then what it is at or was given, and
only then what it found.

The word that matters is *now*. What waits for a person, for a team or for a setting is in hand and cannot go on, and it holds
nothing back. Otherwise one decision that nobody makes would stop an employee as surely as the one lane would have.

The order is a list of steps and a sum of points, each with its words. It is not learned and not asked of an AI, so the same
things are always in the same order, and "why this one" has an answer. What nobody measured is not in the sum: a number for
what something is worth would have been made up. Every working day moves what waits on by one step, so nothing is put off for
ever by what is always more important. That is one rule for everybody, where a growing number for each thing would have to be
weighed against all the others.

Critical is a person's word on a responsibility, never a finding's or a source's: whoever writes "urgent" into an issue does not
decide who drops what. It goes before all that does not run yet, and stops nothing that does. An attempt that is cut off for
something more important is work done twice.

What somebody put off in their own Orbit Today is their decision about their day, and no employee does it for them behind their
back. A yes they gave to exactly this, and a responsibility the company set up over its own sources, are decisions of their own.

And who had a part in something does not judge it, whoever's responsibility it would be.

### One pool, and what a person asks for has its place in it

Whatever begins by itself is paid for from what people use too: one budget, one server, one subscription. Nobody waits for it, and
somebody waits for everything else. So it is held to what nobody else is held to, and nothing else changes: **all of it together**
has a share, that share leaves room for reviews and for the people who ask for something, and it never takes the last place there is.
Half of everything is kept until a person says otherwise. That is a guess, and a careful one: what was left alone for nothing costs
an hour, and a chat that does not start costs trust.

The share is not a pool of its own. A second pool would stand empty while somebody waits in front of it, and a place per employee
would be paid for by those who are idle. It is a limit that one pass reads off the runs there are. So there is no reservation that a
crash could leave behind.

**A day's minutes are spent before they are worked.** Counting what was used would let five attempts begin on the last ten minutes.
So an attempt takes what it may use at most, and what it did not use is free when it ends.

**A provider that said "no more" is believed.** A subscription answers so for hours, and every attempt that asks again fails, waits
and asks again. Somebody who asked for something should see that. Work nobody asked for has nobody to tell, so it does not ask until
the time the provider named. What one run learns, all of them know, since it is kept with the connection.

**An answer is not work.** One employee, one run at a time: this protects the desk and everything that says who is at what. But the
CEO's own work would then close CEO Chat for as long as it lasts, and nobody gave it to them. An answer has no desk, no tools and no
part in any work. So it may stand beside an attempt the CEO began by themselves, and beside nothing else. Everybody else still has
one run at a time, and so has the CEO with what they were given. (One more such run has no desk, no tools and no part in any work:
reading what a person wrote an employee is to look after. It is the person's question, so it stands beside anything.)

**Nothing is said in money that nobody said.** AI CLIs report a cost for some runs, and for a subscription it is not what is paid.
Those reports are added up with how many runs reported nothing beside them, and there is no limit in money: it would hold on some
days and not on others.

**What can never start is refused when it is switched on**, not found out by waiting.

### The desk was there

Each employee has a sandbox, a volume and their own copy of each repository, and each assignment has a clone of that. Self-started
work uses all of it as it is, with two differences from what somebody gave: its copy of the desk is never published back, and what it
made in its clone never becomes the line its employee begins other work from. So nobody has to clean up after it, and nothing of it
turns up where somebody else would take it for theirs.

### Who leads is an employee, too

There is no company that works by itself, with a CEO at its top who hands the day out. Each of them is switched on, or is not. A
developer works by themselves under a manager who does not; a manager gives work to people who begin nothing; and the CEO is no
loop that runs for ever, but somebody who looks at what a responsibility of theirs says, when it says so.

What is special about them is one thing: they can set others to work. So this is the one place where a grant to one person could
become everybody's, and where a circle could close. Three things together rule that out, and none of them counts on an AI to behave:

- A responsibility that gives work away names **the departments it may go to**. A lead's own authority says who could ever be given
  something; this says for what. "Research the market" then goes to those who research, and no mission for it lands with the
  engineers because a model thought of them.
- **The whole tree is one mission under one grant.** Everybody in it is held to what its beginner was let, with what each may do
  themselves. Its minutes come from one day's budget. So giving work away spreads no authority and multiplies no budget, and a grant
  taken back ends it everywhere at once.
- **A part goes down.** Never to somebody it came from, never for the same words twice, at most three levels and twelve parts. Two
  leads who find the same thing find one piece of work, as any two do.

A lead chooses whom to ask, as they did. What is new is that they are told what the office knows of each: what they can, what they look
after, what they may read, what they have in hand, how their last results went. An AI that is told only names picks the first. The
records are quoted and nothing is made of them: no mark, no ranking.

They may read what their team handed in, since judging it is their work, for as long as it *is* their team. Somebody who moves away takes
that along: what was given to read is asked about again, and an attempt that reads it is stopped. That is harsher than letting it end,
and it is the same rule everybody's repositories have.

Their team's results go before anything they find, and no setting changes that. Otherwise a manager who is switched on would be a worse
manager than one who is not.

### Software is delivered one way

An employee who looks after bugs or failing builds will want to mend them. There is a way from a wish to a verified pull request
already, and every step of it was paid for with a defect somebody found: the Software Factory. So an employee finds out what is wrong
and writes down what is to change, and that becomes a requirement **when its owner says so**. Accepting a result, accepting a
requirement, giving it to the Factory, approving its pull request, accepting its delivery and closing the ticket stay six things,
because each has been mistaken for another before. What an employee writes cannot say where a change is delivered, by whom, or on
whose word: those fields do not exist for them.

What makes this kind of work different is that it can go round. A build fails, somebody mends it, it fails again. The commit is another
each time, so nothing that compares commits sees that nothing has changed. So *what went wrong* is read where it ran and gets a name
of its own, made of what it said and not of when or where. The same failure is one thing for everybody who finds it; it is tried so
often, each time by somebody who knows what was tried before, and then a person looks. The Factory's own engineer is held to the
same. What nobody could read has no name: a guess here would either stop work that is new or hide that it goes round.

Two things that look harmless decide something nobody decided. "Fixes #12" in a pull request closes a ticket when somebody merges it.
And a review an employee begins by themselves takes the place of the one a rule of its owner's was about to have prepared. The first is
given back; the second waits for the rule.

### Words are read, and a person decides

Setting a responsibility up takes twenty decisions, and a person has most of them in one sentence. So they may say it. An AI is good at
telling which of their words mean what, and bad at two things that matter here: it fills a gap with what sounds right, and it does as
it is told by whatever it reads. So it is asked for the first and trusted with neither of the others. It answers in the person's own
names. Orbit Web looks them up, and what is not there, or is there twice, goes back to the person. It is told no id and given no tool,
and there is no field in which it could allow something.

What comes of it is what a form makes, sent where a form is sent. That is the whole of the safety: there is no second way in that
would need to be guarded. And so the form is there first, and works with no AI at all.

It is made anew each time somebody looks at it. A draft that was right on Monday may name a repository that is gone on Thursday, and it
should say so then, not when it is switched on.

### Seen before it is switched on, by the same rules

To say yes to what somebody will do by themselves, a person has to see what that is. A description of it is the writer's idea of the
rules. So a responsibility can be tried on what really came in the days before: each thing is asked what the real thing asks, by the code
that asks it, and comes to one answer with its reason. What a second set of rules for showing things would get wrong is exactly what
nobody would notice: the cases in which the two differ.

To try must cost nothing and change nothing. That it does not is not a promise of the code: it reads in a transaction the database
itself keeps from writing. What only the beginning of work could find out (an AI's opinion, a provider's sign-in) is left out and named,
since asking would be neither free nor unseen.

Two kinds of not knowing are kept apart from "nothing". What could not be read is said to be unknown. And what is counted on from a
few days to many is called an estimate, with what it rests on.

### A result shows what it says

An employee's AI that says "done, and every criterion is met" has written a sentence, and it writes the same one when that is not so. Its
owner was not there, and did not ask for this at that moment: they would have to find out each time whether to believe it. So whoever
says that something is met names what shows it, and that is looked up, in what Orbit Web wrote down by itself while the work went on. A
command is not believed because it is named, but because it ran and ended well. What is not there is said at once, while whoever wrote it
can still mend it. And "no" is always an answer: a form that can only be filled in with "yes" teaches to lie.

That something is there does not say that it is right. Who says so is a colleague who had no part in it and may read what it rests on,
or its owner. That colleague can read and do nothing else, and is nobody's superior by it: what they say goes to whoever did the work,
or to its owner.

What is wrong goes back, and that is where money is lost: two AIs can send work back and forth for a week. So it goes back twice, and
once only where it comes back with exactly the same wrong. What cannot be mended does not go back at all. In every other case its owner
is asked, with what was found, which is more than they had before.

### A person accepts

Nothing that began by itself is accepted, merged or deployed by itself. A result can be *verified* first, by evidence that
fits the kind of work and by somebody who did not do it, and sent back at most twice. That is help for the person who
decides, and never their decision.

## Alternatives

| Instead | Why not |
|---|---|
| A loop per employee that thinks about what to do next | It costs when nothing happens, and nobody can say why it did something. A look that finds nothing must cost a row. |
| Turn schedules and trigger rules into responsibilities | They do what their owners set them up for. An upgrade that changes who may begin what is not an upgrade. |
| A grant the employee's tools check | Each tool would have to remember. One place that every act passes already exists. |
| Budgets as counters that are reserved and released | Right only while nothing crashes. |
| Ask GitHub and Azure DevOps themselves, for each responsibility | A second synchronization beside Orbit Today's, with a sign-in that is somebody's own, and a request each time nothing happened. What arrives by webhook and what Today has read anyway is enough, and what neither knows is said. |
| Ask an AI about everything that is found, when it is found | It is paid for what rules say no to, for what may not begin today, and again for each look. An employee who watches a busy repository would think all day. |
| Let an AI write the document, with its ids, and check that | It would have to be shown every id, and a wrong one that exists passes every check. A name that is not there cannot pass. |
| Take the nearest thing where a name is not there | It is right most of the time. The rest is an employee who watches, or writes to, something nobody named. |
| Merge what is said later into what was made of it before | Two rounds later nobody can say where a part came from. All the words are read again, whole. |
| Keep what an AI made of the words as a responsibility that is switched off | There would be as many of those as tries, each of them somebody's obligation that nobody took on. |
| A small model of Orbit Web's own to sort things | Another service, another bill and another place where a company's issues are read. The employee has an AI. |
| Let a sure answer begin what an unsure one would ask about | How sure a model says it is, is a number it wrote. A rule of the policy, a mode and a grant say what may begin. |
| Ask an AI whether two things are the same | It would be right most of the time. What it got wrong would be two people on one bug, or nobody, with no rule to look at. Names, rounds and purposes are compared; what they cannot settle is a person's. |
| Recognize its own pull requests by a word in their text, or by who opened them | Anybody can write that word, and the account that opened it is one for everybody. What was written is known here, before it was. |
| Keep the text of a message with what was found | It would be in the database, in the mission and in every list of both, for whoever may see those. Its employee can read it where it is. |
| Let self-started work go through the one lane, and let the employee go when it hands in (as reviews do) | It blocks what its owner gives while it works, and a revision waits in the queue. Kept as the way back if the lane of its own had not held. |
| One number for how important each thing is, from an AI or a formula | It would look exact and be made up, and nobody could say what it stands for. A list of steps says what goes before what, and why. |
| Let what is critical stop what runs | What is stopped is begun again from the start, and may have written something outside. The next place is soon enough. |
| Let everything an employee has in hand go before what it finds | Much of it waits for somebody who is away. The employee would wait with it. |
| Let an employee take results in, when verification passes | The word "accepted" would then mean something else for half of the work. |
| A pool of CPU and memory of its own for self-started work | It is empty when nothing is found and too small when much is, and people wait beside it in both cases. |
| Stop self-started work when a person asks for something | It loses the work, and what it was writing outside is then uncertain. It takes a share small enough that it is not in the way. |
| One switch for the whole office, or a CEO who hands out the day by themselves | It would be on for everybody the moment it is on for one, and nobody could say who began what on whose word. |
| Let a lead give work of their own to anybody they have authority over | For a CEO that is the whole company. What a responsibility is for says who should hear of it. |
| A grant of its own for each part given away | Many to take back instead of one, each with a budget, and a part that outlives what it was for. |
| Work out the best person for a part with a score | It would be made of numbers that say little about somebody and look like a judgment of them. |
| A limit in money | Nobody here knows what a subscription costs. A limit that counts a part of it would look like a promise. |
| Try the next AI connection when one has no more | It is somebody's decision which account pays for what, and which account reads the company's issues. |
| Let an employee who found a bug mend it and open the pull request by themselves, as the usual way | There would be two ways to deliver software, and only one of them asks for a requirement, an independent verification and the checks of that very commit. Where a responsibility names the action, it is still possible, and decided on as any outside act. |
| Draft the requirement by itself when the result is accepted | To say that an investigation is right is not to say that this is to be built. |
| Tell the same failure by its check's name and branch | It would be another on the next branch, and the same one although something else is wrong now. |
| Ask an AI whether it is the same failure | It decides whether work goes round. That has to come out the same each time it is asked. |
| Count the repairs of a delivery in a column | There are two truths then. The pull requests that were opened are there, and say it. |
| Show what it would do with a small evaluator of its own, or by asking an AI to foretell it | It would agree with the real one until the day a rule is changed in one place. That day nobody is told. |
| Try it for real in a transaction that is rolled back | It holds the rows other people's work waits for, and one thing done outside of it is not rolled back. A transaction that cannot write needs no trust. |
| Keep each simulation as a record | It is out of date with the next event, and it would be one more place where the titles of a company's issues are. |
| Let the sources be asked at the provider again, to be sure | It costs the company's rate limit each time somebody looks at a page, and the real thing knows no more than what was told either. |
| Ask an AI whether the result is good, and take its number | It would be one more sentence that nothing shows. What can be looked up is looked up; what cannot is read by somebody who says of each criterion whether it is met, and why. |
| Let whoever did the work check it once more before they hand it in | They do that anyway. It finds what they overlooked, and not what they misunderstood. |
| Hold a result back from its owner until it passes | They may know better, or need half of it now. It is theirs to take at any time, and then nobody looks any more. |
| Let whoever checks a result mend it | Nobody would be left who had no part in it. |
| Ask for evidence in work that a person gives as well | They ask for what they want, and are there to judge it. It would change what everybody's work looks like because somebody switched a responsibility on. |
| Let the software engineer of the Factory own responsibilities | The Factory takes work only from a requirement a person accepted. This is how it stays so. |

## Consequences

- After an upgrade nothing behaves differently until an owner has done the three acts. The owner has to publish the policy
  draft before anything begins.
- A 0.9.0 server does not start on a database 0.9.1 has upgraded. Back it up first.
- A self-started mission looks like any other in every list, with its origin said, and counts in the same resources.
- What is not verifiable here is said so: the money a subscription costs, an account that was not connected.
- Every new table is the company's, and is deleted with it (ADR 0068): a test reads the catalog.

## How it is tested

Rules are pure and tested without a clock. What the database promises is tested against PostgreSQL, with two servers at
once, a server that stops between two steps, and access that is taken away while work runs. Time is given, so "the owner is
away for a week" is a test. 160 acceptance cases and eight scenarios through the whole application are listed with what ran
and what did not in [0.9.1-acceptance.md](../../integrations/orbit-web/docs/0.9.1-acceptance.md).
