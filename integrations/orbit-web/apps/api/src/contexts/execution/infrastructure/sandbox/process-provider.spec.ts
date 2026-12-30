// THE DEVELOPMENT PROVIDER does what the container provider does with directories -- and says it is not isolated: no
// shell, ever; file tools held to the attempt's own places through links; the desk published under its version check,
// once per assignment, a refusal given again to the claim it was given to; a frozen desk takes nothing; a publish cut
// short while it wrote the desk is finished -- or, when it cannot be, says why and what a person does; every removal read
// back.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type ResourceProfile } from "@orbit-web/contracts";
import { NodeProcessPort } from "../../../../infra/process/node-process.js";
import type { AttemptHandle, AttemptSpec } from "../../application/sandbox.port.js";
import { AllocatorError, cutShort, experienceRefused, FILE_AREAS, frozenDesk, PUBLISH_MARKER } from "./allocator-protocol.js";
import { ProcessSandboxProvider } from "./process-provider.js";

const O = "0f1e2d3c-0000-4000-8000-0000000000aa";
const ids = { orbitId: O, employeeId: "emp-1", sandboxId: "sbx-1" };

const spec = (over: Partial<AttemptSpec> = {}): AttemptSpec => ({
  ...ids,
  runId: "run-1",
  dispatchKey: "run-1:1",
  fence: 1,
  assignmentId: "asg-1",
  resources: (DEFAULT_PRESETS[0] as { profile: ResourceProfile }).profile,
  modelPlane: { cpuMillis: 500, memoryMiB: 1024, connectionHome: `${O}/conn-1`, env: {} },
  egress: { proxyHost: "127.0.0.1", proxyPort: 3128, runToken: "tok_abcdefgh" },
  bridge: { url: "http://127.0.0.1:3000/api/runtime/tools", runToken: "tok_abcdefgh" },
  inputs: [],
  teamRoom: null,
  ...over,
});

