# Does work go to the right department?

Choosing a department is a judgement, so no unit test can hold it. This folder measures it instead, the same way for every version of
Orbit Web: six made-up companies, 40 pieces of work, and for each of them the department it belongs to, written down before anybody was
asked.

| File | What it is |
|---|---|
| `companies.json` | Six companies, in two sets (below) |
| `cases.json` | The work, in Vietnamese and in English. `must`: departments that have to get some of it. `may`: departments that could be asked as well without anybody calling it wrong. `oneOf`: any one of these is right. `closed`: the department the work belongs to, which takes none now. `set`: `tune` may be looked at while the wording is worked on, `held-out` only measures |
| `prompts.mjs` | Sets each company up on a real Orbit Web, through its API, gives every case to the CEO, and writes down what Orbit Web sends the CEO's AI for it |
| `score.mjs` | Reads what an AI answered to each of those and says how many went to the right place |
| `score.test.mjs` | Holds the scorer, and the questions themselves: every label names a department its company has |

## The two sets

| Company | What its departments' names tell |
|---|---|
| `sen-vang` | Nobody wrote what a department is for; the managers' titles say it |
| `harbour-pine` | Everybody did, and several names mislead |
| `nam-phong` | 20 departments with clear names, half of them described, one without a manager |
| `dai-phat` | Everyday names that mean something else there, and every manager has the same title: only the description tells |
| `lumen-row` | Names that say nothing, no descriptions, and every manager has the same title: only what the people do tells |
| `an-khang` | The department the work belongs to has no manager |

The first three were written first. A model of middle size was right about all of their cases in every version, so they hold that nothing gets
worse. The last three were written after that, and before anybody was asked about them: they are made of the conditions under which a choice
goes wrong, and are no sample of real work.

## How to run it

```bash
npm run test:compile -w @orbit-web/api && npm run build -w @orbit-web/web
export ORBIT_WEB_TEST_DATABASE_URL="$(node scripts/test-db.mjs url)"
node tests/routing/prompts.mjs --out=/tmp/routing/told
```

Each file it writes holds the system prompt, the message and the tools of one case. Give them to the model your CEO uses, and keep what it
would call as `<case>.json`:

```json
{ "tool": "delegate", "args": { "parts": [{ "key": "tax", "department": "Công nghệ", "title": "…", "goal": "…" }] } }
```

```bash
node tests/routing/score.mjs /tmp/routing/answers
```

Ask one file at a time. An AI that was given six at once wrote two of its answers under each other's names.

`prompts.mjs --root=<another checkout's integrations/orbit-web>` does the same with an older version, compiled and built at that place.

## What is right, and what it is worth

An answer is right when every department of `must` was given something (or one of `oneOf`), and nobody outside `must`, `may` and `oneOf`
was. A person stands for the department they work in. Nothing else decides: not how well a part is worded, nor whether the reason given for
it is good. Apart from that, the scorer counts how often the answer named the department that is `closed`.

The set is small. One case more or less is no finding, and a result says something about the model that was asked as well as about Orbit
Web. What was measured, with which model and when, is in [docs/0.9.1-coordination.md](../../docs/0.9.1-coordination.md).

Never change `cases.json` because an answer was wrong. Where a label itself is wrong, say so in that document, and count the case as it was.
