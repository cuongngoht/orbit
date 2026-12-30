# What Orbit Today costs

Orbit Web 0.9.0 on 4 CPUs (Intel(R) Xeon(R) Processor @ 2.10GHz) with 16 GiB, Node 22.24.0, PostgreSQL beside it; 2026-12-29T15:08:39.685Z. The providers are the tests' own and take 310 ms (GitHub) and 1100 ms (Azure DevOps) for each request while something is read.

## A reading of everything

| Repositories | Places watched | Things that wait | Reading | Took | Requests to GitHub | of them unchanged | Requests to Azure DevOps | Jobs | New things | Seen to have changed | Kept or told twice |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 | 11 | 1000 | the first | 13.4 s | 219 | 0 | 15 | 2 | 1000 | 0 | 0 |
| 10 | 11 | 1000 | nothing changed | 10.1 s | 19 | 12 | 15 | 2 | 0 | 0 | 0 |
| 10 | 11 | 1000 | ten changed | 10.1 s | 21 | 6 | 15 | 2 | 0 | 10 | 0 |
| 50 | 55 | 1000 | the first | 19.4 s | 291 | 0 | 61 | 2 | 1000 | 0 | 0 |
| 50 | 55 | 1000 | nothing changed | 19.1 s | 91 | 60 | 61 | 2 | 0 | 0 | 0 |
| 50 | 55 | 1000 | ten changed | 19.0 s | 93 | 54 | 61 | 2 | 0 | 10 | 0 |
| 100 | 110 | 1000 | the first | 37.0 s | 381 | 0 | 121 | 2 | 1000 | 0 | 0 |
| 100 | 110 | 1000 | nothing changed | 36.7 s | 181 | 120 | 121 | 2 | 0 | 0 | 0 |
| 100 | 110 | 1000 | ten changed | 36.7 s | 183 | 114 | 121 | 2 | 0 | 10 | 0 |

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
| 10 | 54.9 / 64 | 45.2 / 55 | 16.3 / 19.9 | 43.2 / 52.1 | 162.1 / 185.3 | 14.3 / 15.9 |
| 50 | 62.2 / 78.6 | 50.7 / 63 | 19.2 / 26 | 53.2 / 64.5 | 183.2 / 220.7 | 15.6 / 21.7 |
| 100 | 66.7 / 89.7 | 58.6 / 81.8 | 20.8 / 26.1 | 55.6 / 76.6 | 173.2 / 196 | 15.6 / 19.1 |

## A lead's review

How long the attempt that reviews what a team handed in waited to begin, in milliseconds: p50 / p95 of twenty, one after another, with nothing being read and while everything is read over and over.

| Repositories | Nothing is read | Everything is read | Readings meanwhile |
|---|---|---|---|
| 10 | 88 / 111 | 91 / 105 | 2 |
| 50 | 92 / 112 | 92 / 114 | 1 |
| 100 | 89 / 113 | 99 / 126 | 1 |