describe("the process provider (development only)", () => {
  let data: string;
  let provider: ProcessSandboxProvider;
  let handle: AttemptHandle;
  before(() => {
    data = mkdtempSync(join(tmpdir(), "process-provider-"));
    mkdirSync(join(data, "connections", O, "conn-1", "claude"), { recursive: true });
    provider = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort() });
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("its probe says what it is: no limit, measured storage, never a shell", async () => {
    const caps = await provider.probe();
    assert.deepEqual([caps.provider, caps.shellPossible, caps.limits.memory, caps.storage.perArea], ["process", false, "UNSUPPORTED", "SOFT_MONITORED"]);
  });

  test("a sandbox is READY with its desk and toolbox; a second provisioning finds it; another sandbox id is refused", async () => {
    const r = await provider.provisionEmployee(ids, { deskMiB: 256, cacheMiB: 64 });
    assert.equal(r.state, "READY");
    assert.deepEqual(r.areas.map((a) => [a.area, a.level]), [["desk", "SOFT_MONITORED"], ["cache", "SOFT_MONITORED"]]);
    assert.equal(existsSync(join(data, "workforce/accounts", O, "employees/emp-1/desk/files/toolbox/skills")), true);
    assert.equal((await provider.provisionEmployee(ids, { deskMiB: 256, cacheMiB: 64 })).state, "READY");
    assert.equal((await provider.provisionEmployee({ ...ids, sandboxId: "sbx-2" }, { deskMiB: 256, cacheMiB: 64 })).state, "FAILED");
  });

  test("an attempt: its places, the connection's own home, an empty working directory; the same key twice is one attempt", async () => {
    writeFileSync(join(data, "workforce/accounts", O, "employees/emp-1/desk/files/notes.md"), "from the desk\n");
    await provider.prepareWorkspace(ids, "asg-1", 256);
    handle = await provider.startAttempt(spec());
    assert.deepEqual(await provider.startAttempt(spec()), handle);
    assert.equal(handle.modelPlaneHome, join(data, "connections", O, "conn-1"));
    assert.equal(existsSync(handle.modelPlaneCwd), true);
    assert.match(handle.bridgeCommand.args[0] ?? "", /bridge\/main\.js$/);
    assert.equal((await provider.readFile(handle, "notes.md", 1000))?.toString(), "from the desk\n");
    await assert.rejects(provider.startAttempt(spec({ runId: "run-other" })), /another run/);
    await assert.rejects(provider.startAttempt(spec({ dispatchKey: "run-1:2", modelPlane: { cpuMillis: 500, memoryMiB: 1024, connectionHome: "other-account/conn-1", env: {} } })), /another account/);
  });

  test("no shell, and an attestation that says so", async () => {
    await assert.rejects(provider.exec(handle, { argv: ["ls"], timeoutMs: 1000, maxOutputBytes: 100 }), (e: unknown) => e instanceof AllocatorError && e.code === "shell_refused");
    const e = await provider.attest();
    assert.deepEqual([e.attestation.state, e.attestation.shell, e.applied, e.observed], ["not_isolated", false, null, null]);
  });

  test("file tools: binary-safe, inside /work, /output and /toolbox -- never through a link out, never above", async () => {
    await provider.writeFile(handle, "/toolbox/scripts/run.py", Buffer.from([0, 255, 10]));
    assert.deepEqual([...((await provider.readFile(handle, "toolbox/scripts/run.py", 10)) as Buffer)], [0, 255, 10]);
    await provider.writeFile(handle, "/output/report.md", Buffer.from("ok"));
    assert.deepEqual((await provider.list(handle, "/output", 10)).map((f) => [f.path, f.type, f.size]), [["report.md", "file", 2]]);
    assert.equal(await provider.readFile(handle, "missing.txt", 10), null);
    const work = join(data, "workforce/accounts", O, "employees/emp-1/assignments/asg-1/scratch/work");
    writeFileSync(join(data, "outside-secret"), "secret");
    symlinkSync(join(data, "outside-secret"), join(work, "escape"));
    symlinkSync(data, join(work, "updir"));
    await assert.rejects(provider.readFile(handle, "escape", 100), /out of the workspace/);
    await assert.rejects(provider.readFile(handle, "updir/outside-secret", 100), /out of the workspace/);
    await assert.rejects(provider.writeFile(handle, "updir/planted", Buffer.from("x")), /out of the workspace/);
    await assert.rejects(provider.writeFile(handle, "escape", Buffer.from("x")), /out of the workspace|a link/);
    await assert.rejects(provider.readFile(handle, "/etc/passwd", 100), /inside \/work/);
    await assert.rejects(provider.readFile(handle, "../../../../outside-secret", 100), /inside \/work/);
    await assert.rejects(provider.readFile(handle, "notes.md", 2), (e: unknown) => e instanceof AllocatorError && e.code === "file_too_large");
    rmSync(join(work, "escape"));
    rmSync(join(work, "updir"));
  });

  test("publish: refused on a stale desk version, its claim answered so again; once per assignment, its answer again on a retry", async () => {
    const stale = await provider.publishWorkspace(ids, "asg-1", 7, 1);
    assert.deepEqual([stale.published, stale.deskVersion, stale.refusal, stale.digest], [false, 0, "moved", null]);
    assert.deepEqual(await provider.publishWorkspace(ids, "asg-1", 0, 1), stale, "a claim asked again gets the answer it had");
    const first = await provider.publishWorkspace(ids, "asg-1", 0, 2);
    assert.deepEqual([first.published, first.deskVersion, first.refusal], [true, 1, null]);
    assert.match(String(first.digest), /^[0-9a-f]{64}$/, "what the desk holds now, by its digest");
    assert.ok(first.changed.includes("toolbox/scripts/run.py"));
    assert.deepEqual(await provider.publishWorkspace(ids, "asg-1", 0, 2), first, "a retry after a crash gets the same answer");
    assert.deepEqual(await provider.publishWorkspace(ids, "asg-1", 1, 1), first);
    assert.equal(existsSync(join(data, "workforce/accounts", O, "employees/emp-1/desk/files/toolbox/scripts/run.py")), true);
    const none = await provider.publishWorkspace(ids, "asg-2", 1, 1);
    assert.deepEqual([none.published, none.refusal, none.digest], [false, "no_workspace", null]);
  });

  test("find after the provider is recreated; stop; remove and removeWorkspace verified -- and gone again when already gone", async () => {
    const again = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort() });
    const found = await again.find("run-1:1");
    assert.deepEqual(found?.handle, handle);
    await again.stop(handle);
    assert.equal((await again.find("run-1:1"))?.toolPlaneRunning, false);
    assert.deepEqual((await again.remove(handle)).gone, true);
    assert.equal(await again.find("run-1:1"), null);
    assert.equal((await again.removeWorkspace(ids, "asg-1")).gone, true);
    assert.equal((await again.removeWorkspace(ids, "asg-1")).gone, true);
    assert.equal((await again.removeWorkspace(ids, "never-existed")).gone, true);
  });

  test("a person's look into the desk: one folder, the biggest first; a file's first bytes; never through a link", async () => {
    const desk = join(data, "workforce/accounts", O, "employees/emp-1/desk/files");
    mkdirSync(join(desk, "reports"), { recursive: true });
    writeFileSync(join(desk, "reports/q3.md"), `# Q3\n${"x".repeat(100)}`);
    writeFileSync(join(desk, ".orbit-canary-0123456789abcdef"), "a marker");
    symlinkSync(join(data, "connections"), join(desk, "out"));
    const top = await provider.listDesk(ids, "", 100);
    assert.deepEqual([top.deskVersion, top.entries[0]?.path], [1, "reports"]);
    assert.equal(top.entries.some((e) => e.name.startsWith(".orbit-canary-")), false);
    assert.equal(top.entries.find((e) => e.name === "out")?.type, "link");
    const file = await provider.readDesk(ids, "reports/q3.md", 4);
    assert.deepEqual([file.data.toString("utf8"), file.bytes, file.truncated, file.deskVersion], ["# Q3", 105, true, 1]);
    const code = (c: string) => (e: unknown) => e instanceof AllocatorError && e.code === c;
    await assert.rejects(provider.readDesk(ids, "out/x", 10), code("bad_request"));
    await assert.rejects(provider.readDesk(ids, "nowhere.md", 10), code("not_found"));
    await assert.rejects(provider.listDesk(ids, "../", 10), code("bad_request"));
    await assert.rejects(provider.listDesk({ ...ids, sandboxId: "sbx-other" }, "", 10), code("not_found"));
  });

  test("a clean: refused while a workspace of the employee exists or at another desk version; then it goes, the toolbox stays", async () => {
    const desk = join(data, "workforce/accounts", O, "employees/emp-1/desk/files");
    const conflict = (said: RegExp) => (e: unknown) => e instanceof AllocatorError && e.code === "conflict" && said.test(e.message);
    await provider.prepareWorkspace(ids, "asg-3", 64);
    await assert.rejects(provider.cleanDesk(ids, { remove: ["reports"], empty: false, cache: false }, 1), conflict(/workspace/));
    assert.equal(existsSync(join(desk, "reports/q3.md")), true);
    await provider.removeWorkspace(ids, "asg-3");
    await assert.rejects(provider.cleanDesk(ids, { remove: ["reports"], empty: false, cache: false }, 0), conflict(/version 1/));
    const r = await provider.cleanDesk(ids, { remove: [], empty: true, cache: false }, 1);
    assert.equal(r.deskVersion, 1, "a clean does not move the desk's version");
    assert.deepEqual(readdirSync(desk).sort(), [".orbit", ".orbit-canary-0123456789abcdef", "toolbox"], "the toolbox and the names Orbit Web reserves stay");
    assert.equal(existsSync(join(data, "connections", O)), true, "a link's target is never touched");
  });

  test("work kept apart from the desk: its tree starts empty, reaches the desk by no claim, and keeps nobody from cleaning it", async () => {
    await provider.prepareWorkspace(ids, "asg-apart", 256, true);
    const apart = await provider.startAttempt(spec({ runId: "run-apart", dispatchKey: "run-apart:1", assignmentId: "asg-apart" }));
    assert.deepEqual(await provider.list(apart, "/work", 10), []);
    await provider.writeFile(apart, "/work/planted.sh", Buffer.from("echo"));
    // What it is stays what it was made as.
    await provider.prepareWorkspace(ids, "asg-apart", 256, true);
    assert.equal((await provider.readFile(apart, "planted.sh", 100))?.toString(), "echo", "another attempt goes on with its tree");
    await assert.rejects(provider.prepareWorkspace(ids, "asg-apart", 256), (e: unknown) => e instanceof AllocatorError && e.code === "conflict" && /kept apart/.test(e.message));
    const { deskVersion } = await provider.listDesk(ids, "", 100);
    const r = await provider.publishWorkspace(ids, "asg-apart", deskVersion, 1);
    assert.deepEqual([r.published, r.refusal, r.deskVersion], [false, "no_workspace", deskVersion]);
    await provider.remove(apart);
    assert.deepEqual((await provider.cleanDesk(ids, { remove: ["not-there"], empty: false, cache: false }, deskVersion)).missing, ["not-there"]);
    assert.equal((await provider.listDesk(ids, "", 100)).entries.some((e) => e.name === "planted.sh"), false);
    assert.equal((await provider.removeWorkspace(ids, "asg-apart")).gone, true);
  });

  test("a publish of a big work tree keeps the desk's record small, so the employee's next work tree is still made", async () => {
    await provider.prepareWorkspace(ids, "asg-4", 64);
    const work = join(data, "workforce/accounts", O, "employees/emp-1/assignments/asg-4/scratch/work");
    mkdirSync(join(work, "many"), { recursive: true });
    for (let i = 0; i < 650; i += 1) writeFileSync(join(work, "many", `f${i}.txt`), "x");
    const r = await provider.publishWorkspace(ids, "asg-4", 1, 1);
    assert.deepEqual([r.published, r.deskVersion, r.changed.length, r.changedTotal], [true, 2, 500, 651]);
    const record = statSync(join(data, "workforce/accounts", O, "employees/emp-1/desk/version")).size;
    assert.ok(record < 64 * 1024, `the desk's version record is ${record} bytes`);
    assert.deepEqual(await provider.publishWorkspace(ids, "asg-4", 1, 1), r, "a retry after a crash gets the same answer, its count too");
    assert.equal((await provider.removeWorkspace(ids, "asg-4")).gone, true);
    await provider.prepareWorkspace(ids, "asg-5", 64);
    assert.equal((await provider.removeWorkspace(ids, "asg-5")).gone, true);
  });

  test("a work tree made from an older desk is never published over a newer one; the desk mirrors the tree it took, named by its digest", async () => {
    const desk = join(data, "workforce/accounts", O, "employees/emp-1/desk/files");
    const work = (a: string) => join(data, "workforce/accounts", O, `employees/emp-1/assignments/${a}/scratch/work`);
    // Two work trees made from the desk at version 2.
    await provider.prepareWorkspace(ids, "asg-6", 64);
    await provider.prepareWorkspace(ids, "asg-7", 64);
    writeFileSync(join(work("asg-6"), "six.md"), "six\n");
    rmSync(join(work("asg-6"), "many"), { recursive: true });
    mkdirSync(join(work("asg-6"), ".orbit"), { recursive: true });
    writeFileSync(join(work("asg-6"), ".orbit", "handoff.json"), "{}");
    const six = await provider.publishWorkspace(ids, "asg-6", 2, 1);
    assert.deepEqual([six.published, six.deskVersion, six.refusal], [true, 3, null]);
    assert.deepEqual([existsSync(join(desk, "six.md")), existsSync(join(desk, "many")), existsSync(join(desk, ".orbit", "handoff.json"))], [true, false, false], "what left the tree left the desk; the protocol's own files never reach it");
    // The other one was made from version 2: published now, it would put back what the first one removed.
    writeFileSync(join(work("asg-7"), "seven.md"), "seven\n");
    const seven = await provider.publishWorkspace(ids, "asg-7", 3, 1);
    assert.deepEqual([seven.published, seven.deskVersion, seven.refusal, seven.digest], [false, 3, "moved", null]);
    assert.match(String(seven.reason), /version 2/);
    assert.deepEqual([existsSync(join(desk, "seven.md")), existsSync(join(desk, "many"))], [false, false], "the desk is left as it was");
    // The digest is of what the desk holds, not of its version: the same content again is the same digest.
    await provider.prepareWorkspace(ids, "asg-8", 64);
    const same = await provider.publishWorkspace(ids, "asg-8", 3, 1);
    assert.deepEqual([same.published, same.deskVersion, same.digest], [true, 4, six.digest]);
    await provider.prepareWorkspace(ids, "asg-9", 64);
    writeFileSync(join(work("asg-9"), "six.md"), "six, changed\n");
    const other = await provider.publishWorkspace(ids, "asg-9", 4, 1);
    assert.equal(other.published, true);
    assert.notEqual(other.digest, six.digest);
    for (const a of ["asg-6", "asg-7", "asg-8", "asg-9"]) assert.equal((await provider.removeWorkspace(ids, a)).gone, true);
  });
});

