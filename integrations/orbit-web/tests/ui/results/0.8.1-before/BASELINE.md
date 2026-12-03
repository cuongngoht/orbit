# Baseline: the deterministic tier on 0.8.1 (commit 5045580)

`node scripts/ci.mjs --skip-install` on this branch's starting point, 2026-12-03, Node 22.23.5, the pinned
`pgvector/pgvector:0.8.1-pg17-trixie` test database in Docker. Every step passed; 500 s in all.

| Step | Result | Time |
|---|---|---|
| governance-core build | ok | 1.2 s |
| contracts build | ok | 1.4 s |
| typecheck api | ok | 10.5 s |
| typecheck web | ok | 17.8 s |
| lint | ok | 56.2 s |
| governance-core unit tests | 67/67 passed | 2.2 s |
| contracts unit tests | 75/75 passed | 2.5 s |
| scripts tests | 16/16 passed | 0.1 s |
| api compile tests | ok | 11.6 s |
| api unit tests | 527/527 passed | 18.2 s |
| api integration tests (PostgreSQL, mocked processes) | 474/474 passed | 277.0 s |
| web tests | 411/411 passed | 76.0 s |
| api build | ok | 7.4 s |
| web build | ok | 17.6 s |

1,570 tests in all. The integration tier runs serially (the PR workflow's limit is 25 minutes): 0.8.2's new specs share
harness boots so the tier stays well inside it.
