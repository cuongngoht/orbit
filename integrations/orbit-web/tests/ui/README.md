# Orbit Web UI evidence

Real-browser evidence for the Office and the screens around it, taken on organizations made through the REAL engine
(routes, admission, the execution worker, the integration tests' scripted CLIs) on a real PostgreSQL with pgvector --
never by writing rows. Nothing here talks to a model or a provider. It is not part of `scripts/ci.mjs`: it needs a
browser, and what it produces is evidence for a person to read, not a pass/fail gate.

It needs what the deterministic tier builds, a test database server and this machine's Chromium with Playwright:

```bash
npm run test:compile -w @orbit-web/api && npm run build -w @orbit-web/web
export ORBIT_WEB_TEST_DATABASE_URL=…   # node scripts/test-db.mjs starts one in Docker and prints the line
```

| Command | What it writes |
|---|---|
| `node tests/ui/capture.mjs --out=tests/ui/results/<label> [--release=<v>] [--screens=…] [--viewports=…] [--themes=…]` | every listed screen at 1440×900, 834×1112 and 390×844, light and dark (`screens/`), the browser's console errors, and axe-core's automated WCAG 2.x A/AA findings per screen (`axe/`, `REPORT.md`, `evidence.json`). axe is an evaluation aid: passing it is not conformance. |
| `node tests/ui/floor-perf.mjs --out=… [--sizes=10,50,100,200] [--seconds=10]` | the Office overview's cost in a real Chromium at each office size: main-thread script/task/layout/style time per second (Chrome's own metrics), long tasks, frame times, DOM size (`FLOOR.md`, `floor.json`, a screenshot per size) |
| `node tests/ui/upgrade-fixture.mjs --out=…` | the next release's upgrade fixture: a database as THIS release left it (run on the release's own tree) |

## The acceptance organization (`lib/scenario.mjs`)

One CEO, two departments with their managers, nine employees. Research's manager Minh has handed a part to Oanh, who
has handed it in: the part waits for Minh's review. Finance's manager Hoa has handed a part to Binh, who has not
started it. Neither Minh's review nor Binh's part can start, because the host the company shares is held by another
company's long run -- the one wait the engine keeps without an owner decision when nothing of the company itself runs.
So nothing of Northwind executes and no owner decision is open: the Office must say who each occupied employee waits
for, and must not call anybody "working". The seed checks that state before anything is captured (two attempts waiting
for resources, no live run, no open decision).

## The floor organizations

`seedFloor(size)`: departments of ten, a third of the employees with a run executing (held open until the measurement
ends), a quarter of those with a second mission queued, the rest idle -- on a fake host large enough for all of them.

## Results

`results/<label>/`: `0.8.1-before` is the release 0.8.1 UI (commit 5045580) on these organizations. The repository
keeps every screen at desktop size and the Office overview at every size; a capture writes all of them to disk.
