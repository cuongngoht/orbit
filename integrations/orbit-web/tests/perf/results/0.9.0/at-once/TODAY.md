# What Orbit Today costs

Orbit Web 0.9.0 on 4 CPUs (Intel(R) Xeon(R) Processor @ 2.10GHz) with 16 GiB, Node 22.24.0, PostgreSQL beside it; 2026-12-29T14:58:29.518Z. The providers are the tests' own and answer at once.

## A reading of everything

| Repositories | Places watched | Things that wait | Reading | Took | Requests to GitHub | of them unchanged | Requests to Azure DevOps | Jobs | New things | Seen to have changed | Kept or told twice |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 | 11 | 1000 | the first | 2.6 s | 219 | 0 | 15 | 2 | 1000 | 0 | 0 |
| 10 | 11 | 1000 | nothing changed | 0.4 s | 19 | 12 | 15 | 2 | 0 | 0 | 0 |
| 10 | 11 | 1000 | ten changed | 0.4 s | 21 | 6 | 15 | 2 | 0 | 10 | 0 |
| 50 | 55 | 1000 | the first | 3.5 s | 291 | 0 | 61 | 2 | 1000 | 0 | 0 |
| 50 | 55 | 1000 | nothing changed | 0.8 s | 91 | 60 | 61 | 2 | 0 | 0 | 0 |
| 50 | 55 | 1000 | ten changed | 0.9 s | 93 | 54 | 61 | 2 | 0 | 10 | 0 |
| 100 | 110 | 1000 | the first | 3.4 s | 381 | 0 | 121 | 2 | 1000 | 0 | 0 |
| 100 | 110 | 1000 | nothing changed | 1.1 s | 181 | 120 | 121 | 2 | 0 | 0 | 0 |
| 100 | 110 | 1000 | ten changed | 1.2 s | 183 | 114 | 121 | 2 | 0 | 10 | 0 |

## A working day on which nothing changes

08:00 to 18:00, each place read every 30 minutes, looked at every five.

| Repositories | Requests to GitHub | of them unchanged | Requests to Azure DevOps | Readings | Jobs | Briefings | New things | Changed | Kept or told twice | Missions | Turns of an AI | Writes to a provider |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 | 380 | 240 | 300 | 40 | 41 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| 50 | 1820 | 1200 | 1220 | 40 | 41 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| 100 | 3620 | 2400 | 2420 | 40 | 41 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |

## What a page waits for

200 requests one after another, in milliseconds: p50 / p95. Rules enabled: 20.

| Repositories | Today | its next page | one thing | the briefing | Activity | Activity, what ran |
|---|---|---|---|---|---|---|
| 10 | 71.7 / 107 | 61.5 / 102.2 | 21.8 / 37.7 | 61.2 / 95.6 | 205.7 / 243.8 | 16.5 / 28.2 |
| 50 | 67.5 / 105.1 | 56.7 / 84.6 | 19.2 / 27.4 | 58.6 / 90.2 | 183.9 / 213.3 | 14.5 / 23.8 |
| 100 | 66.5 / 98.4 | 56.9 / 79.7 | 20 / 24.5 | 52 / 62.5 | 170.1 / 198.8 | 15.9 / 21.7 |

## A lead's review

How long the attempt that reviews what a team handed in waited to begin, in milliseconds: p50 / p95 of twenty, one after another, with nothing being read and while everything is read over and over.

| Repositories | Nothing is read | Everything is read | Readings meanwhile |
|---|---|---|---|
| 10 | 104 / 127 | 174 / 279 | 89 |
| 50 | 90 / 110 | 171 / 208 | 37 |
| 100 | 98 / 126 | 178 / 270 | 23 |