describe("a publish that could not finish", () => {
  let data: string;
  let provider: ProcessSandboxProvider;
  const two = { orbitId: O, employeeId: "emp-2", sandboxId: "sbx-2" };
  const desk = () => join(data, "workforce/accounts", O, "employees/emp-2/desk/files");
  const work = (a: string) => join(data, "workforce/accounts", O, `employees/emp-2/assignments/${a}/scratch/work`);
  before(async () => {
    data = mkdtempSync(join(tmpdir(), "process-provider-publish-"));
    provider = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort() });
    await provider.provisionEmployee(two, { deskMiB: 256, cacheMiB: 0 });
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("one that failed before it wrote the desk is refused (failed), that claim answered so again; a newer claim publishes", async () => {
    await provider.prepareWorkspace(two, "asg-1", 64);
    writeFileSync(join(work("asg-1"), "a.md"), "a\n");
    renameSync(desk(), `${desk()}.away`);
    writeFileSync(desk(), "not a desk");
    const failed = await provider.publishWorkspace(two, "asg-1", 0, 1);
    assert.deepEqual([failed.published, failed.deskVersion, failed.refusal], [false, 0, "failed"]);
    assert.match(String(failed.reason), /failed before it wrote the desk \(ENOTDIR\)/);
    rmSync(desk());
    renameSync(`${desk()}.away`, desk());
    assert.deepEqual(await provider.publishWorkspace(two, "asg-1", 0, 1), failed);
    const again = await provider.publishWorkspace(two, "asg-1", 0, 2);
    assert.deepEqual([again.published, again.deskVersion, existsSync(join(desk(), "a.md"))], [true, 1, true]);
  });

  test("one cut short while it wrote the desk is finished when asked again, and its marker goes", async () => {
    await provider.prepareWorkspace(two, "asg-2", 64);
    writeFileSync(join(work("asg-2"), "b.md"), "b\n");
    rmSync(join(work("asg-2"), "a.md"));
    mkdirSync(join(desk(), ".orbit"), { recursive: true });
    writeFileSync(join(desk(), PUBLISH_MARKER), JSON.stringify({ assignment: "asg-2", phase: "writing", changed: ["a.md", "b.md"], changedTotal: 2, exact: false }));
    const r = await provider.publishWorkspace(two, "asg-2", 1, 1);
    assert.deepEqual([r.published, r.deskVersion, r.changed, r.changedTotal], [true, 2, ["a.md", "b.md"], 2], "the answer the cut-short publish would have given");
    assert.deepEqual([existsSync(join(desk(), "b.md")), existsSync(join(desk(), "a.md")), existsSync(join(desk(), PUBLISH_MARKER))], [true, false, false], "the desk mirrors the tree, what left it gone");
  });

  test("a frozen desk (its employee archived) takes nothing, and says what of a tree cut short is on it: part of it, or all of it with no version", async () => {
    await provider.prepareWorkspace(two, "asg-3", 64);
    await provider.prepareWorkspace(two, "asg-4", 64);
    writeFileSync(join(desk(), PUBLISH_MARKER), JSON.stringify({ assignment: "asg-3", phase: "writing", changed: [], changedTotal: 0, exact: false }));
    await provider.archiveEmployee(two);
    const part = await provider.publishWorkspace(two, "asg-3", 2, 1);
    assert.deepEqual([part.published, part.refusal], [false, "failed"]);
    assert.equal(part.reason, frozenDesk("writing"));
    writeFileSync(join(desk(), PUBLISH_MARKER), JSON.stringify({ assignment: "asg-3", phase: "written", changed: [], changedTotal: 0, exact: false }));
    assert.equal((await provider.publishWorkspace(two, "asg-3", 2, 2)).reason, frozenDesk("written"), "all of it there: only the desk's version was never recorded");
    assert.match(String((await provider.publishWorkspace(two, "asg-4", 2, 1)).reason), /nothing of this tree was published/);
    assert.equal((await provider.publishWorkspace(two, "asg-2", 1, 5)).published, true, "the tree that made the desk's version keeps its answer");
    await assert.rejects(provider.publishWorkspace({ ...two, sandboxId: "sbx-other" }, "asg-4", 2, 1), (e: unknown) => e instanceof AllocatorError && e.code === "conflict");
  });
});

