# Orbit Web 0.9.0 -- Docker smoke test

`NODE_PATH="$(npm root -g)" node tests/docker/smoke.mjs --image=<tag> --ca-file=<this network's CA> --browser --out=<dir>`, 2026-12-29T19:42Z, on an
image built where it was run, from this release's own `docker/Dockerfile` with one difference: `xfsprogs` and `btrfs-progs`
came from Ubuntu's archive, because Debian's cannot be reached from there. It names the commit it was built beside, which is
the one before this report's; the product in it is this release's.

No AI account and no provider's account was used. The AI connections are ones nobody signed in, and one with a made-up key,
of which only the CLI in the image was asked. GitHub was asked one thing: a one-time code for a sign-in that nobody finished.

```
PASS  1. the image exists -- orbit-web:sandbox-test
PASS     PostgreSQL with pgvector starts beside it (the pinned image, Orbit Web's role made by the init script) -- pgvector/pgvector:0.8.1-pg17-trixie
PASS     with no database it does not start -- and keeps nothing anywhere else -- exited 1; [Nest] 7  - 12/29/2026, 7:42:58 PM   ERROR [ExceptionHandler] DatabaseUnavailable [Error]: the database could not be reached (ENOTFOUND)
PASS  2. the container starts
PASS     ...and reports healthy
PASS  3. the web UI responds -- HTTP 200
PASS     ...with a strict content security policy
PASS  4. the API responds (GET /api/health) -- {"status":"ok","api":{"ok":true,"detail":null},"claude":{"ok":true,"detail":"2.1.328"},"gh":{"ok":true,"detail":"2.89.0"},"git":{"ok":true,"detail":"2.39.5"},"az":{"ok":true,"detail":"2.91.0"},"python":{"ok":true,"detail":"3.15.2"},"orbitPlugin":{"ok":true,"detail":"0.7.0"},"storage":{"ok":true,"det
PASS     ...its database migrated, pgvector enabled -- {"ok":true,"detail":null,"server":"17.8 (Debian 17.8-1.pgdg13+1)","schema":31,"latestSchema":31,"pgvector":"0.8.1"}
PASS     ...and the health check names no connection string
PASS     Orbit Web's database role is not a superuser -- f
PASS  5. claude is installed -- 2.1.328 (Claude Code)
PASS     the OpenAI Codex CLI is installed -- codex-cli 0.169.0
PASS     the Google Antigravity CLI (agy) is installed -- 1.5.21
PASS  6. gh is installed -- gh version 2.89.0 (2026-03-26)
PASS  7. git is installed -- git version 2.39.5
PASS     node is installed -- v24.22.3
PASS     the Azure CLI is installed (optional component) -- 2.91.0
PASS     Python is installed for Claude Code (optional component: the pinned CPython, with pip and venv) -- 3.15.2 pip 26.3 from /tmp/smoke-venv/lib/python3.15/site-packages/pip (python 3.15)
PASS  8. the Orbit plugin is present and loadable (claude plugin validate) -- ✔ Validation passed with warnings
PASS     ...as git archive made it (no evaluator/, no integrations/)
PASS     ...and the API reads it -- {"ok":true,"detail":"0.7.0"}
PASS     unified image carries workstation, model-plane and storage-helper invariants (employee 20001, canary, Engine subset, jq, xfs/btrfs tools, no /connection, no /etc/claude-code, no sudo) -- ok
PASS     the container runs as a non-root user -- uid 10001
PASS     that user can read everything Orbit Web and the plugin ship
PASS     the persistent directories are private to that user -- 700 orbit, 700 orbit, 700 orbit, 700 orbit, 700 orbit, 700 orbit, 700 orbit
PASS     that user creates, edits, renames and deletes in /data/workspaces, and cannot write the programs or the plugin
PASS     the Azure Repos credential helper is there, and answers nothing for another host -- exit=0
PASS     no Claude login is the image's: CLAUDE_CONFIG_DIR is not set (each Claude process is one AI connection's) -- unset
PASS     the terminal sign-in of a connection is there (connect.js), and needs a connection's id -- exit 2
PASS  11. nobody set up: the page opens on Orbit Web's own setup -- state setup_required
PASS     ...and every other route waits for it -- /api/setup/status 401, /api/settings 401, /api/github/status 401, /api/sessions 401
PASS     a foreign Host header is refused
PASS     a change without the Orbit Web header is refused
PASS     a made-up setup code is refused -- HTTP 400
PASS     the server's terminal prints a one-time setup code (governance.js owner setup-code) -- printed once
PASS     with it the first administrator is set up, and this browser signed in -- HTTP 200 signed_in
PASS     ...and the code is used: a second setup with it is refused -- HTTP 400
PASS     one customer account was made, beside the reserved system account -- customer:1,system:1
PASS     the password is kept as a scrypt hash, never as itself -- t
PASS     the session opens the API -- HTTP 200
PASS     ...which reads the build info -- {"web":"0.9.0","orbit":"0.7.0","orbitCommit":"05230fd3860ce4d2e2fe3b237363bd43ca3b7f25","claude":"2.1.328","codex":"0.169.0","agy":"1.5.21","gh":"2.89.0","git":"2.39.5","az":"2.91.0","python":"3.15.2","node":"24.22.3"}
PASS  13. Orbit Today answers with no company and no AI connection, and says what there is to set up -- HTTP 200 {"company":false,"connections":0,"day":false,"certificateRunsOutAt":null}
PASS     nobody is signed in at a provider for this person, whoever the installation is there -- github: nobody, azure_devops: nobody
PASS     Microsoft Teams waits for a public https address, and says so -- HTTP 200 public_origin
PASS     nothing of it goes on by itself: every feature is as nobody ever set it up -- reading unset, teams unset, briefings unset, reminders unset, ceo unset, rules unset, reviews unset, deliveries unset, sending unset
PASS     a person signs in at GitHub for themselves: the image's own CLI shows the page to open and a one-time code, in a private folder of theirs -- https://github.com/login/device, a code of 9 characters, 1 folder(s) 700
PASS     ...called off or come to nothing, it leaves nothing behind -- HTTP 200 awaiting_user, 0 left
PASS     with no AI connection the company is not activated: 409 connection_required, saying where to connect -- HTTP 409 connection_required
PASS     an older client's example departments are refused (422), never made -- HTTP 422
PASS     a Codex API-key connection its CLI reports signed in activates the company -- EMPTY, the Software Factory only once it is asked for (placeholder key: readiness is the CLI's own status, no provider asked) -- HTTP 200; 0 department(s), 0 employee(s); uses {"chat":true,"research":false,"employee":true}
PASS     ...and asked for, it is one department of its own, nobody in it -- HTTP 200
PASS     what each AI CLI of the image says of a connection nobody signed in is understood: Disconnected -- claude: disconnected, codex: disconnected, agy: disconnected
PASS  9. state is written to the volume
PASS     a research workspace and a pasted source are kept (read and indexed, no model asked) -- source ready
PASS  10. a restart keeps the state -- and this browser's session -- {"defaultRuntime":"claude","defaultModel":"opus","defaultEffort":"medium","defaultMode":"autonomous","projectSkills":true,"projectPlugins":false,"webTools":true,"githubForClaude":false,"azureForClaude":false,"theme":"dark","maxBudgetUsd":null}
PASS     ...and the research workspace with its source, still ready -- workspace listed, source ready, content HTTP 200
PASS     a new container on the same volume keeps it too -- {"defaultRuntime":"claude","defaultModel":"opus","defaultEffort":"medium","defaultMode":"autonomous","projectSkills":true,"projectPlugins":false,"webTools":true,"githubForClaude":false,"azureForClaude":false,"theme":"dark","maxBudgetUsd":null}
PASS     ...research included -- workspace listed, source ready, content HTTP 200
PASS     the source's bytes are in /data/research, kept by their hash -- 1 file(s)
PASS     signing out ends this browser's session -- logout HTTP 200, then HTTP 401
PASS     a wrong password is refused, the right one signs the browser in again -- HTTP 401, then HTTP 200
PASS  12. a trial another machine could reach refuses to start, saying why -- exited 1; [Nest] 7  - 12/29/2026, 7:43:41 PM   ERROR [OrbitWeb] configuration refused: ORBIT_WEB_TRIAL=1 refused: ORBIT_WEB_ALLOWED_HOSTS names orbit.example.com: a trial answers loopback host names only (local
PASS     on this machine alone the trial starts on an empty database, and says its login -- healthy true, trial {"enabled":true,"username":"admin","password":"123456"}
PASS     ...and admin / 123456 signs in -- HTTP 200
PASS  14. a real browser: the sign-in page is Orbit Web's own, the trial's login said in a red bar
PASS     before a company: Create company in the sidebar, no CEO Chat, and #/ceo goes back to a new session -- CEO Chat not offered, #/ceo -> #/
PASS     Orbit Today is there without a company: it says where to begin, and what needs one
PASS     Settings has a person's own connections, apart from the installation's, and says that nothing goes on by itself yet
PASS     with no AI connection the company waits: Activate is disabled, says why and where to connect, and nothing is preselected -- activate disabled, 0 checkbox(es)
PASS     a Claude Code subscription connection is added, Disconnected, with the terminal command that signs it in -- docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/connect.js <id> (signed in from its card, the command one click away)
PASS     Compute & storage says the capacity, how it was obtained, the budget and each storage level
PASS     Governance offers Employee network access: Autonomous or Restricted, private addresses never
PASS     at 320 px no page of the Office, Settings or Governance scrolls sideways -- 10 pages
PASS     ...and the page reported no error
PASS     a database an earlier build made is refused at start, saying to back it up and begin afresh, and left as it is -- exited 1; 31 migrations, 2 accounts, 409 tables; [Nest] 7  - 12/29/2026, 7:44:11 PM   ERROR [ExceptionHandler] SchemaError: This database was created by an earlier relea

76/76 Docker checks passed
```

