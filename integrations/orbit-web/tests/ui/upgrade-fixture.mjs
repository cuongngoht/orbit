#!/usr/bin/env node
// THE UPGRADE FIXTURE: a database as a real Orbit Web of a given release left it, for the next release's upgrade test.
// Run on THAT release's tree (0.8.2's fixture was made on 0.8.1, commit 5045580): it boots that release on a real
// PostgreSQL, seeds two companies through its own engine (lib/scenario.mjs as that release has it: on 0.8.2, a review
// waiting for resources and new work held behind it; another company's mission handed in and accepted by its owner),
// stops it, and dumps the database as SQL a client can replay (INSERTs, no ownership), gzipped.
//
//   node tests/ui/upgrade-fixture.mjs --out=apps/api/tests/fixtures/upgrade-0.8.1/database.sql.gz [--container=orbit-web-test-db]
//
// pg_dump runs in the test server's container (a client older than the server refuses to dump it).
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { boot } from "./lib/boot.mjs";
import { ok } from "./lib/org.mjs";
import { seedAcceptance } from "./lib/scenario.mjs";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = resolve(arg("out", "apps/api/tests/fixtures/upgrade-0.8.1/database.sql.gz"));
const container = arg("container", "orbit-web-test-db");

const ctx = await boot();
let database;
try {
  const seeded = await seedAcceptance(ctx);
  // Contoso's long run ends: its mission is handed in, and its owner accepts it.
  seeded.release();
  const contoso = await ctx.h.as("contoso");
  const missions = ok(await contoso.get("/api/missions"), "contoso missions");
  const id = missions.missions[0]?.id;
  if (id === undefined) throw new Error(`Contoso has no mission: ${JSON.stringify(missions).slice(0, 300)}`);
  const handedIn = await ctx.eventually(async () => ok(await contoso.get(`/api/missions/${id}`), "contoso mission"), (m) => m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 30_000);
  const root = handedIn.assignments.find((a) => a.parentId === null);
  const handoff = handedIn.handoffs.find((x) => x.assignmentId === root.id);
  ok(await contoso.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: handoff.digest }, { "if-match": `"${root.version}"` }), "accept");
  await ctx.eventually(async () => ok(await contoso.get(`/api/missions/${id}`), "contoso mission"), (m) => m.assignments.every((a) => a.state === "COMPLETED"), 30_000);
  database = ctx.h.database;
} finally {
  await ctx.h.close(true);
}
const name = new URL(database.url).pathname.slice(1);
const dump = spawnSync("docker", ["exec", container, "pg_dump", "-U", "orbit", "-d", name, "--inserts", "--no-owner", "--no-privileges", "--no-comments"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
if (dump.status !== 0) throw new Error(`pg_dump: ${dump.stderr}`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, gzipSync(dump.stdout, { level: 9 }));
await database.drop();
process.stdout.write(`${out}: ${dump.stdout.length} bytes of SQL\n`);