describe("a publish cut short that cannot finish", () => {
  let data: string;
  let provider: ProcessSandboxProvider;
  const three = { orbitId: O, employeeId: "emp-3", sandboxId: "sbx-3" };
  const desk = () => join(data, "workforce/accounts", O, "employees/emp-3/desk/files");
  const work = (a: string) => join(data, "workforce/accounts", O, `employees/emp-3/assignments/${a}/scratch/work`);
  before(async () => {
    data = mkdtempSync(join(tmpdir(), "process-provider-room-"));
    provider = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort() });
    await provider.provisionEmployee(three, { deskMiB: 256, cacheMiB: 0 });
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("for the room the desk has not got: no answer, each time it is asked, saying why and what a person does -- its marker kept -- and published once there is room", async () => {
    await provider.prepareWorkspace(three, "asg-1", 64);
    for (const f of ["a.md", "b.md"]) writeFileSync(join(work("asg-1"), f), `${f}\n`);
    mkdirSync(join(desk(), ".orbit"), { recursive: true });
    const planted = JSON.stringify({ assignment: "asg-1", phase: "writing", changed: ["a.md", "b.md"], changedTotal: 2, exact: false });
    writeFileSync(join(desk(), PUBLISH_MARKER), planted);
    // The desk's quota refuses what is put into place, every time, until it has room.
    const full = join(data, "full.cjs");
    writeFileSync(full, 'const fs = require("node:fs"); const rename = fs.renameSync; fs.renameSync = function (from, to) { if (String(to).endsWith("b.md")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); return rename.apply(this, arguments); };');
    const options = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `${options ?? ""} --require=${full}`.trim();
    try {
      for (const claim of [1, 2]) await assert.rejects(provider.publishWorkspace(three, "asg-1", 0, claim), (e: unknown) => e instanceof Error && e.message === cutShort({ cause: "quota", detail: "ENOSPC" }));
    } finally {
      if (options === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = options;
    }
    assert.equal(readFileSync(join(desk(), PUBLISH_MARKER), "utf8"), planted, "its marker kept: part of the tree is on the desk");
    const r = await provider.publishWorkspace(three, "asg-1", 0, 3);
    assert.deepEqual([r.published, r.deskVersion, r.changed, existsSync(join(desk(), PUBLISH_MARKER))], [true, 1, ["a.md", "b.md"], false]);
  });
});

describe("what an attempt was handed, in /input", () => {
  let data: string;
  let provider: ProcessSandboxProvider;
  let handle: AttemptHandle;
  // A part's hand-in written in Vietnamese: what its lead reads back to review it, byte for byte.
  const HANDIN = Buffer.from("# Kế hoạch tuyển dụng\n\n- Mô tả công việc: trưởng phòng FX.\n", "utf8");
  before(async () => {
    data = mkdtempSync(join(tmpdir(), "process-provider-input-"));
    mkdirSync(join(data, "connections", O, "conn-1", "claude"), { recursive: true });
    provider = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort(), readInput: async () => HANDIN });
    await provider.provisionEmployee(ids, { deskMiB: 256, cacheMiB: 64 });
    await provider.prepareWorkspace(ids, "asg-1", 256);
    handle = await provider.startAttempt(spec({ inputs: [{ name: "unit-a-plan.md", storePath: "store/handin" }] }));
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("read and listed with the file tools, as it was handed in", async () => {
    assert.deepEqual(await provider.readFile(handle, "/input/unit-a-plan.md", 1_000_000), HANDIN);
    assert.deepEqual((await provider.list(handle, "/input", 10)).map((f) => [f.path, f.type, f.size]), [["unit-a-plan.md", "file", HANDIN.length]]);
  });

  test("never written: refused, saying why, and nothing is made there", async () => {
    await assert.rejects(provider.writeFile(handle, "/input/unit-a-plan.md", Buffer.from("x")), /\/input is read-only/);
    await assert.rejects(provider.writeFile(handle, "/input/new.md", Buffer.from("x")), /\/input is read-only/);
    assert.deepEqual(readdirSync(join(data, "workforce/accounts", O, "employees/emp-1/assignments/asg-1/scratch/input")), ["unit-a-plan.md"]);
  });

  test("every declared area is a place of the attempt (one with no team room has no /team)", async () => {
    for (const a of FILE_AREAS) {
      if (a.root === "/team") await assert.rejects(provider.list(handle, a.root, 10), /\/team is not part of this attempt/);
      else assert.ok(Array.isArray(await provider.list(handle, a.root, 10)), a.root);
    }
  });
});

describe("the notes an employee keeps (0.8.2), in its desk's area beside its files", () => {
  let data: string;
  let provider: ProcessSandboxProvider;
  const three = { orbitId: O, employeeId: "emp-3", sandboxId: "sbx-3" };
  const N = "0b9e1c52-6a0e-4d1f-9a57-1f1a2b3c4d5e";
  const M = "7c1d2e3f-0000-4000-8000-00000000000b";
  const area = () => join(data, "workforce/accounts", O, "employees/emp-3/desk");
  const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
  const code = (c: string) => (e: unknown) => e instanceof AllocatorError && e.code === c;
  before(async () => {
    data = mkdtempSync(join(tmpdir(), "process-provider-experience-"));
    provider = new ProcessSandboxProvider({ dataRoot: data, process: new NodeProcessPort() });
    await provider.provisionEmployee(three, { deskMiB: 256, cacheMiB: 0 });
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("a note is written into the employee's own folder and read back by digest -- never seeded into a work tree, published over or shown to a person's look", async () => {
    assert.equal(statSync(join(area(), "experience")).mode & 0o777, 0o700, "the folder is made with the desk: a note's first write needs no room for it");
    assert.deepEqual(await provider.readExperience(three, [N]), [{ id: N, data: null, bytes: 0, digest: null, tooLarge: false }], "nothing kept yet");
    assert.deepEqual(await provider.removeExperience(three, [N]), { removed: [], frozen: false });
    const note = Buffer.from("a kept note\n");
    assert.deepEqual(await provider.putExperience(three, N, note), { written: true, bytes: note.length, digest: sha(note) });
    assert.deepEqual(readFileSync(join(area(), "experience", `${N}.md`)), note);
    assert.equal(statSync(join(area(), "experience")).mode & 0o777, 0o700);
    const [file] = await provider.readExperience(three, [N]);
    assert.deepEqual([file?.data, file?.bytes, file?.digest, file?.tooLarge], [note, note.length, sha(note), false]);
    await provider.prepareWorkspace(three, "asg-1", 64);
    const work = join(data, "workforce/accounts", O, "employees/emp-3/assignments/asg-1/scratch/work");
    assert.equal(readdirSync(work, { recursive: true }).some((p) => String(p).includes(N)), false, "never seeded into a work tree");
    writeFileSync(join(work, "out.md"), "work");
    assert.equal((await provider.publishWorkspace(three, "asg-1", 0, 1)).published, true);
    assert.deepEqual(readFileSync(join(area(), "experience", `${N}.md`)), note, "a publish never writes over it");
    assert.equal((await provider.listDesk(three, "", 100)).entries.some((e) => e.name === "experience" || e.name.includes(N)), false, "a person's look into the desk never shows it");
  });

  test("a file larger than a note may be is left unread; one changed since is read as it now is", async () => {
    writeFileSync(join(area(), "experience", `${M}.md`), Buffer.alloc(32 * 1024 + 1, 0x41));
    const [big, changed] = await provider.readExperience(three, [M, N]);
    assert.deepEqual(big, { id: M, data: null, bytes: 32 * 1024 + 1, digest: null, tooLarge: true });
    writeFileSync(join(area(), "experience", `${N}.md`), "not what was kept");
    assert.notEqual((await provider.readExperience(three, [N]))[0]?.digest, changed?.digest);
  });

  test("its bounds: at most five notes a read, fifty a removal, each named once, a note at most 32 KiB; another sandbox's ids are not found", async () => {
    await assert.rejects(provider.readExperience(three, ["a", "b", "c", "d", "e", "f"]), /1 to 5 ids/);
    await assert.rejects(provider.readExperience(three, [N, N]), /names an id twice/);
    await assert.rejects(provider.readExperience(three, ["../x"]), /identifier/);
    await assert.rejects(provider.removeExperience(three, Array.from({ length: 51 }, (_, i) => `n${i}`)), /1 to 50 ids/);
    await assert.rejects(provider.putExperience(three, N, Buffer.alloc(32 * 1024 + 1)), /1 to 32768 bytes/);
    await assert.rejects(provider.putExperience(three, N, Buffer.alloc(0)), /1 to 32768 bytes/);
    await assert.rejects(provider.putExperience(three, "../x", Buffer.from("x")), /identifier/);
    const other = { ...three, sandboxId: "sbx-other" };
    await assert.rejects(provider.readExperience(other, [N]), code("not_found"));
    await assert.rejects(provider.putExperience(other, N, Buffer.from("x")), code("not_found"));
    await assert.rejects(provider.removeExperience(other, [N]), code("not_found"));
  });

  test("a removal names what it removed; an archived employee's desk is frozen: it takes no note and loses none, and is still read", async () => {
    assert.deepEqual(await provider.removeExperience(three, [M, "never-there"]), { removed: [M], frozen: false });
    await provider.archiveEmployee(three);
    assert.deepEqual(await provider.putExperience(three, M, Buffer.from("m")), experienceRefused("frozen"));
    assert.deepEqual(await provider.removeExperience(three, [N]), { removed: [], frozen: true });
    assert.equal(existsSync(join(area(), "experience", `${N}.md`)), true);
    assert.equal((await provider.readExperience(three, [N]))[0]?.data?.toString("utf8"), "not what was kept");
  });
});