Screenshots: `today.png` (1280 px, a fresh install: no company, no connection, and what each would add), `320-today.png` (the
same at 320 px) and `connections.png` (Settings → Connections, before anybody signed in).

## A fresh start, as the README has it

The trial of *Run it*, `docker compose -f compose.yaml -f compose.trial.yaml up -d`, with that image in the place of the one it
would build: PostgreSQL, Orbit Web and the allocator, each as the file has it. Then, from outside, what a person does first. The
employee's attempt ran the image's own Codex in the two containers the allocator makes for it. No AI provider is reached from
here, so nothing came of it: its limit ended it -- five minutes, the least there is -- and it says what it was waiting for.

```
PASS  it is up -- {"status":"ok","api":{"ok":true,"detail":null},"claude":{"ok":true,"detail":"2.1.328"},"gh":{"ok":true,"detail":"2.89.0"},"git":{"ok":true,"detail":"2.39.5"},"az":{"ok":true,"detail":"2.91.0"},"python":{"ok":true,"detail":"3.15.2"},"orbitPlugin":{"ok":true,"detail":"0.7.0"},"storage":{"ok":true,"detail":null},"database":{"ok":true,"detail":null,"server":"17.8 (Debian 17.8-1.pgdg13+1)","schema":31,"latestSchema":31,"pgvector":"0.8.1"}}
PASS  the trial's login opens it -- HTTP 200
PASS  Orbit Today answers before anything is set up -- HTTP 200
PASS  what the host can give employees is told -- {"capacity":{"source":"detected","total":{"cpuMillis":4000,"memoryMiB":16087,"storageMiB":20480},"headroom":{"cpuMillis":2150,"memoryMiB":4937,"storageMiB":2048},"usable":{"cpuMillis":1850,"memoryMiB":11150,"storageMiB":18432},"storage":{"perArea":"HARD_ENFORCED","evidence":"btrfs-qgroup: a write by uid 20001 into a 16 MiB area of the 20480 MiB workforce pool (/dev/loop0) was REFUSED by the kernel at 16744448 bytes (EDQUOT) at 2026-12-29T19:37:27.617Z. Host disk: the areas live in a pool of their own: a preallocated 20480 MiB image on its own loop device, so filling it cannot fill the host's d
PASS  a Codex connection with a made-up key is connected -- HTTP 201 connected
PASS  the company is there -- HTTP 200
PASS  a department -- HTTP 201
PASS  the models are the CLI's own -- gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-6.1-terra, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5
PASS  an employee is hired -- HTTP 201
PASS  the allocator makes their desk -- {"id":"b42e8d09-29c3-4317-9cd0-9e6112a2a4df","state":"READY","reason":null,"provider":"container","areas":[{"area":"desk","quotaMiB":400,"usedMiB":0.02,"level":"HARD_ENFORCED","evidence":"btrfs-qgroup: a write by uid 20001 into a 16 MiB area of the 20480 MiB workforce pool (/dev/loop0) was REFUSED by the kernel at 16744448 bytes (EDQUOT) at 2026-12-29T19:37:27.617Z; this area's limit, read back: 419430400 bytes"},{"area":"cache","quotaMiB":100,"usedMiB":0.02,"level":"HARD_ENFORCED","evidence":"btrfs-qgroup: a write by uid 20001 into a 16 MiB area of the 20480 MiB workforce pool (/dev/loop0) was REFUSED by the kernel at 16744448 bytes (EDQUOT)
PASS  they are given work -- HTTP 201
      seen: ASSIGNED/- (0 s) > ASSIGNED/starting (1 s) > RUNNING/running (3 s) > BLOCKED/- (304 s)
PASS  their attempt ran in two containers of its own -- orbit-web-mp-..., orbit-web-tp-...
PASS  its limit ended it, and it says what it was waiting for -- after 304 s: failed: It ran past its limit of 5 minutes and was stopped. It was still waiting for its AI provider when its time was over: Reconnecting... waiting for network (Connection failed: error sending request).
PASS  and both containers are taken away
```
